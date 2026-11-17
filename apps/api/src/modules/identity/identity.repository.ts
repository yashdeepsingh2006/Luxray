import type {
  MembershipRecord,
  UserRecord,
  WorkspaceRecord,
} from './domain';

export const IDENTITY_REPOSITORY = Symbol('IDENTITY_REPOSITORY');

export interface IdentityRepository {
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  createUser(user: UserRecord): Promise<UserRecord>;

  findWorkspaceById(id: string): Promise<WorkspaceRecord | null>;
  createWorkspace(workspace: WorkspaceRecord): Promise<WorkspaceRecord>;

  getMembership(workspaceId: string, userId: string): Promise<MembershipRecord | null>;
  listMembershipsForUser(userId: string): Promise<MembershipRecord[]>;
  addMembership(membership: MembershipRecord): Promise<MembershipRecord>;

  /** Test/bootstrap helper. */
  clear(): Promise<void>;
}
