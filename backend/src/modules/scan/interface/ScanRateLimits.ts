import type { RateLimitOptions } from '../../auth/interface/decorators/RateLimit';

/**
 * Quota of scans per user (S03 §7 and §8.3, COLLR-541): each one writes up to megabytes on the
 * Shared Volume and costs an inference. Counted per account, so two users never share a counter.
 * `deny`: without Redis a scan cannot be queued anyway.
 */
export const SCAN_RATE_LIMIT: RateLimitOptions = {
  name: 'scan',
  onRedisFailure: 'deny',
  rules: [
    {
      scope: 'user',
      limit: { env: 'SCAN_RATE_LIMIT' },
      windowSeconds: { env: 'SCAN_RATE_LIMIT_WINDOW_SECONDS' },
    },
  ],
};
