/** @jest-environment node */
/**
 * Security checks 15 and 18 — JWT/session policy and secure randomness.
 */
import fs from 'fs';
import path from 'path';

const SRC = path.join(process.cwd(), 'src');
const ROOT = path.resolve(process.cwd(), '..');

function read(rel: string): string {
  return fs.readFileSync(path.join(SRC, rel), 'utf8');
}

describe('token verification and session policy', () => {
  it('verifies bearer tokens with getUser instead of trusting getSession', () => {
    expect(read('lib/api-auth.ts')).toContain('supabase.auth.getUser(token)');
    expect(read('app/api/ai/[...path]/route.ts')).toContain('supabase.auth.getUser(token)');
    expect(read('middleware.ts')).toContain('await supabase.auth.getUser()');
    for (const file of ['lib/api-auth.ts', 'middleware.ts']) {
      expect(read(file)).not.toContain('getSession(');
    }
  });

  it('never persists Supabase tokens in browser storage', () => {
    const stores = read('lib/stores.ts');
    expect(stores).toMatch(/version:\s*2/);
    expect(stores).toMatch(/partialize: \(state\) => \(\{ user: state\.user \}\)/);
    expect(stores).not.toMatch(/access_token/);
    expect(stores).not.toMatch(/refresh_token/);
  });

  it('disables session persistence for the service-role client', () => {
    const server = read('lib/supabase-server.ts');
    expect(server).toMatch(/autoRefreshToken:\s*false/);
    expect(server).toMatch(/persistSession:\s*false/);
  });

  it('enforces short-lived rotating tokens and reauthentication in config', () => {
    const config = fs.readFileSync(path.join(ROOT, 'supabase/config.toml'), 'utf8');
    expect(config).toMatch(/jwt_expiry = 3600/);
    expect(config).toMatch(/enable_refresh_token_rotation = true/);
    expect(config).toMatch(/refresh_token_reuse_interval = 10/);
    expect(config).toMatch(/reauthentication_interval = "24h"/);
    expect(config).toMatch(/secure_password_change = true/);
    expect(config).toMatch(/minimum_password_length = 8/);
  });

  it('revokes other sessions after a password change', () => {
    const settings = fs.readFileSync(path.join(SRC, 'app/settings/page.tsx'), 'utf8');
    expect(settings).toContain("signOut({ scope: 'others' })");
    const reset = fs.readFileSync(path.join(SRC, 'app/auth/reset-password/page.tsx'), 'utf8');
    expect(reset).toContain("signOut({ scope: 'global' })");
  });
});

describe('secure randomness', () => {
  function sourceFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(full);
      return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)
        ? [full]
        : [];
    });
  }

  it('does not use Math.random anywhere in application source', () => {
    const offenders = sourceFiles(SRC)
      .filter((file) => /Math\.random\s*\(/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC, file));
    expect(offenders).toEqual([]);
  });

  it('uses Web Crypto for CSP nonces and IDs', () => {
    expect(read('lib/csp.ts')).toContain('crypto.getRandomValues(bytes)');
    expect(read('lib/utils.ts')).toContain('crypto.randomUUID()');
    expect(read('lib/stores.ts')).toContain('crypto.randomUUID()');
  });

  it('uses uuid4 for AI job identifiers', () => {
    const main = fs.readFileSync(path.join(ROOT, 'ai-service/app/main.py'), 'utf8');
    expect(main).toContain('str(uuid.uuid4())');
  });
});
