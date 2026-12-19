import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../../../../shared/infrastructure/redis/RedisModule';
import { runWithTimeout } from '../../../../shared/infrastructure/RunWithTimeout';
import { serializeOcrJobMessage } from '../../application/codecs/OcrMessageCodec';
import { OcrJobNotQueuedError } from '../../application/errors/OcrJobNotQueuedError';
import type { IOcrJobQueue } from '../../application/ports/IOcrJobQueue';
import type { OcrJobMessage } from '../../domain/entities/OcrMessages';
import { OCR_JOB_RECORD_TTL_MS } from '../../domain/rules/OcrPolicy';
import { OCR_JOBS_STREAM, OCR_PAYLOAD_FIELD, ocrJobRecordKey } from './OcrRedisKeys';

/** How long a user is kept waiting for Redis before being told the scan is unavailable. */
const OCR_QUEUE_TIMEOUT_MS = 2000;

/** Error code of an EXEC that Redis discarded as a whole, e.g. a write refused on a full queue. */
const DISCARDED_TRANSACTION_CODE = 'EXECABORT';

type ExecReplies = [Error | null, unknown][] | null;

/**
 * The OCR queue on Redis Streams (contract §3). The job record (hash `ocr:job:<jobId>`: owner and
 * state) and the entry of `ocr:jobs` are written in one MULTI: a worker never sees a job whose
 * owner the backend does not know. The stream is not trimmed: the workers delete what they
 * acknowledge, and trimming would silently drop jobs.
 */
@Injectable()
export class RedisOcrJobQueue implements IOcrJobQueue {
  constructor(@Inject(REDIS_CLIENT) private readonly redisClient: Redis) {}

  async submit(job: OcrJobMessage, ownerId: string): Promise<void> {
    const payload = serializeOcrJobMessage(job);
    const recordKey = ocrJobRecordKey(job.jobId);
    const transaction = this.redisClient
      .multi()
      .hset(recordKey, {
        user_id: ownerId,
        status: 'pending',
        attempt: String(job.attempt),
        image_mime_type: job.imageMimeType,
        submitted_at: job.submittedAt.toISOString(),
        expires_at: job.expiresAt.toISOString(),
      })
      .pexpire(recordKey, OCR_JOB_RECORD_TTL_MS)
      .xadd(OCR_JOBS_STREAM, '*', OCR_PAYLOAD_FIELD, payload);

    let replies: ExecReplies;
    try {
      // The timeout stops the wait, not the commands: Redis may still run them afterwards.
      replies = await runWithTimeout(transaction.exec(), OCR_QUEUE_TIMEOUT_MS, 'OCR queue');
    } catch (error) {
      if (error instanceof Error && error.message.startsWith(DISCARDED_TRANSACTION_CODE)) {
        throw new OcrJobNotQueuedError(error);
      }
      throw error;
    }
    this.assertQueued(replies);
  }

  /** A command that fails inside EXEC does not undo the others: only XADD decides for the workers. */
  private assertQueued(replies: ExecReplies): void {
    if (replies === null) {
      throw new OcrJobNotQueuedError();
    }
    const published = replies[replies.length - 1]?.[0] === null;
    const failure = replies.find(([error]) => error !== null)?.[0];
    if (!published) {
      throw new OcrJobNotQueuedError(failure);
    }
    if (failure) {
      throw new Error('The OCR job was queued without its record', { cause: failure });
    }
  }
}
