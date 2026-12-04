import { chmod, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import type { IScanImageStore, OcrJobFolder } from '../../application/ports/IScanImageStore';
import { DomainValidationError } from '../../domain/errors/DomainValidationError';
import { OCR_JOBS_DIRECTORY } from '../../domain/rules/OcrContract';
import type { OcrImageMimeType } from '../../domain/rules/OcrContract';
import { buildOcrImagePath, isOcrJobId } from '../../domain/rules/OcrImagePath';

export const OCR_SHARED_DIR = 'OCR_SHARED_DIR';

// The worker runs in another pod under the same group (fsGroup): it writes result.json in the job
// folder and deletes the image, so the folders are group-writable. Nothing for anybody else.
const DIRECTORY_MODE = 0o770;
const IMAGE_MODE = 0o640;

function isMissing(error: unknown): boolean {
  // By shape, not `instanceof Error`: a file system error may come from another realm (Jest).
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

/** The Shared Volume of the OCR pipeline, mounted as a directory (OCR_SHARED_DIR, contract §4). */
@Injectable()
export class SharedVolumeScanImageStore implements IScanImageStore {
  constructor(@Inject(OCR_SHARED_DIR) private readonly root: string) {}

  async saveImage(jobId: string, mimeType: OcrImageMimeType, content: Buffer): Promise<void> {
    // Validates the job id: the path cannot leave the job's folder.
    const imagePath = join(this.root, buildOcrImagePath(jobId, mimeType));
    await this.createDirectory(join(this.root, OCR_JOBS_DIRECTORY));
    await this.createDirectory(dirname(imagePath));
    // 'wx': never overwrites. No temporary name needed, the job is queued only once this resolves.
    await writeFile(imagePath, content, { flag: 'wx', mode: IMAGE_MODE });
  }

  async deleteJob(jobId: string): Promise<void> {
    await rm(this.jobDirectory(jobId), { recursive: true, force: true });
  }

  async listJobs(): Promise<readonly OcrJobFolder[]> {
    const jobsDirectory = join(this.root, OCR_JOBS_DIRECTORY);
    let names: string[];
    try {
      const entries = await readdir(jobsDirectory, { withFileTypes: true });
      // Only what the pipeline creates is ever listed, hence ever deleted.
      names = entries
        .filter((entry) => entry.isDirectory() && isOcrJobId(entry.name))
        .map((entry) => entry.name);
    } catch (error) {
      if (isMissing(error)) {
        return [];
      }
      throw error;
    }

    const folders = await Promise.all(names.map((name) => this.describe(name)));
    return folders.filter((folder) => folder !== null);
  }

  private async describe(jobId: string): Promise<OcrJobFolder | null> {
    try {
      const { mtime } = await stat(this.jobDirectory(jobId));
      return { jobId, lastWrittenAt: mtime };
    } catch (error) {
      // Deleted since it was listed (worker, another replica).
      if (isMissing(error)) {
        return null;
      }
      throw error;
    }
  }

  private jobDirectory(jobId: string): string {
    if (!isOcrJobId(jobId)) {
      throw new DomainValidationError('OCR job id must be a lower-case UUID');
    }
    return join(this.root, OCR_JOBS_DIRECTORY, jobId);
  }

  private async createDirectory(path: string): Promise<void> {
    const created = await mkdir(path, { recursive: true });
    // mkdir is subject to the umask, and only a directory created here may be changed by us.
    if (created !== undefined) {
      await chmod(path, DIRECTORY_MODE);
    }
  }
}
