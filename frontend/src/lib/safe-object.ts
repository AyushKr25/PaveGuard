// Prototype-pollution defences for JSON-shaped user data (Security check 24).
//
// JSON.parse never creates real prototype properties, but malicious keys like
// "__proto__" become own properties that later spread/merge code can turn into
// real assignments. Reject them before such values reach the database, stores
// or merge helpers.

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 8;
const MAX_JSON_TEXT_LENGTH = 10_000;

export type SafeJson =
  | string
  | number
  | boolean
  | null
  | SafeJson[]
  | { [key: string]: SafeJson };

export function hasDangerousKeys(value: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH) return true;
  if (Array.isArray(value)) {
    return value.some((item) => hasDangerousKeys(item, depth + 1));
  }
  if (value === null || typeof value !== 'object') return false;
  return Object.keys(value).some((key) => {
    if (DANGEROUS_KEYS.has(key)) return true;
    return hasDangerousKeys((value as Record<string, unknown>)[key], depth + 1);
  });
}

/**
 * Recursively strip dangerous keys and bound size/depth. Unlike validation
 * (which rejects), this keeps known-good data usable when dropping one bad
 * nested field is safe.
 */
export function sanitizeJson(value: unknown, depth = 0): SafeJson | undefined {
  if (depth > MAX_DEPTH) return undefined;
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
    return value as SafeJson;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 1000).map((item) => sanitizeJson(item, depth + 1) ?? null);
  }
  if (typeof value !== 'object') return undefined;
  const output: { [key: string]: SafeJson } = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    const sanitized = sanitizeJson(item, depth + 1);
    if (sanitized !== undefined) output[key] = sanitized;
  }
  return output;
}

export function safeJsonStringify(value: unknown): string | null {
  if (hasDangerousKeys(value)) return null;
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined || serialized.length > MAX_JSON_TEXT_LENGTH) return null;
    return serialized;
  } catch {
    return null;
  }
}
