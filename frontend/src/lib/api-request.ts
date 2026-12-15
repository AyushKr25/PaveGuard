import { NextResponse, type NextRequest } from 'next/server';
import { checkRequestOrigin } from '@/lib/request-origin';
import { apiRateLimitRule, checkRateLimit, clientRateLimitKey } from '@/lib/rate-limit';

export function checkApiRequest(request: NextRequest): NextResponse | null {
  const pathname = request.nextUrl.pathname;
  const originCheck = checkRequestOrigin({
    method: request.method,
    origin: request.headers.get('origin'),
    referer: request.headers.get('referer'),
    secFetchSite: request.headers.get('sec-fetch-site'),
    requestOrigin: request.nextUrl.origin,
  });
  if (!originCheck.allowed) {
    return NextResponse.json({ error: 'Cross-origin request blocked' }, { status: 403 });
  }

  const rule = apiRateLimitRule(request.method, pathname);
  const limit = checkRateLimit(`${rule.bucket}:${clientRateLimitKey(request)}`, {
    limit: rule.limit,
    windowMs: rule.windowMs,
  });
  if (!limit.allowed) {
    const response = NextResponse.json(
      { error: 'Too many requests. Try again shortly.' },
      {
        status: 429,
        headers: {
          'Retry-After': String(limit.retryAfterSeconds),
          'X-RateLimit-Limit': String(limit.limit),
          'X-RateLimit-Remaining': '0',
        },
      },
    );
    return response;
  }
  return null;
}
