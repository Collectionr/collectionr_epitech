import { OCR_JOB_TIMEOUT_MS, OCR_ORPHAN_IMAGE_GRACE_MS } from './OcrPolicy';

/** Moment after which nobody is waiting for the scan any more (worker and backend both stop). */
export function computeOcrExpiresAt(
  submittedAt: Date,
  timeoutMs: number = OCR_JOB_TIMEOUT_MS,
): Date {
  return new Date(submittedAt.getTime() + timeoutMs);
}

/** `expires_at` is the first instant at which the job is over, not the last one it may run. */
export function isOcrJobExpired(expiresAt: Date, now: Date): boolean {
  return now.getTime() >= expiresAt.getTime();
}

/**
 * Whether the folder of a job is old enough to be deleted whatever happened to the job: its deadline
 * has passed, and the grace delay after it too. `lastWrittenAt` is never earlier than the submission,
 * so this cannot fire while someone may still be waiting for the scan.
 */
export function isOcrJobFolderOrphaned(lastWrittenAt: Date, now: Date): boolean {
  const deadline = computeOcrExpiresAt(lastWrittenAt).getTime();
  return now.getTime() >= deadline + OCR_ORPHAN_IMAGE_GRACE_MS;
}
