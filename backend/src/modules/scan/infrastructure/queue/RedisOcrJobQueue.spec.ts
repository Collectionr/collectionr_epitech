import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { parseOcrJobMessage } from '../../application/codecs/OcrMessageCodec';
import { OcrJobNotQueuedError } from '../../application/errors/OcrJobNotQueuedError';
import type { OcrJobMessage } from '../../domain/entities/OcrMessages';
import { RedisOcrJobQueue } from './RedisOcrJobQueue';

const jobId = randomUUID();
const userId = randomUUID();
const job: OcrJobMessage = {
  jobId,
  imagePath: `jobs/${jobId}/input.jpg`,
  imageMimeType: 'image/jpeg',
  attempt: 1,
  submittedAt: new Date('2026-12-04T10:00:00.000Z'),
  expiresAt: new Date('2026-12-04T10:00:30.000Z'),
};

type Replies = [Error | null, unknown][] | null;

function fakeRedis(exec: () => Promise<Replies>): {
  client: Redis;
  commands: unknown[][];
} {
  const commands: unknown[][] = [];
  const transaction = {
    hset: (...args: unknown[]) => (commands.push(['hset', ...args]), transaction),
    pexpire: (...args: unknown[]) => (commands.push(['pexpire', ...args]), transaction),
    xadd: (...args: unknown[]) => (commands.push(['xadd', ...args]), transaction),
    exec,
  };
  return { client: { multi: () => transaction } as unknown as Redis, commands };
}

const succeed = (): Promise<Replies> =>
  Promise.resolve([
    [null, 6],
    [null, 1],
    [null, '1-0'],
  ]);

describe('RedisOcrJobQueue', () => {
  afterEach(() => jest.useRealTimers());

  it('records the owner of the job and queues the message in one transaction', async () => {
    const { client, commands } = fakeRedis(succeed);

    await new RedisOcrJobQueue(client).submit(job, userId);

    expect(commands.map(([name, key]) => [name, key])).toEqual([
      ['hset', `ocr:job:${jobId}`],
      ['pexpire', `ocr:job:${jobId}`],
      ['xadd', 'ocr:jobs'],
    ]);
    expect(commands[0][2]).toMatchObject({ user_id: userId, status: 'pending', attempt: '1' });
  });

  it('sends the worker a message of the contract, without any user data', async () => {
    const { client, commands } = fakeRedis(succeed);

    await new RedisOcrJobQueue(client).submit(job, userId);

    const [, , id, field, payload] = commands[2] as string[];
    expect([id, field]).toEqual(['*', 'payload']);
    expect(payload).not.toContain(userId);
    expect(parseOcrJobMessage(payload)).toEqual({ ok: true, value: job });
  });

  it.each<[string, () => Promise<Replies>]>([
    [
      'XADD failed',
      () =>
        Promise.resolve([
          [null, 6],
          [null, 1],
          [new Error('WRONGTYPE'), null],
        ]),
    ],
    ['the transaction was aborted', () => Promise.resolve(null)],
    [
      'Redis discarded the transaction',
      () =>
        Promise.reject(new Error('EXECABORT Transaction discarded because of previous errors.')),
    ],
  ])('says the job was not queued when %s', async (_label, exec) => {
    const { client } = fakeRedis(exec);

    await expect(new RedisOcrJobQueue(client).submit(job, userId)).rejects.toBeInstanceOf(
      OcrJobNotQueuedError,
    );
  });

  it.each<[string, () => Promise<Replies>]>([
    ['the connection is lost', () => Promise.reject(new Error('Connection is closed.'))],
    [
      'XADD succeeded but another command failed',
      () =>
        Promise.resolve([
          [new Error('WRONGTYPE'), null],
          [null, 1],
          [null, '1-0'],
        ]),
    ],
  ])('does not claim the job was not queued when %s', async (_label, exec) => {
    const { client } = fakeRedis(exec);

    const failure: unknown = await new RedisOcrJobQueue(client)
      .submit(job, userId)
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(OcrJobNotQueuedError);
  });

  it('gives up on a Redis that does not answer, without ruling the job out', async () => {
    jest.useFakeTimers();
    const { client } = fakeRedis(() => new Promise<Replies>(() => undefined));

    const failure = new RedisOcrJobQueue(client).submit(job, userId).catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(10_000);

    await expect(failure).resolves.not.toBeInstanceOf(OcrJobNotQueuedError);
    await expect(failure).resolves.toMatchObject({ message: 'OCR queue: timed out after 2000 ms' });
  });
});
