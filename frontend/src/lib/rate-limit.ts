// In-process fixed-window rate limiting (Security check 16).
//
// This is a first line of defence that works on every deployment target. It is
// per-instance, so the AI service also enforces its own limits closer to the
// expensive work. Keys are caller identifiers (IP or verified user id), never
// attacker-supplied header values unless a trusted proxy is configured.

export interface RateLimitOptions {
  limit: number;
  windowMs: number;
  now?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
  limit: number;
}

interface WindowState {
  count: number;
  resetAt: number;
}

const WINDOWS = new Map<string, WindowState>();
const MAX_KEYS = 10_000;

export function resetRateLimits(): void {
  WINDOWS.clear();
}

function prune(now: number): void {
  if (WINDOWS.size < MAX_KEYS) return;
  for (const [key, state] of WINDOWS) {
    if (state.resetAt <= now) WINDOWS.delete(key);
  }
  // Still full of live entries: drop the oldest insertion (Map preserves it).
  while (WINDOWS.size >= MAX_KEYS) {
    const oldest = WINDOWS.keys().next().value;
    if (oldest === undefined) break;
    WINDOWS.delete(oldest);
  }
}

export function checkRateLimit(key: string, options: RateLimitOptions): RateLimitResult {
  const now = options.now ?? Date.now();
  const windowMs = Math.max(1, options.windowMs);
  const limit = Math.max(1, options.limit);
  prune(now);

  const state = WINDOWS.get(key);
  if (!state || state.resetAt <= now) {
    WINDOWS.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: limit - 1, retryAfterSeconds: 0, limit };
  }

  if (state.count >= limit) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((state.resetAt - now) / 1000)),
      limit,
    };
  }

  state.count += 1;
  return { allowed: true, remaining: limit - state.count, retryAfterSeconds: 0, limit };
}

export interface ApiRateLimitRule {
  bucket: string;
  limit: number;
  windowMs: number;
}

// Live inference is intentionally framed at up to ~15 requests/second. The
// expensive one-shot endpoints are far stricter.
export function apiRateLimitRule(method: string, pathname: string): ApiRateLimitRule {
  const minute = 60_000;
  if (pathname === '/api/ai/predict/frame' || pathname === '/api/ai/track/frame') {
    return { bucket: 'ai-frame', limit: 900, windowMs: minute };
  }
  if (pathname === '/api/ai/predict/image') {
    return { bucket: 'ai-image', limit: 60, windowMs: minute };
  }
  if (pathname === '/api/ai/predict/video') {
    return { bucket: 'ai-video', limit: 12, windowMs: minute };
  }
  if (pathname.startsWith('/api/ai/')) {
    return { bucket: 'ai', limit: 300, windowMs: minute };
  }
  if (pathname.startsWith('/api/admin/') || pathname.startsWith('/api/manager/')) {
    return { bucket: 'management', limit: 120, windowMs: minute };
  }
  return { bucket: 'api', limit: 600, windowMs: minute };
}

export function clientRateLimitKey(request: {
  ip?: string | null;
  headers: { get(name: string): string | null };
}): string {
  if (request.ip) return request.ip;
  // X-Forwarded-For is trivially spoofable unless a trusted proxy overwrites
  // it, so it is only honoured when explicitly configured.
  if (process.env.TRUST_PROXY_HEADERS === 'true') {
    const forwarded = request.headers.get('x-forwarded-for');
    const first = forwarded?.split(',')[0]?.trim();
    if (first) return first;
  }
  return 'unknown';
}
