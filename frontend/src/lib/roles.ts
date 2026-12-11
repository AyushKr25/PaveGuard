// Central role hierarchy for the management console.
// USER (1) < MANAGER (2) < ADMIN (3).
// UI gating is a convenience only — the real boundary is enforced by
// Postgres RLS (is_admin / is_manager_or_admin) and the API routes.

export const ROLES = ['USER', 'MANAGER', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];

const LEVEL: Record<Role, number> = { USER: 1, MANAGER: 2, ADMIN: 3 };

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

/** True if `role` has at least the privileges of `minimum`. */
export function roleAtLeast(role: string | null | undefined, minimum: Role): boolean {
  const r: Role = isRole(role) ? role : 'USER';
  return LEVEL[r] >= LEVEL[minimum];
}

export const ROLE_LABEL: Record<Role, string> = {
  USER: 'User',
  MANAGER: 'Manager',
  ADMIN: 'Admin',
};

export const ROLE_DESCRIPTION: Record<Role, string> = {
  USER: 'Standard account — own detections, sessions, map and reports.',
  MANAGER: 'Oversight — all users’ detections, verification workflow, sessions and platform stats.',
  ADMIN: 'Full control — users & roles, models, jobs, system settings, plus everything Manager can do.',
};
