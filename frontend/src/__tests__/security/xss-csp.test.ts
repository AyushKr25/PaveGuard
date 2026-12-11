/**
 * Security check 11: XSS sinks, CSP, and cross-origin state changes.
 * @jest-environment node
 */
import fs from 'fs';
import path from 'path';
import {
  API_CONTENT_SECURITY_POLICY,
  buildContentSecurityPolicy,
  generateNonce,
} from '@/lib/csp';
import { checkRequestOrigin, isStateChangingMethod } from '@/lib/request-origin';

const SRC = path.join(process.cwd(), 'src');

function read(rel: string): string {
  return fs.readFileSync(path.join(SRC, rel), 'utf8');
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)
      ? [full]
      : [];
  });
}

describe('XSS sinks and CSP', () => {
  it('has no dangerous HTML/DOM execution sinks in application source', () => {
    const forbidden = /dangerouslySetInnerHTML|\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML|document\.write|\bnew Function\b|\beval\s*\(/;
    const offenders = sourceFiles(SRC)
      .filter((file) => forbidden.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC, file));
    expect(offenders).toEqual([]);
  });

  it('builds a nonce-based production CSP without unsafe-inline scripts', () => {
    const csp = buildContentSecurityPolicy({
      nonce: 'test-nonce-value',
      isDev: false,
      supabaseUrl: 'https://project.supabase.co',
    });
    expect(csp).toContain("script-src 'self' 'nonce-test-nonce-value' 'strict-dynamic'");
    expect(csp).not.toContain("script-src 'unsafe-inline'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain('https://project.supabase.co');
    expect(csp).toContain('wss://project.supabase.co');
  });

  it('only enables eval for local development', () => {
    const dev = buildContentSecurityPolicy({
      nonce: 'dev',
      isDev: true,
      supabaseUrl: 'https://project.supabase.co',
    });
    expect(dev).toContain("'unsafe-eval'");
    expect(dev).not.toContain('upgrade-insecure-requests');
  });

  it('generates a fresh, sufficiently long nonce', () => {
    const a = generateNonce();
    const b = generateNonce();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(20);
    expect(a).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });

  it('uses a deny-all CSP for API responses', () => {
    expect(API_CONTENT_SECURITY_POLICY).toContain("default-src 'none'");
    expect(API_CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
  });

  it('does not interpolate untrusted values into Leaflet HTML strings', () => {
    const map = read('app/map/page.tsx');
    expect(map).toContain('markerBadge');
    expect(map).toContain('textContent');
    expect(map).not.toMatch(/html:\s*`/);
  });

  it('keeps the page nonce path dynamic and removes the unauthenticated AI rewrite', () => {
    expect(read('app/layout.tsx')).toContain("export const dynamic = 'force-dynamic'");
    const config = fs.readFileSync(path.join(process.cwd(), 'next.config.js'), 'utf8');
    expect(config).not.toContain("source: '/ai/:path*'");
    expect(config).toContain('poweredByHeader: false');
  });

  it('rejects cross-origin state changes but permits same-origin and non-browser clients', () => {
    expect(isStateChangingMethod('GET')).toBe(false);
    expect(isStateChangingMethod('POST')).toBe(true);

    const base = {
      method: 'POST',
      requestOrigin: 'https://app.example',
      secFetchSite: 'same-origin',
    };
    expect(checkRequestOrigin({ ...base, origin: 'https://app.example' })).toEqual({ allowed: true });
    expect(checkRequestOrigin({ ...base, origin: 'https://evil.example' })).toEqual({
      allowed: false,
      reason: 'untrusted origin',
    });
    expect(checkRequestOrigin({ ...base, origin: null })).toEqual({ allowed: true });
    expect(checkRequestOrigin({ ...base, origin: 'null' })).toEqual({
      allowed: false,
      reason: 'opaque origin',
    });
    expect(
      checkRequestOrigin({ ...base, origin: 'https://app.example', secFetchSite: 'cross-site' }),
    ).toEqual({ allowed: false, reason: 'cross-site request' });
    expect(checkRequestOrigin({ method: 'GET', requestOrigin: 'https://app.example' })).toEqual({
      allowed: true,
    });
  });
});
