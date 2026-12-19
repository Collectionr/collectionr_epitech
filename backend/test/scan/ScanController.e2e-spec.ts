// Injected before AppModule loads: the global limiter is not under test, the scan quota is small.
process.env.THROTTLE_LIMIT = '100000';
process.env.AUTH_REGISTER_RATE_LIMIT = '1000';
process.env.SCAN_RATE_LIMIT = '5';

import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import request from 'supertest';
import { parseOcrJobMessage } from '../../src/modules/scan/application/codecs/OcrMessageCodec';
import { OCR_SHARED_DIR } from '../../src/modules/scan/infrastructure/storage/SharedVolumeScanImageStore';
import { createAuthTestApp } from '../auth/AuthTestDoubles';
import type { AuthTestContext } from '../auth/AuthTestDoubles';
import { detailedPicture } from './ScanImages';

const volume = mkdtempSync(join(tmpdir(), 'ocr-e2e-'));

// Real bcrypt (cost 12) on every registration.
jest.setTimeout(60_000);

describe('ScanController (e2e)', () => {
  let context: AuthTestContext;
  let photo: Buffer;
  /** What the OCR queue double received: the payloads of ocr:jobs and the owners of the jobs. */
  const queued: string[] = [];
  const owners = new Map<string, string>();
  let queueRefuses = false;
  /** How long the double takes to run a transaction: a stalled Redis still runs it in the end. */
  let queueDelayMs = 0;

  const http = (): ReturnType<typeof request> => request(context.app.getHttpServer());

  beforeAll(async () => {
    context = await createAuthTestApp({ overrides: [{ token: OCR_SHARED_DIR, value: volume }] });
    // The real queue adapter runs, on a Redis double that only records the transaction.
    Object.assign(context.redis, {
      multi: () => {
        const pending: (() => void)[] = [];
        const transaction = {
          hset: (key: string, fields: { user_id: string }) => {
            pending.push(() => owners.set(key, fields.user_id));
            return transaction;
          },
          pexpire: () => transaction,
          xadd: (_stream: string, _id: string, _field: string, payload: string) => {
            pending.push(() => queued.push(payload));
            return transaction;
          },
          exec: async () => {
            if (queueRefuses) {
              throw new Error('EXECABORT Transaction discarded (10.0.0.7:6379)');
            }
            await new Promise((resolve) => setTimeout(resolve, queueDelayMs));
            pending.forEach((apply) => apply());
            return pending.map(() => [null, 'OK']);
          },
        };
        return transaction;
      },
    });
    photo = await detailedPicture().jpeg().toBuffer();
  });

  afterAll(async () => {
    await context.app.close();
    rmSync(volume, { recursive: true, force: true });
  });

  beforeEach(() => {
    context.redis.resetCounters();
    rmSync(join(volume, 'jobs'), { recursive: true, force: true });
    queued.length = 0;
    owners.clear();
    queueRefuses = false;
    queueDelayMs = 0;
  });

  let accounts = 0;
  /** A real account in the store and an access token for it. */
  async function account(): Promise<{ id: string; token: string }> {
    accounts += 1;
    const response = await http()
      .post('/api/v1/auth/register')
      .send({
        email: `scanner${accounts}@example.com`,
        password: 'Str0ngPassw0rd!',
        username: `scanner_${String(accounts).padStart(4, '0')}`,
        acceptedTermsVersion: '1',
      });
    const { id } = response.body as { id: string };
    const pair = await context.tokens.issueTokenPair(id);
    return { id, token: pair.accessToken };
  }

  const scan = (token: string): request.Test =>
    http().post('/api/v1/scan').set('Authorization', `Bearer ${token}`);

  const storedJobs = (): Promise<string[]> => readdir(join(volume, 'jobs')).catch(() => []);

  it('stores the image, queues the job and answers 202 with the job id', async () => {
    const user = await account();

    const response = await scan(user.token).attach('image', photo, 'card.jpg').expect(202);

    const body = response.body as { jobId: string; status: string; expiresAt: string };
    expect(body.status).toBe('pending');
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now());
    await expect(storedJobs()).resolves.toEqual([body.jobId]);
    const stored = await readFile(join(volume, 'jobs', body.jobId, 'input.jpg'));
    expect((await sharp(stored).metadata()).format).toBe('jpeg');
    expect(queued).toHaveLength(1);
    expect(parseOcrJobMessage(queued[0])).toMatchObject({
      ok: true,
      value: { jobId: body.jobId, imagePath: `jobs/${body.jobId}/input.jpg`, attempt: 1 },
    });
    expect(queued[0]).not.toContain(user.id);
    expect(owners.get(`ocr:job:${body.jobId}`)).toBe(user.id);
  });

  it('ignores the file name and content type of the client', async () => {
    const { token } = await account();
    const png = await detailedPicture().png().toBuffer();

    await scan(token)
      .attach('image', png, { filename: '../../etc/passwd', contentType: 'text/plain' })
      .expect(202);
  });

  it('refuses a request without a token, storing nothing', async () => {
    await http().post('/api/v1/scan').attach('image', photo, 'card.jpg').expect(401);

    await expect(storedJobs()).resolves.toEqual([]);
  });

  it('refuses an image over 10 MB with 413', async () => {
    const { token } = await account();
    const oversized = Buffer.concat([photo, Buffer.alloc(10 * 1024 * 1024)]);

    const response = await scan(token).attach('image', oversized, 'card.jpg').expect(413);

    expect(response.body).toMatchObject({
      statusCode: 413,
      message: 'The image must not exceed 10 MB',
      path: '/api/v1/scan',
    });
    await expect(storedJobs()).resolves.toEqual([]);
  });

  it('accepts an image just under 10 MB, above the default body limit', async () => {
    const { token } = await account();
    // Bytes after the end of a JPEG are ignored by decoders: a valid picture, heavy on the wire.
    const heavy = Buffer.concat([photo, Buffer.alloc(10 * 1024 * 1024 - photo.length)]);

    await scan(token).attach('image', heavy, 'card.jpg').expect(202);
  });

  it('refuses another format with 415', async () => {
    const { token } = await account();

    await scan(token).attach('image', Buffer.from('%PDF-1.7'), 'card.jpg').expect(415);
  });

  it('refuses a blurry or a tiny picture with 422', async () => {
    const { token } = await account();
    const blurry = await detailedPicture().blur(12).jpeg().toBuffer();
    const tiny = await detailedPicture(200, 300).jpeg().toBuffer();

    await scan(token).attach('image', blurry, 'card.jpg').expect(422);
    await scan(token).attach('image', tiny, 'card.jpg').expect(422);

    await expect(storedJobs()).resolves.toEqual([]);
    expect(queued).toHaveLength(0);
  });

  it.each<[string, (test: request.Test) => request.Test]>([
    ['a JSON body', (test) => test.send({ image: 'base64' })],
    ['no body', (test) => test],
    ['another field name', (test) => test.attach('photo', Buffer.from('x'), 'card.jpg')],
    [
      'an extra text field',
      (test) => test.field('userId', 'someone').attach('image', Buffer.from('x'), 'a.jpg'),
    ],
    [
      'two files',
      (test) =>
        test.attach('image', Buffer.from('x'), 'a.jpg').attach('image', Buffer.from('y'), 'b.jpg'),
    ],
    ['an empty file', (test) => test.attach('image', Buffer.alloc(0), 'card.jpg')],
    [
      'a broken multipart body',
      (test) => test.set('Content-Type', 'multipart/form-data; boundary=x').send('--x\r\nnope'),
    ],
  ])('refuses %s with 400', async (_label, build) => {
    const { token } = await account();

    await build(scan(token)).expect(400);

    await expect(storedJobs()).resolves.toEqual([]);
  });

  it('answers a generic 503 and keeps no image when Redis refuses the job', async () => {
    const { token } = await account();
    queueRefuses = true;

    const response = await scan(token).attach('image', photo, 'card.jpg').expect(503);

    expect(response.body).toMatchObject({ statusCode: 503, message: 'An internal error occurred' });
    expect(JSON.stringify(response.body)).not.toContain('10.0.0.7');
    await expect(storedJobs()).resolves.toEqual([]);
  });

  it('keeps the image of a job that Redis queues after the backend gave up', async () => {
    const { token } = await account();
    queueDelayMs = 2500;

    await scan(token).attach('image', photo, 'card.jpg').expect(503);
    await new Promise((resolve) => setTimeout(resolve, 1000));

    expect(queued).toHaveLength(1);
    const message = parseOcrJobMessage(queued[0]);
    if (!message.ok) {
      throw new Error('The queued message is not a valid job');
    }
    await expect(readFile(join(volume, message.value.imagePath))).resolves.not.toHaveLength(0);
  });

  it('answers 429 beyond the quota, with a counter of its own for each user', async () => {
    const greedy = await account();
    const other = await account();
    for (let i = 0; i < 5; i += 1) {
      await scan(greedy.token).attach('image', photo, 'card.jpg').expect(202);
    }

    const refused = await scan(greedy.token).attach('image', Buffer.from('x'), 'a.jpg').expect(429);

    expect(refused.headers['retry-after']).toBe('60');
    await scan(other.token).attach('image', photo, 'card.jpg').expect(202);
    expect(queued).toHaveLength(6);
  });

  it('documents the route as a multipart upload', async () => {
    const response = await http().get('/api/docs-json').expect(200);

    const { paths } = response.body as {
      paths: Record<string, { post: { requestBody: { content: object }; tags: string[] } }>;
    };
    expect(paths['/api/v1/scan'].post.tags).toEqual(['Scan']);
    expect(Object.keys(paths['/api/v1/scan'].post.requestBody.content)).toEqual([
      'multipart/form-data',
    ]);
  });
});
