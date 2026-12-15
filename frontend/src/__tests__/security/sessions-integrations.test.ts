/** @jest-environment node */
/**
 * Security checks 22 and 23 — session cookie attributes/invalidation and
 * identity-provider integrations.
 */
import fs from 'fs';
import path from 'path';

const SRC = path.join(process.cwd(), 'src');
const ROOT = path.resolve(process.cwd(), '..');

function readMigration(name: string): string {
  return fs.readFileSync(path.join(ROOT, 'supabase/migrations', name), 'utf8');
}

function read(rel: string): string {
  return fs.readFileSync(path.join(SRC, rel), 'utf8');
}

describe('session cookies and invalidation', () => {
  it('uses explicit SameSite/Secure cookie options on every Supabase client', () => {
    const options = read('lib/cookie-options.ts');
    expect(options).toContain("sameSite: 'lax'");
    expect(options).toContain("process.env.NODE_ENV === 'production'");
    for (const file of ['lib/supabase.ts', 'lib/supabase-server.ts', 'proxy.ts']) {
      expect(read(file)).toContain('cookieOptions: supabaseCookieOptions()');
    }
  });

  it('explains why auth cookies cannot be HttpOnly with the browser Supabase client', () => {
    const options = read('lib/cookie-options.ts');
    expect(options).toContain('httpOnly: false');
    expect(options).toMatch(/refresh/i);
    expect(options).toMatch(/never\s+duplicated/i);
  });

  it('revokes every target session after a role change with a service-role RPC', () => {
    const route = read('app/api/admin/users/route.ts');
    expect(route).toContain("rpc('change_user_role'");
    expect(route).toContain('target_user_id: userId');
    expect(route).not.toContain('auth.admin.signOut(userId)');
    const change = readMigration('20261215175257_restrict_app_privileges.sql');
    expect(change).toContain('perform public.revoke_user_sessions(target_user_id)');
    expect(change).toContain('order by id for update');
    expect(change).toContain('grant update (full_name, avatar_url) on public.profiles to authenticated');
    expect(change).toContain('join auth.sessions s on s.user_id = p.id');

    const migration = fs.readFileSync(
      path.join(ROOT, 'supabase/migrations/20261212000003_revoke_user_sessions.sql'),
      'utf8',
    );
    expect(migration).toMatch(/SECURITY DEFINER/);
    expect(migration).toContain("auth.role() <> 'service_role'");
    expect(migration).toContain('DELETE FROM auth.sessions');
    expect(migration).toContain('DELETE FROM auth.refresh_tokens');
    expect(migration).toContain(
      'REVOKE ALL ON FUNCTION public.revoke_user_sessions(uuid) FROM PUBLIC, anon, authenticated',
    );
  });

  it('logs out globally and revokes other sessions after password changes', () => {
    expect(read('app/settings/page.tsx')).toContain("signOut({ scope: 'others' })");
    expect(read('app/auth/reset-password/page.tsx')).toContain("signOut({ scope: 'global' })");
    expect(read('lib/supabase.ts')).toMatch(/export async function signOut\(\)[\s\S]*signOut\(\)/);
  });

  it('keeps refresh token rotation and short JWT lifetimes configured', () => {
    const config = fs.readFileSync(path.join(ROOT, 'supabase/config.toml'), 'utf8');
    expect(config).toMatch(/enable_refresh_token_rotation = true/);
    expect(config).toMatch(/jwt_expiry = 3600/);
    expect(config).toMatch(/refresh_token_reuse_interval = 10/);
  });
});

describe('identity-provider integrations', () => {
  function sourceFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(full);
      return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name) ? [full] : [];
    });
  }

  it('has no third-party OAuth/OIDC/SAML sign-in code to validate', () => {
    const forbidden = /signInWithOAuth|signInWithIdToken|signInWithSso|SAML|OpenID|openid-connect/i;
    const offenders = sourceFiles(SRC)
      .filter((file) => forbidden.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC, file));
    expect(offenders).toEqual([]);
  });

  it('disables external providers and pins redirect URLs to the same origin', () => {
    const config = fs.readFileSync(path.join(ROOT, 'supabase/config.toml'), 'utf8');
    expect(config).toMatch(/\[auth\.external\][\s\S]*enabled = false/);
    expect(config).toContain('additional_redirect_urls = ["http://localhost:3000/auth/callback"]');
  });

  it('uses the PKCE code exchange in the only OAuth-style callback', () => {
    const callback = read('app/auth/callback/route.ts');
    expect(callback).toContain('exchangeCodeForSession');
    expect(callback).not.toMatch(/implicit|fragment|hash/);
  });
});
