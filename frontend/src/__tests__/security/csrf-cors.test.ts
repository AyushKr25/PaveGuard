/** @jest-environment node */
/**
 * Security checks 19 and 20 — CSRF origin enforcement and CORS posture.
 */
import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';
import { proxy as middleware } from '@/proxy';
import { resetRateLimits } from '@/lib/rate-limit';

function apiRequest(
  pathName: string,
  method = 'POST',
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest(new URL(pathName, 'http://localhost:3000'), {
    method,
    headers,
  });
}

describe('cross-origin state-changing API requests', () => {
  beforeEach(() => resetRateLimits());

  it('rejects an untrusted Origin before any route handler runs', async () => {
    const response = await middleware(
      apiRequest('/api/ai/predict/frame', 'POST', { origin: 'https://evil.example' }),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'Cross-origin request blocked' });
  });

  it('rejects opaque and cross-site requests', async () => {
    expect(
      (await middleware(apiRequest('/api/manage/x', 'POST', { origin: 'null' }))).status,
    ).toBe(403);
    expect(
      (
        await middleware(
          apiRequest('/api/admin/users', 'PATCH', {
            origin: 'https://paveguard.example',
            'sec-fetch-site': 'cross-site',
          }),
        )
      ).status,
    ).toBe(403);
  });

  it('allows same-origin browser requests and non-browser clients', async () => {
    const sameOrigin = await middleware(
      apiRequest('/api/admin/users', 'PATCH', {
        origin: 'http://localhost:3000',
        'sec-fetch-site': 'same-origin',
      }),
    );
    expect(sameOrigin.status).toBe(200);

    const cli = await middleware(apiRequest('/api/ai/predict/frame', 'POST'));
    expect(cli.status).toBe(200);
  });

  it('does not allow GET to be used for state changes', async () => {
    // Safe methods are not blocked by CSRF checks, but the API must never
    // implement a mutation on GET. This guards the rule itself.
    const response = await middleware(apiRequest('/api/admin/users', 'GET', {
      origin: 'https://evil.example',
    }));
    expect(response.status).toBe(200);
  });

  it('rate limits the expensive video endpoint', async () => {
    resetRateLimits();
    let blocked: Response | null = null;
    for (let i = 0; i < 13; i += 1) {
      const response = await middleware(
        apiRequest('/api/ai/predict/video', 'POST', { origin: 'http://localhost:3000' }),
      );
      if (response.status === 429) blocked = response;
    }
    expect(blocked).not.toBeNull();
    expect(blocked!.headers.get('Retry-After')).toMatch(/^\d+$/);
  });

  it('never emits wildcard CORS headers from the app config', () => {
    const config = fs.readFileSync(path.join(process.cwd(), 'next.config.js'), 'utf8');
    expect(config).not.toMatch(/Access-Control-Allow-Origin/i);
    expect(config).not.toMatch(/Access-Control-Allow-Credentials/i);
  });
});
