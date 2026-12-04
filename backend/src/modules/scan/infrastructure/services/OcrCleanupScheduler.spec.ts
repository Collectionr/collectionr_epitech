import { Logger } from '@nestjs/common';
import type { CleanupOrphanOcrJobsUseCase } from '../../application/use-cases/CleanupOrphanOcrJobsUseCase';
import { OCR_CLEANUP_INTERVAL_MS, OcrCleanupScheduler } from './OcrCleanupScheduler';

describe('OcrCleanupScheduler', () => {
  const execute = jest.fn<Promise<number>, []>();
  let error: jest.SpyInstance;
  const scheduler = (): OcrCleanupScheduler =>
    new OcrCleanupScheduler({ execute } as unknown as CleanupOrphanOcrJobsUseCase);

  beforeEach(() => {
    jest.useFakeTimers();
    execute.mockReset().mockResolvedValue(0);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('sweeps at every interval, until the application stops', async () => {
    const running = scheduler();
    running.onModuleInit();

    await jest.advanceTimersByTimeAsync(2 * OCR_CLEANUP_INTERVAL_MS);
    running.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(OCR_CLEANUP_INTERVAL_MS);

    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('does not start a sweep while one is still running', async () => {
    execute.mockReturnValue(new Promise<number>(() => undefined));
    const running = scheduler();

    void running.sweep();
    await running.sweep();

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('survives a failed sweep', async () => {
    execute.mockRejectedValueOnce(new Error('volume gone'));
    const running = scheduler();

    await running.sweep();
    await running.sweep();

    expect(execute).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
