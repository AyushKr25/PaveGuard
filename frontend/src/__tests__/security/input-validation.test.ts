/** @jest-environment node */
/**
 * Security check 14 — strict request schemas and parameterised queries.
 */
import {
  adminRoleUpdateSchema,
  detectionListQuerySchema,
  moderationUpdateSchema,
  parse,
  systemSettingSchema,
} from '@/lib/validation';

const UUID = '123e4567-e89b-42d3-a456-426614174000';

describe('request input schemas', () => {
  it('accepts a well-formed role update and rejects unknown fields', () => {
    expect(adminRoleUpdateSchema.safeParse({ userId: UUID, role: 'ADMIN' }).success).toBe(true);
    expect(
      adminRoleUpdateSchema.safeParse({ userId: UUID, role: 'ADMIN', is_admin: true }).success,
    ).toBe(false);
    expect(adminRoleUpdateSchema.safeParse({ userId: 'not-a-uuid', role: 'ADMIN' }).success).toBe(
      false,
    );
    expect(adminRoleUpdateSchema.safeParse({ userId: UUID, role: 'SUPERADMIN' }).success).toBe(
      false,
    );
  });

  it('rejects invalid moderation ids and statuses', () => {
    expect(moderationUpdateSchema.safeParse({ id: UUID, status: 'archived' }).success).toBe(true);
    expect(moderationUpdateSchema.safeParse({ id: '1', status: 'archived' }).success).toBe(false);
    expect(moderationUpdateSchema.safeParse({ id: UUID, status: 'deleted' }).success).toBe(false);
  });

  it('bounds list queries instead of trusting the caller', () => {
    expect(detectionListQuerySchema.parse({ limit: '25' }).limit).toBe(25);
    expect(detectionListQuerySchema.safeParse({ limit: '100000' }).success).toBe(false);
    expect(detectionListQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
    expect(detectionListQuerySchema.safeParse({ limit: '10; drop table' }).success).toBe(false);
  });

  it('validates setting keys and serialised value size', () => {
    expect(systemSettingSchema.safeParse({ key: 'features.live', value: true }).success).toBe(true);
    expect(systemSettingSchema.safeParse({ key: 'bad key', value: true }).success).toBe(false);
    expect(
      systemSettingSchema.safeParse({ key: 'x', value: 'a'.repeat(20_000) }).success,
    ).toBe(false);
  });

  it('returns a generic error and never echoes raw input', () => {
    const result = parse(adminRoleUpdateSchema, {
      userId: '<script>alert(1)</script>',
      role: 'ADMIN',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).not.toContain('script');
    }
  });
});
