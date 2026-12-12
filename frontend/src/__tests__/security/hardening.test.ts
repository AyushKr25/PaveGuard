/** @jest-environment node */
/**
 * Security checks 24–30 — object safety, regex bounds, realtime, templates,
 * mass assignment and production hardening.
 */
import fs from 'fs';
import path from 'path';
import { hasDangerousKeys, sanitizeJson } from '@/lib/safe-object';
import { pickFields, PROFILE_UPDATE_FIELDS } from '@/lib/fields';
import { systemSettingSchema } from '@/lib/validation';
import { safeRedirectPath } from '@/lib/safe-redirect';
import { normalizeOrigin } from '@/lib/request-origin';
import { isAllowedAiRequest } from '@/lib/ai-proxy-policy';

const SRC = path.join(process.cwd(), 'src');
const ROOT = path.resolve(process.cwd(), '..');

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

describe('prototype pollution and safe merges (24)', () => {
  it('detects dangerous keys recursively', () => {
    const parsed = JSON.parse('{"safe":{"__proto__":{"admin":true}}}');
    expect(hasDangerousKeys(parsed)).toBe(true);
    expect(hasDangerousKeys({ safe: [{ constructor: 'x' }] })).toBe(true);
    expect(hasDangerousKeys({ safe: { prototype: 1 } })).toBe(true);
    expect(hasDangerousKeys({ safe: { nested: [1, 2, { ok: true }] } })).toBe(false);
  });

  it('strips dangerous keys instead of merging them', () => {
    const parsed = JSON.parse('{"ok":1,"__proto__":{"admin":true},"constructor":"x","nested":{"prototype":2,"ok":3}}');
    const clean = sanitizeJson(parsed);
    expect(JSON.stringify(clean)).not.toContain('__proto__');
    expect(JSON.stringify(clean)).not.toContain('constructor');
    expect(JSON.stringify(clean)).not.toContain('prototype');
    expect(clean).toMatchObject({ ok: 1, nested: { ok: 3 } });
  });

  it('rejects dangerous JSON in system settings', () => {
    const value = JSON.parse('{"__proto__":{"admin":true}}');
    expect(systemSettingSchema.safeParse({ key: 'feature', value }).success).toBe(false);
    expect(systemSettingSchema.safeParse({ key: 'feature', value: { safe: true } }).success).toBe(true);
  });
});

describe('bounded regex and URL inputs (25)', () => {
  it('bounds redirect and origin inputs before decoding/parsing', () => {
    const long = 'a'.repeat(3000);
    expect(safeRedirectPath(`/${long}`)).toBe('/dashboard');
    expect(normalizeOrigin(`https://${long}.example`)).toBeNull();
    expect(safeRedirectPath('/settings')).toBe('/settings');
  });

  it('rejects oversized proxy path segments without affecting valid routes', () => {
    expect(isAllowedAiRequest('POST', ['predict', 'frame'])).toBe(true);
    expect(isAllowedAiRequest('POST', ['predict', 'f'.repeat(200)])).toBe(false);
    expect(isAllowedAiRequest('GET', ['jobs', 'x'.repeat(200)])).toBe(false);
  });
});

