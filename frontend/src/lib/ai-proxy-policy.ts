/**
 * Allowlist for the authenticated AI proxy (Security check 10).
 *
 * The proxy injects the service secret, so an authenticated user must not be
 * able to reach arbitrary AI-service paths (docs, OpenAPI, future admin
 * routes). Only the endpoints the product actually uses are exposed.
 */
const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isAllowedAiRequest(method: string, segments: string[]): boolean {
  if (segments.length === 0 || segments.length > 4) return false;
  // Bounded path length before any regex runs (check 25).
  if (segments.some((segment) => segment.length > 128)) return false;
  if (segments.some((segment) =>
    !segment ||
    segment === '.' ||
    segment === '..' ||
    segment.includes('/') ||
    segment.includes('\\') ||
    segment.includes('\0')
  )) {
    return false;
  }

  const verb = method.toUpperCase();

  if (segments[0] === 'jobs') {
    if (segments.length === 2) return verb === 'GET' && JOB_ID.test(segments[1]);
    if (segments.length === 3 && JOB_ID.test(segments[1])) {
      if (segments[2] === 'result') return verb === 'GET';
      if (segments[2] === 'cancel') return verb === 'POST';
    }
    return false;
  }

  const path = segments.join('/');
  if (verb === 'GET') return ['health', 'ready', 'model'].includes(path);
  if (verb === 'POST') {
    return ['predict/image', 'predict/frame', 'predict/video', 'track/frame', 'severity'].includes(path);
  }
  return false;
}

// Resource limits applied before any bytes reach the AI service (check 16).
export function aiBodyLimitBytes(segments: string[]): number {
  const path = segments.join('/');
  // Multipart boundaries and field names add a small amount to the file size.
  const formOverhead = 64 * 1024;
  if (path === 'predict/video') return 100 * 1024 * 1024 + formOverhead;
  if (path === 'predict/image') return 10 * 1024 * 1024 + formOverhead;
  if (path === 'predict/frame' || path === 'track/frame') return 5 * 1024 * 1024;
  if (path === 'severity') return 64 * 1024;
  return 0;
}

export function aiTimeoutMs(method: string, segments: string[]): number {
  const path = segments.join('/');
  if (path === 'predict/video') return 300_000;
  if (path.startsWith('jobs/') && path.endsWith('/result')) return 300_000;
  // A Render instance may need to start and download the model on the first request.
  if (path.startsWith('jobs/')) return 15_000;
  return 90_000;
}
