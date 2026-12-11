// Content Security Policy construction (Security check 11).
//
// Next.js reads the `nonce-...` token from the request CSP header and applies
// it to the framework bootstrap scripts during server rendering. Every page is
// dynamically rendered (see app/layout.tsx) so the nonce is always fresh.

const SCRIPT_NONCE_BYTES = 18;

export function generateNonce(): string {
  const bytes = new Uint8Array(SCRIPT_NONCE_BYTES);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    // Extremely old runtimes: randomUUID is still a CSPRNG. Strip dashes so
    // the value is valid base64url for CSP.
    return crypto.randomUUID().replace(/-/g, '');
  }
  let binary = '';
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary);
}

function supabaseHost(): string | null {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' ? url.host : null;
  } catch {
    return null;
  }
}

export interface CspOptions {
  nonce: string;
  isDev?: boolean;
  supabaseUrl?: string | null;
}

export function buildContentSecurityPolicy(options: CspOptions): string {
  const isDev = options.isDev ?? process.env.NODE_ENV === 'development';
  const host = options.supabaseUrl ? safeHost(options.supabaseUrl) : supabaseHost();

  const supabaseConnect = host ? ` https://${host} wss://${host}` : '';
  const supabaseMedia = host ? ` https://${host}` : '';
  const devConnect = isDev
    ? ' ws://localhost:3000 ws://127.0.0.1:3000 http://localhost:3000 http://127.0.0.1:3000'
    : '';
  const devScript = isDev ? " 'unsafe-eval'" : '';
  const upgrade = isDev ? '' : '; upgrade-insecure-requests';

  // style-src keeps 'unsafe-inline': React and Leaflet set style attributes,
  // which are covered by style-src-attr. Scripts never use unsafe-inline.
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${options.nonce}' 'strict-dynamic'${devScript}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: https://*.tile.openstreetmap.org https://unpkg.com https://lh3.googleusercontent.com https://avatars.githubusercontent.com${host ? ` https://${host}` : ''}`,
    "font-src 'self' data:",
    `connect-src 'self'${supabaseConnect}${devConnect}`,
    `media-src 'self' blob:${supabaseMedia}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ') + upgrade;
}

function safeHost(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' ? url.host : null;
  } catch {
    return null;
  }
}

// API responses never render HTML. A deny-all document policy removes any
// value from an injected HTML/JS payload if a route ever returns one.
export const API_CONTENT_SECURITY_POLICY =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
