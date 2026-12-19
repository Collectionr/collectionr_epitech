import { Logger } from '@nestjs/common';
import type { IScanImageStore } from '../ports/IScanImageStore';
import { CleanupOrphanOcrJobsUseCase } from './CleanupOrphanOcrJobsUseCase';

const now = new Date('2026-12-04T12:00:00.000Z');
const old = new Date('2026-12-04T11:00:00.000Z');

describe('CleanupOrphanOcrJobsUseCase', () => {
  const listJobs = jest.fn<ReturnType<IScanImageStore['listJobs']>, []>();
  const deleteJob = jest.fn<Promise<void>, [string]>();
  const store: IScanImageStore = { saveImage: jest.fn(), deleteJob, listJobs };
  let error: jest.SpyInstance;

  beforeEach(() => {
    listJobs.mockReset();
    deleteJob.mockReset().mockResolvedValue(undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('deletes only the folders long past their deadline', async () => {
    listJobs.mockResolvedValue([
      { jobId: 'old', lastWrittenAt: old },
      { jobId: 'fresh', lastWrittenAt: new Date(now.getTime() - 1000) },
    ]);

    await expect(new CleanupOrphanOcrJobsUseCase(store).execute(now)).resolves.toBe(1);
    expect(deleteJob.mock.calls).toEqual([['old']]);
  });

  it('goes on when one folder cannot be deleted', async () => {
    listJobs.mockResolvedValue([
      { jobId: 'locked', lastWrittenAt: old },
      { jobId: 'old', lastWrittenAt: old },
    ]);
    deleteJob.mockRejectedValueOnce(new Error('permission denied'));

    await expect(new CleanupOrphanOcrJobsUseCase(store).execute(now)).resolves.toBe(1);
    expect(deleteJob).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalled();
  });

  it('uses the current time by default', async () => {
    listJobs.mockResolvedValue([{ jobId: 'just written', lastWrittenAt: new Date() }]);

    await expect(new CleanupOrphanOcrJobsUseCase(store).execute()).resolves.toBe(0);
  });
});
