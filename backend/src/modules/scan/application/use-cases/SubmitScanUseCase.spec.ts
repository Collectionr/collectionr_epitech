import { Logger } from '@nestjs/common';
import { ScanImageRejectedError } from '../../domain/errors/ScanImageRejectedError';
import { OCR_JOB_TIMEOUT_MS } from '../../domain/rules/OcrPolicy';
import { OcrJobNotQueuedError } from '../errors/OcrJobNotQueuedError';
import { ScanUnavailableError } from '../errors/ScanUnavailableError';
import type { IOcrJobQueue } from '../ports/IOcrJobQueue';
import type { IScanImageProcessor, ProcessedScanImage } from '../ports/IScanImageProcessor';
import type { IScanImageStore } from '../ports/IScanImageStore';
import { SubmitScanUseCase } from './SubmitScanUseCase';

const userId = '5f0c1a52-8d52-4f6e-9a61-3b1e0b9a2c11';
const processed: ProcessedScanImage = {
  content: Buffer.from('clean picture'),
  mimeType: 'image/jpeg',
  quality: { width: 1200, height: 1600, sharpness: 900 },
};

describe('SubmitScanUseCase', () => {
  const calls: string[] = [];
  const record = (call: string) => (): Promise<void> => {
    calls.push(call);
    return Promise.resolve();
  };
  const saveImage = jest.fn<Promise<void>, Parameters<IScanImageStore['saveImage']>>();
  const deleteJob = jest.fn<Promise<void>, [string]>();
  const submitJob = jest.fn<Promise<void>, Parameters<IOcrJobQueue['submit']>>();
  let log: jest.SpyInstance;
  let errorLog: jest.SpyInstance;
  let warn: jest.SpyInstance;
  let processor: jest.Mocked<IScanImageProcessor>;
  let store: IScanImageStore;
  let queue: IOcrJobQueue;
  let useCase: SubmitScanUseCase;

  beforeEach(() => {
    calls.length = 0;
    processor = { process: jest.fn().mockResolvedValue(processed) };
    saveImage.mockReset().mockImplementation(record('save'));
    deleteJob.mockReset().mockImplementation(record('delete'));
    submitJob.mockReset().mockImplementation(record('submit'));
    store = { saveImage, deleteJob, listJobs: jest.fn() };
    queue = { submit: submitJob };
    useCase = new SubmitScanUseCase(processor, store, queue);
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  const submit = (): ReturnType<SubmitScanUseCase['execute']> =>
    useCase.execute({ userId, upload: Buffer.from('upload') });

  it('stores the processed image, then queues the job under the same id', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-04T10:00:00.000Z') });

    const scan = await submit();

    expect(calls).toEqual(['save', 'submit']);
    expect(scan.status).toBe('pending');
    expect(scan.jobId).toMatch(/^[0-9a-f-]{36}$/);
    expect(scan.expiresAt.getTime()).toBe(Date.now() + OCR_JOB_TIMEOUT_MS);
    expect(saveImage).toHaveBeenCalledWith(scan.jobId, 'image/jpeg', processed.content);
    expect(submitJob).toHaveBeenCalledWith(
      {
        jobId: scan.jobId,
        imagePath: `jobs/${scan.jobId}/input.jpg`,
        imageMimeType: 'image/jpeg',
        attempt: 1,
        submittedAt: new Date(),
        expiresAt: scan.expiresAt,
      },
      userId,
    );
  });

  it('logs the job under the name shared by every service', async () => {
    const scan = await submit();

    expect(log).toHaveBeenCalledWith({ job_id: scan.jobId, msg: 'Scan received' });
  });

  it('gives each scan its own job id', async () => {
    const first = await submit();
    const second = await submit();

    expect(first.jobId).not.toBe(second.jobId);
  });

  it('stores nothing when the upload is refused', async () => {
    processor.process.mockRejectedValue(new ScanImageRejectedError('unreadable'));

    await expect(submit()).rejects.toBeInstanceOf(ScanImageRejectedError);
    expect(calls).toEqual([]);
  });

  it('stores nothing when the picture is not readable enough', async () => {
    processor.process.mockResolvedValue({
      ...processed,
      quality: { width: 1200, height: 1600, sharpness: 1 },
    });

    await expect(submit()).rejects.toMatchObject({ reason: 'too-blurry' });
    expect(calls).toEqual([]);
  });

  it('queues nothing when the image cannot be written', async () => {
    saveImage.mockRejectedValue(new Error('disk full'));

    await expect(submit()).rejects.toBeInstanceOf(ScanUnavailableError);
    expect(submitJob).not.toHaveBeenCalled();
    expect(calls).toEqual(['delete']);
  });

  it('deletes the image of a job the queue did not take', async () => {
    submitJob.mockRejectedValue(new OcrJobNotQueuedError());

    await expect(submit()).rejects.toBeInstanceOf(ScanUnavailableError);
    expect(calls).toEqual(['save', 'delete']);
  });

  it('keeps the image when the job may still reach a worker', async () => {
    submitJob.mockRejectedValue(new Error('OCR queue: timed out after 2000 ms'));

    await expect(submit()).rejects.toBeInstanceOf(ScanUnavailableError);
    expect(calls).toEqual(['save']);
    expect(errorLog).toHaveBeenCalledWith(
      expect.objectContaining({ msg: 'Scan may be queued, image kept' }),
    );
  });

  it('logs the id of a job that could not be queued', async () => {
    submitJob.mockRejectedValue(new OcrJobNotQueuedError());

    await expect(submit()).rejects.toBeInstanceOf(ScanUnavailableError);

    const [jobId] = deleteJob.mock.calls[0];
    expect(errorLog).toHaveBeenCalledWith({
      job_id: jobId,
      msg: 'Scan could not be queued',
      exc_type: 'OcrJobNotQueuedError',
    });
  });

  it('still reports the queue failure when the image cannot be deleted either', async () => {
    const queueFailure = new OcrJobNotQueuedError();
    submitJob.mockRejectedValue(queueFailure);
    deleteJob.mockRejectedValue(new Error('read-only volume'));

    await expect(submit()).rejects.toMatchObject({ cause: queueFailure });
    expect(warn).toHaveBeenCalled();
  });
});
