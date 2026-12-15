// CSRF / cross-origin request validation (Security checks 19 and 20).
//
// The application authenticates API calls with either a Supabase session
// cookie or an explicit Bearer token. Cookie-authenticated state changes must
// never be accepted from another origin. Browsers always attach an Origin
// header to non-GET requests; non-browser clients (curl, tests) may omit it,
// which is safe because they cannot ride a victim's cookies.

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isStateChangingMethod(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}

export function normalizeOrigin(value: string | null | undefined): string | null {
  if (!value || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

function configuredOrigins(): Set<string> {
  const origins = new Set<string>();
  const candidates = [
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null,
  ];
  for (const candidate of candidates) {
    const origin = normalizeOrigin(candidate);
    if (origin) origins.add(origin);
  }
  if (process.env.NODE_ENV !== 'production') {
    origins.add('http://localhost:3000');
    origins.add('http://127.0.0.1:3000');
  }
  return origins;
}

export interface OriginCheckInput {
  method: string;
  origin?: string | null;
  referer?: string | null;
  secFetchSite?: string | null;
  requestOrigin: string;
}

export type OriginCheckResult = { allowed: true } | { allowed: false; reason: string };

export function checkRequestOrigin(input: OriginCheckInput): OriginCheckResult {
  if (!isStateChangingMethod(input.method)) return { allowed: true };

  // Fetch Metadata is authoritative when present: a cross-site browser
  // request is rejected even if Origin is omitted by an older client.
  if ((input.secFetchSite || '').toLowerCase() === 'cross-site') {
    return { allowed: false, reason: 'cross-site request' };
  }

  const allowed = configuredOrigins();
  const requestOrigin = normalizeOrigin(input.requestOrigin);
  if (requestOrigin) allowed.add(requestOrigin);

  const origin = normalizeOrigin(input.origin);
  if (origin) {
    return allowed.has(origin)
      ? { allowed: true }
      : { allowed: false, reason: 'untrusted origin' };
  }

  // Origin: null is sent by sandboxed iframes and opaque documents. It must
  // never authorize a state change.
  if (input.origin != null) {
    return { allowed: false, reason: 'opaque origin' };
  }

  // No Origin header: accept only if a Referer (when present) is trusted.
  const referer = normalizeOrigin(input.referer);
  if (input.referer != null && (!referer || !allowed.has(referer))) {
    return { allowed: false, reason: 'untrusted referer' };
  }

  return { allowed: true };
}
