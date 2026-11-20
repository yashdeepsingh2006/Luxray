export type WorkspaceRole = 'owner' | 'admin' | 'member' | 'viewer';

export const WORKSPACE_ROLES: readonly WorkspaceRole[] = ['owner', 'admin', 'member', 'viewer'];

/**
 * Ranked so permission checks express intent (`>= member`) rather than
 * enumerating role pairs in every call site.
 */
const ROLE_RANK: Record<WorkspaceRole, number> = {
  viewer: 0,
  member: 1,
  admin: 2,
  owner: 3,
};

export function isWorkspaceRole(value: unknown): value is WorkspaceRole {
  return typeof value === 'string' && (WORKSPACE_ROLES as readonly string[]).includes(value);
}

export function roleAtLeast(role: WorkspaceRole, minimum: WorkspaceRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minimum];
}

export interface UserRecord {
  readonly id: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly createdAt: number;
  /** Epoch milliseconds when an operator disabled the account, or null. */
  readonly disabledAt: number | null;
}

export interface WorkspaceRecord {
  readonly id: string;
  readonly name: string;
  readonly createdAt: number;
}

export interface MembershipRecord {
  readonly workspaceId: string;
  readonly userId: string;
  readonly role: WorkspaceRole;
  readonly createdAt: number;
}

export interface AuthenticatedPrincipal {
  readonly id: string;
  readonly email: string;
  readonly workspaceId: string;
  readonly role: WorkspaceRole;
}

/**
 * Raised when the unique email index rejects an account creation.
 *
 * Registration checks for an existing account first, but two concurrent
 * requests can slip past that check; the database is the authority, and this
 * error lets the service answer 409 without leaking constraint names.
 */
export class EmailAlreadyRegisteredError extends Error {
  constructor(public readonly email: string) {
    super(`An account already exists for ${email}.`);
    this.name = 'EmailAlreadyRegisteredError';
  }
}
