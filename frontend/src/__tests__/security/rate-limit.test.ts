/** @jest-environment node */
/**
 * Security check 16 — rate limits and trusted client identity.
 */
import {
  apiRateLimitRule,
  checkRateLimit,
  clientRateLimitKey,
  resetRateLimits,
} from '@/lib/rate-limit';

describe('fixed-window rate limiting', () => {
  beforeEach(() => resetRateLimits());

  it('allows exactly the limit then rejects with retry information', () => {
    const options = { limit: 3, windowMs: 60_000, now: 1_000 };
    expect(checkRateLimit('k', options)).toMatchObject({ allowed: true, remaining: 2 });
    expect(checkRateLimit('k', options)).toMatchObject({ allowed: true, remaining: 1 });
    expect(checkRateLimit('k', options)).toMatchObject({ allowed: true, remaining: 0 });
    expect(checkRateLimit('k', options)).toMatchObject({
      allowed: false,
      remaining: 0,
      retryAfterSeconds: 60,
    });
  });

  it('resets at the next window and isolates keys', () => {
    expect(checkRateLimit('a', { limit: 1, windowMs: 1_000, now: 0 }).allowed).toBe(true);
    expect(checkRateLimit('a', { limit: 1, windowMs: 1_000, now: 500 }).allowed).toBe(false);
    expect(checkRateLimit('b', { limit: 1, windowMs: 1_000, now: 500 }).allowed).toBe(true);
    expect(checkRateLimit('a', { limit: 1, windowMs: 1_000, now: 1_000 }).allowed).toBe(true);
  });

  it('applies stricter limits to expensive AI endpoints', () => {
    expect(apiRateLimitRule('POST', '/api/ai/predict/video').limit).toBe(12);
    expect(apiRateLimitRule('POST', '/api/ai/predict/image').limit).toBe(60);
    expect(apiRateLimitRule('POST', '/api/ai/predict/frame').limit).toBe(900);
    expect(apiRateLimitRule('GET', '/api/ai/jobs/x').limit).toBe(300);
    expect(apiRateLimitRule('PATCH', '/api/admin/settings').limit).toBe(120);
    expect(apiRateLimitRule('GET', '/api/manager/detections').limit).toBe(120);
  });

  it('uses the trusted peer address and ignores spoofable headers by default', () => {
    const headers = {
      get: (name: string) =>
        name.toLowerCase() === 'x-forwarded-for' ? '203.0.113.9, 10.0.0.1' : null,
    };
    expect(clientRateLimitKey({ ip: '198.51.100.4', headers })).toBe('198.51.100.4');
    expect(clientRateLimitKey({ ip: null, headers })).toBe('unknown');

    process.env.TRUST_PROXY_HEADERS = 'true';
    try {
      expect(clientRateLimitKey({ ip: null, headers })).toBe('203.0.113.9');
    } finally {
      delete process.env.TRUST_PROXY_HEADERS;
    }
  });
});
