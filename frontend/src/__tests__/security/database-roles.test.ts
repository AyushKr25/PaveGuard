/** @jest-environment node */
/**
 * Static regression guard — Security check 8.
 *
 * The live probe (scripts/security/verify_role_escalation.py) proves behavior
 * against the hosted database. This test makes sure the database-level guard
 * is never accidentally removed from the migration history.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const migration = readFileSync(
  join(process.cwd(), '..', 'supabase', 'migrations', '20261211000001_prevent_profile_role_escalation.sql'),
  'utf8'
);

describe('profile role escalation guard migration', () => {
  it('tightens the own-profile RLS policy with a WITH CHECK', () => {
    expect(migration).toMatch(/CREATE POLICY "Users can update own profile"/);
    expect(migration).toMatch(/WITH CHECK \(auth\.uid\(\) = id\)/);
  });

  it('rejects role changes from anything except service_role', () => {
    expect(migration).toMatch(/NEW\.role IS DISTINCT FROM OLD\.role/);
    expect(migration).toMatch(/auth\.role\(\), 'service_role'\) <> 'service_role'/);
    expect(migration).toMatch(/RAISE EXCEPTION 'Role changes require administrator privileges'/);
  });

  it('installs the trigger on public.profiles', () => {
    expect(migration).toMatch(/BEFORE UPDATE ON public\.profiles/);
    expect(migration).toMatch(/EXECUTE FUNCTION public\.prevent_profile_role_escalation\(\)/);
  });

  it('prevents owner reassignment and self-verification', () => {
    expect(migration).toMatch(/Users can update own detections[\s\S]*WITH CHECK \(auth\.uid\(\) = user_id\)/);
    expect(migration).toMatch(/Users can update own sessions[\s\S]*WITH CHECK \(auth\.uid\(\) = user_id\)/);
    expect(migration).toMatch(/NEW\.status = 'verified'/);
    expect(migration).toMatch(/guard_detection_status/);
  });
});
