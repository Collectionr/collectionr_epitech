import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../../../../shared/infrastructure/redis/RedisModule';
import { runWithTimeout } from '../../../../shared/infrastructure/RunWithTimeout';
import { serializeOcrJobMessage } from '../../application/codecs/OcrMessageCodec';
import type { IOcrJobQueue } from '../../application/ports/IOcrJobQueue';
import type { OcrJobMessage } from '../../domain/entities/OcrMessages';
import { OCR_JOB_RECORD_TTL_MS } from '../../domain/rules/OcrPolicy';
import { OCR_JOBS_STREAM, OCR_PAYLOAD_FIELD, ocrJobRecordKey } from './OcrRedisKeys';

/** How long a user is kept waiting for Redis before being told the scan is unavailable. */
const OCR_QUEUE_TIMEOUT_MS = 2000;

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

    const replies = await runWithTimeout(transaction.exec(), OCR_QUEUE_TIMEOUT_MS, 'OCR queue');
    const failure = replies?.find(([error]) => error !== null)?.[0];
    if (replies === null || failure) {
      throw new Error('The OCR job could not be queued', { cause: failure });
    }
  }
}
