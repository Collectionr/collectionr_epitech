import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SharedVolumeScanImageStore } from './SharedVolumeScanImageStore';

// POSIX permissions do not exist on Windows, where part of the team develops.
const itOnPosix = process.platform === 'win32' ? it.skip : it;

describe('SharedVolumeScanImageStore', () => {
  let root: string;
  let store: SharedVolumeScanImageStore;
  const content = Buffer.from('picture');

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ocr-volume-'));
    store = new SharedVolumeScanImageStore(root);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('writes the image where the contract says', async () => {
    const jobId = randomUUID();

    await store.saveImage(jobId, 'image/jpeg', content);

    await expect(readFile(join(root, 'jobs', jobId, 'input.jpg'))).resolves.toEqual(content);
  });

  itOnPosix('lets the worker, in the same group, write in the job folder', async () => {
    const jobId = randomUUID();

    await store.saveImage(jobId, 'image/jpeg', content);

    expect((await stat(join(root, 'jobs'))).mode & 0o777).toBe(0o770);
    expect((await stat(join(root, 'jobs', jobId))).mode & 0o777).toBe(0o770);
    expect((await stat(join(root, 'jobs', jobId, 'input.jpg'))).mode & 0o007).toBe(0);
  });

  it('never overwrites an image', async () => {
    const jobId = randomUUID();
    await store.saveImage(jobId, 'image/jpeg', content);

    await expect(store.saveImage(jobId, 'image/jpeg', Buffer.from('other'))).rejects.toThrow();
  });

  it('refuses a job id that is not one, for writing and for deleting', async () => {
    await expect(store.saveImage('../escape', 'image/jpeg', content)).rejects.toThrow('job id');
    await expect(store.deleteJob('..')).rejects.toThrow('job id');
    await expect(readdir(root)).resolves.toEqual([]);
  });

  it('deletes the whole job folder, and accepts that it is already gone', async () => {
    const jobId = randomUUID();
    await store.saveImage(jobId, 'image/png', content);
    await writeFile(join(root, 'jobs', jobId, 'result.json'), '{}');

    await store.deleteJob(jobId);
    await store.deleteJob(jobId);

    await expect(readdir(join(root, 'jobs'))).resolves.toEqual([]);
  });

  it('lists the job folders, and nothing else found on the volume', async () => {
    const jobId = randomUUID();
    await store.saveImage(jobId, 'image/jpeg', content);
    await mkdir(join(root, 'jobs', 'lost+found'));
    await writeFile(join(root, 'jobs', randomUUID()), 'a file, not a folder');

    const folders = await store.listJobs();

    expect(folders).toHaveLength(1);
    expect(folders[0].jobId).toBe(jobId);
    expect(Date.now() - folders[0].lastWrittenAt.getTime()).toBeLessThan(60_000);
  });

  it('lists nothing before the first scan', async () => {
    await expect(store.listJobs()).resolves.toEqual([]);
  });

  it('does not hide a volume that cannot be read', async () => {
    await writeFile(join(root, 'jobs'), 'not a directory');

    await expect(store.listJobs()).rejects.toThrow();
  });
});
