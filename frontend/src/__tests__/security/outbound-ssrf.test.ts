/** @jest-environment node */
/**
 * Security check 21 — outbound destinations, SSRF and safe data conversion.
 */
import fs from 'fs';
import path from 'path';
import { OutboundUrlError, resolveAiServiceUrl } from '@/lib/outbound';
import { normalizeAiApiBase } from '@/lib/ai-api';
import { dataUrlToBlob } from '@/lib/detection-save';

describe('outbound AI service destination validation', () => {
  it('allows the local development service and a public production HTTPS service', () => {
    expect(resolveAiServiceUrl(undefined, { isProduction: false })).toBe('http://localhost:8000');
    expect(
      resolveAiServiceUrl('https://ai.example.com/', { isProduction: true }),
    ).toBe('https://ai.example.com');
  });

  it.each([
    'file:///etc/passwd',
    'gopher://127.0.0.1:6379/_INFO',
    'http://169.254.169.254/latest/meta-data',
    'http://metadata.google.internal/computeMetadata/v1',
    'https://user:password@ai.example.com',
    'https://ai.example.com/?target=http://169.254.169.254',
    'https://ai.example.com/#fragment',
  ])('rejects unsafe destination %s', (value) => {
    expect(() => resolveAiServiceUrl(value, { isProduction: false })).toThrow(OutboundUrlError);
  });

  it('requires HTTPS and an explicit opt-in for private production destinations', () => {
    expect(() => resolveAiServiceUrl('http://ai.example.com', { isProduction: true })).toThrow();
    expect(() => resolveAiServiceUrl('http://10.0.0.8:8000', { isProduction: true })).toThrow();
    expect(
      resolveAiServiceUrl('http://10.0.0.8:8000', {
        isProduction: true,
        allowPrivate: true,
      }),
    ).toBe('http://10.0.0.8:8000');
  });

  it('never follows upstream redirects in the AI proxy', () => {
    const route = fs.readFileSync(
      path.join(process.cwd(), 'src/app/api/ai/[...path]/route.ts'),
      'utf8',
    );
    expect(route).toContain("redirect: 'manual'");
    expect(route).toContain('resolveAiServiceUrl(process.env.AI_SERVICE_URL)');
    expect(route).not.toContain('request.headers.forEach');
    expect(route).not.toContain('new Headers(request.headers)');
    expect(route).not.toContain('request.nextUrl.href');
  });
});

describe('browser URL handling', () => {
  it('forces the AI client onto a same-origin relative proxy path', () => {
    expect(normalizeAiApiBase('/api/ai')).toBe('/api/ai');
    expect(normalizeAiApiBase('/api/ai/')).toBe('/api/ai');
    for (const value of [
      'https://evil.example/api',
      '//evil.example/api',
      'http://169.254.169.254',
      '/\\evil.example',
      'javascript:alert(1)',
    ]) {
      expect(normalizeAiApiBase(value)).toBe('/api/ai');
    }
  });

  it('decodes image data URLs locally without fetching', async () => {
    const blob = await dataUrlToBlob('data:image/png;base64,aGVsbG8=');
    expect(blob.type).toBe('image/png');
    expect(blob.size).toBe(5);

    await expect(dataUrlToBlob('https://evil.example/image.png')).rejects.toThrow();
    await expect(dataUrlToBlob('http://169.254.169.254/latest')).rejects.toThrow();
    await expect(dataUrlToBlob('data:image/svg+xml;base64,PHN2Zz4=')).rejects.toThrow();
    await expect(dataUrlToBlob('data:image/png;base64,not base64!')).rejects.toThrow();
  });
});
