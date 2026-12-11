/**
 * Security check 13: secret handling and deployment configuration.
 * @jest-environment node
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(process.cwd(), '..');

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

describe('secret management', () => {
  it('never writes server-only secrets into a frontend env file', () => {
    for (const file of ['scripts/deploy.sh', 'scripts/deploy.ps1', 'scripts/deploy-one-command.sh']) {
      const script = read(file);
      const envBlocks = [
        script.match(/cat > \.env\.production <<EOF\r?\n([\s\S]*?)\r?\nEOF/)?.[1],
        script.match(/@"\r?\n([\s\S]*?)\r?\n"@/)?.[1],
      ].filter((block): block is string => Boolean(block));
      expect(envBlocks.length).toBeGreaterThan(0);
      for (const envBlock of envBlocks) {
        expect(envBlock).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY=/);
        expect(envBlock).not.toMatch(/AI_SERVICE_SECRET=/);
        expect(envBlock).not.toMatch(/INTERNAL_API_SECRET=/);
        expect(envBlock).toContain('NEXT_PUBLIC_AI_API_URL=/api/ai');
      }
    }
  });

  it('does not print generated secret values', () => {
    const secretNames = [
      'SUPABASE_SERVICE_ROLE_KEY',
      'AI_SERVICE_SECRET',
      'INTERNAL_API_SECRET',
      'SupabaseServiceRoleKey',
      'AiServiceSecret',
      'InternalApiSecret',
    ];
    for (const file of ['scripts/deploy.sh', 'scripts/deploy.ps1', 'scripts/deploy-one-command.sh']) {
      const script = read(file);
      expect(script).not.toMatch(/GENERATED SECRETS?/i);
      for (const line of script.split(/\r?\n/)) {
        if (!/^\s*(echo|Write-Host)/i.test(line)) continue;
        for (const name of secretNames) {
          // Printing a label is fine; interpolating the value is not.
          expect(line.toLowerCase()).not.toContain(`$${name.toLowerCase()}`);
        }
      }
    }
  });

  it('scans git history and requires full checkout in CI', () => {
    expect(read('scripts/security/secret_scan.py')).toContain('history_findings');
    expect(read('.github/workflows/security-secrets.yml')).toContain('fetch-depth: 0');
    expect(read('.github/workflows/security-secrets.yml')).toContain('contents: read');
  });

  it('ignores local env variants but keeps the example template', () => {
    const ignore = read('.gitignore');
    expect(ignore).toMatch(/^\.env\.\*$/m);
    expect(ignore).toMatch(/^!\.env\.example$/m);
  });

  it('does not track a real environment file', () => {
    const example = read('.env.example');
    expect(example).toMatch(/SUPABASE_SERVICE_ROLE_KEY=your-/);
    expect(example).toMatch(/AI_SERVICE_SECRET=your-/);
  });
});
