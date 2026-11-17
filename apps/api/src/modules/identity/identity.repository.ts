import type {
  MembershipRecord,
  UserRecord,
  WorkspaceRecord,
} from './domain';

export const IDENTITY_REPOSITORY = Symbol('IDENTITY_REPOSITORY');

export interface CreateAccountInput {
  readonly user: UserRecord;
  readonly workspace: WorkspaceRecord;
  readonly membership: MembershipRecord;
}

export interface IdentityRepository {
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  createUser(user: UserRecord): Promise<UserRecord>;

  /**
   * Creates a user, their first workspace, and the owner membership atomically.
   * Throws {@link EmailAlreadyRegisteredError} if the email is taken.
   */
  createAccount(input: CreateAccountInput): Promise<void>;

  findWorkspaceById(id: string): Promise<WorkspaceRecord | null>;
  createWorkspace(workspace: WorkspaceRecord): Promise<WorkspaceRecord>;

  getMembership(workspaceId: string, userId: string): Promise<MembershipRecord | null>;
  listMembershipsForUser(userId: string): Promise<MembershipRecord[]>;
  addMembership(membership: MembershipRecord): Promise<MembershipRecord>;

  /** Test/bootstrap helper. */
  clear(): Promise<void>;
}
