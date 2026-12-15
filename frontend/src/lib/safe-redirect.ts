/**
 * Restrict post-auth redirects to same-origin relative paths.
 *
 * The auth callback receives `?next=` from the URL. Building a redirect from
 * it without validation allows `//evil.example` or `https://evil.example`
 * open redirects, which are commonly used in phishing after a real login.
 */
export function safeRedirectPath(
  value: string | null | undefined,
  fallback = '/dashboard'
): string {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return fallback;
  // Bound the input before decoding so oversized inputs cannot be used for
  // decode/regex work (check 25).
  if (value.length > 2048) return fallback;

  // Percent-decode first so encoded backslashes/slashes cannot slip through.
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return fallback;
  }
  if (decoded.length > 2048) return fallback;

  if (
    !decoded.startsWith('/') ||
    decoded.startsWith('//') ||
    decoded.includes('\\') ||
    /[\u0000-\u001f\u007f]/.test(decoded)
  ) {
    return fallback;
  }

  // Resolve against a fixed origin: anything that escapes it is rejected.
  try {
    const resolved = new URL(decoded, 'https://paveguard.invalid');
    if (resolved.origin !== 'https://paveguard.invalid' || resolved.pathname.startsWith('//')) return fallback;
  } catch {
    return fallback;
  }

  return value;
}
