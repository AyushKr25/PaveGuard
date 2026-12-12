// Outbound request destination validation (Security check 21).
//
// No route accepts a user-supplied fetch URL. The only server-side outbound
// destination is AI_SERVICE_URL, which is deployment configuration rather than
// request input; it is still validated to prevent a compromised/mistaken config
// from turning the proxy into an internal-service or cloud-metadata client.

const BLOCKED_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.azure.com',
  'metadata',
  '100.100.100.200',
]);

export class OutboundUrlError extends Error {}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '::1' ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0'
  ) {
    return true;
  }
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^127\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  const match = host.match(/^172\.(\d{1,3})\./);
  if (match && Number(match[1]) >= 16 && Number(match[1]) <= 31) return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(host) || /^fe80:/i.test(host)) return true;
  return false;
}

export interface ServiceUrlOptions {
  isProduction?: boolean;
  allowPrivate?: boolean;
}

export function resolveAiServiceUrl(
  raw: string | undefined,
  options: ServiceUrlOptions = {},
): string {
  const value = (raw || 'http://localhost:8000').trim();
  if (!value || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new OutboundUrlError('Invalid AI service URL');
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OutboundUrlError('Invalid AI service URL');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new OutboundUrlError('AI service URL must use HTTP(S)');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new OutboundUrlError('AI service URL cannot contain credentials, query or fragment');
  }

  const hostname = url.hostname.toLowerCase();
  if (BLOCKED_HOSTS.has(hostname) || /^169\.254\./.test(hostname)) {
    throw new OutboundUrlError('Cloud metadata and link-local destinations are forbidden');
  }

  const isProduction = options.isProduction ?? process.env.NODE_ENV === 'production';
  const allowPrivate =
    options.allowPrivate ?? process.env.AI_ALLOW_PRIVATE_SERVICE_URL === 'true';
  if (isProduction) {
    if (!allowPrivate && url.protocol !== 'https:') {
      throw new OutboundUrlError('Production AI service URL must use HTTPS');
    }
    if (!allowPrivate && isPrivateHost(hostname)) {
      throw new OutboundUrlError(
        'Private AI service destinations require AI_ALLOW_PRIVATE_SERVICE_URL=true',
      );
    }
  }

  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}
