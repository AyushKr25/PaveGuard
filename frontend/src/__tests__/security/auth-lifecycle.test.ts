/** @jest-environment node */
import { safeRedirectPath } from '@/lib/safe-redirect';

describe('Security check 9 — auth redirect handling', () => {
  it('keeps same-origin relative paths', () => {
    expect(safeRedirectPath('/dashboard')).toBe('/dashboard');
    expect(safeRedirectPath('/settings?tab=security')).toBe('/settings?tab=security');
  });

  it('falls back when no destination is supplied', () => {
    expect(safeRedirectPath(null)).toBe('/dashboard');
    expect(safeRedirectPath(undefined)).toBe('/dashboard');
    expect(safeRedirectPath('')).toBe('/dashboard');
  });

  it.each([
    ['protocol-relative', '//evil.example'],
    ['normalized double slash', '/foo/..//evil.example'],
    ['encoded relative path', '%2Fdashboard'],
    ['absolute URL', 'https://evil.example/login'],
    ['http URL', 'http://evil.example'],
    ['scheme payload', 'javascript:alert(1)'],
    ['encoded protocol-relative', '%2F%2Fevil.example'],
    ['backslash', '/\\evil.example'],
    ['encoded backslash', '/%5Cevil.example'],
    ['CRLF injection', '/dashboard\r\nSet-Cookie: pwn=1'],
  ])('rejects %s', (_name, value) => {
    expect(safeRedirectPath(value)).toBe('/dashboard');
  });
});
