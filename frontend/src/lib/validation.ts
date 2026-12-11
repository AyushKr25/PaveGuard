// Strict input schemas for API route handlers (Security check 14).
//
// Supabase's query builder already parameterises values; these schemas stop
// unexpected shapes, oversized strings and PostgREST operator syntax from
// reaching the builder or the database.
import { z } from 'zod';

export const uuidSchema = z.string().uuid();

export const roleSchema = z.enum(['USER', 'MANAGER', 'ADMIN']);
export const moderationStatusSchema = z.enum(['active', 'verified', 'flagged', 'archived']);

export const adminRoleUpdateSchema = z
  .object({
    userId: uuidSchema,
    role: roleSchema,
  })
  .strict();

export const moderationUpdateSchema = z
  .object({
    id: uuidSchema,
    status: moderationStatusSchema,
  })
  .strict();

const settingValueSchema = z.any().refine(
  (value) => {
    try {
      const serialized = JSON.stringify(value);
      return serialized !== undefined && serialized.length <= 10_000;
    } catch {
      return false;
    }
  },
  { message: 'value must be JSON-serialisable and at most 10KB' },
);

export const systemSettingSchema = z
  .object({
    key: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[a-z0-9][a-z0-9_.-]*$/i, 'key contains unsupported characters'),
    value: settingValueSchema,
    description: z.string().max(500).optional(),
    is_public: z.boolean().optional(),
  })
  .strict();

export const detectionListQuerySchema = z
  .object({
    status: moderationStatusSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export type Parsed<T> = { ok: true; data: T } | { ok: false; error: string };

export function parse<T>(schema: z.ZodType<T>, input: unknown): Parsed<T> {
  const result = schema.safeParse(input);
  if (result.success) return { ok: true, data: result.data };
  // Do not echo raw input back to the client.
  return { ok: false, error: result.error.issues[0]?.message || 'Invalid request' };
}