describe('realtime and templates (26, 27)', () => {
  it('has no arbitrary WebSocket client or server handler', () => {
    const offenders = sourceFiles(SRC).filter((file) => /new WebSocket\(|new WebSocketServer\(/.test(fs.readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('scopes Supabase realtime to the current user and cleans up the channel', () => {
    const dashboard = read('frontend/src/app/dashboard/page.tsx');
    expect(dashboard).toContain('filter: `user_id=eq.${user.id}`');
    expect(dashboard).toContain('supabase.removeChannel(channel)');
  });

  it('has no server-side template engine or email template execution', () => {
    const offenders = sourceFiles(SRC).filter((file) =>
      /dangerouslySetInnerHTML|res\.render\(|renderToString\(|from 'handlebars'|from 'nodemailer'|from 'ejs'|from 'pug'|from 'mustache'/i.test(
        fs.readFileSync(file, 'utf8'),
      ),
    );
    expect(offenders).toEqual([]);

    const pkg = JSON.parse(read('frontend/package.json'));
    const packages = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(packages.filter((name) => /nodemailer|handlebars|ejs|pug|mustache|email-templates|mjml/i.test(name))).toEqual([]);
  });
});

describe('mass assignment (29)', () => {
  it('only picks explicitly allowed profile fields', () => {
    const safe = pickFields(
      { full_name: 'A', role: 'ADMIN', user_id: 'other', created_at: 'now', id: 'x' },
      PROFILE_UPDATE_FIELDS,
    );
    expect(safe).toEqual({ full_name: 'A' });
  });

  it('forces ownership from the verified session in create helpers', () => {
    const source = read('frontend/src/lib/supabase.ts');
    expect(source).toContain('const ownerId = await requireSessionUserId()');
    expect(source).toContain('user_id: ownerId');
    expect(source).not.toMatch(/insert\(detection\)/);
  });

  it('validates model create/activation payloads', () => {
    const route = read('frontend/src/app/api/admin/models/route.ts');
    expect(route).toContain('modelCreateSchema');
    expect(route).toContain('modelActivationSchema');
    expect(route).toContain('sanitizeJson');
  });
});

describe('production configuration and error handling (30)', () => {
  it('disables the image optimizer and sets no-store/noindex for APIs', () => {
    const config = read('frontend/next.config.js');
    expect(config).toMatch(/unoptimized: true/);
    expect(config).toMatch(/Cache-Control/);
    expect(config).toMatch(/X-Robots-Tag/);
  });

  it('sets no-store on middleware responses', () => {
    expect(read('frontend/src/middleware.ts')).toMatch(/headers\.set\('Cache-Control', 'no-store'\)/);
  });

  it('disables FastAPI interactive docs by default', () => {
    const config = read('ai-service/app/config.py');
    expect(config).toMatch(/enable_docs: bool = Field\(default=False, alias="AI_ENABLE_DOCS"\)/);
    const main = read('ai-service/app/main.py');
    expect(main).toContain('docs_url="/docs" if settings.enable_docs else None');
    expect(main).toContain('openapi_url="/openapi.json" if settings.enable_docs else None');
  });

  it('does not leak raw database errors from management routes', () => {
    const files = sourceFiles(path.join(SRC, 'app/api')).filter((file) => !file.includes('[...path]'));
    const offenders = files.filter((file) => /error\.message|\.stack\b/.test(fs.readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });
});

describe('dependency audit artifacts (28)', () => {
  it('uses patched framework and schema versions', () => {
    const pkg = JSON.parse(read('frontend/package.json'));
    expect(pkg.dependencies.next).toMatch(/^\^?14\.2\.35$/);
    expect(pkg.dependencies.zod).toMatch(/^\^?4\./);
  });

  it('removes unused vulnerable Python libraries and keeps requirements auditable', () => {
    const requirements = read('ai-service/requirements.txt');
    for (const removed of ['python-jose', 'passlib', 'onnxruntime', 'supervision', 'filterpy', 'scipy', 'scikit-learn', 'redis', 'httpx', 'Pillow']) {
      expect(requirements).not.toMatch(new RegExp(`^${removed}`, 'im'));
    }
    expect(requirements).toContain('PyYAML==6.0.4');
    expect(requirements).toContain('python-multipart==0.0.32');
  });

  it('has only dated, reasoned audit exceptions', () => {
    const entries = JSON.parse(read('scripts/security/dependency_allowlist.json'));
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry.reason.length).toBeGreaterThan(20);
      expect(Date.parse(entry.expires)).toBeGreaterThan(Date.parse('2027-01-01'));
    }
  });
});
