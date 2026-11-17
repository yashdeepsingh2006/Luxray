import type {
  MembershipRecord,
  UserRecord,
  WorkspaceRecord,
} from './domain';
import { EmailAlreadyRegisteredError } from './domain';
import type { IdentityRepository } from './identity.repository';

/**
 * Deterministic in-memory implementation used by unit tests and by local
 * bootstrapping that must not touch the database.
 */
export class InMemoryIdentityRepository implements IdentityRepository {
  private readonly users = new Map<string, UserRecord>();
  private readonly workspaces = new Map<string, WorkspaceRecord>();
  private readonly memberships = new Map<string, MembershipRecord>();

  public async findUserByEmail(email: string): Promise<UserRecord | null> {
    const target = email.toLowerCase();
    for (const user of this.users.values()) {
      if (user.email.toLowerCase() === target) return user;
    }
    return null;
  }

  public async findUserById(id: string): Promise<UserRecord | null> {
    return this.users.get(id) ?? null;
  }

  public async createUser(user: UserRecord): Promise<UserRecord> {
    this.users.set(user.id, user);
    return user;
  }

  public async createAccount(input: {
    user: UserRecord;
    workspace: WorkspaceRecord;
    membership: MembershipRecord;
  }): Promise<void> {
    if (await this.findUserByEmail(input.user.email)) {
      throw new EmailAlreadyRegisteredError(input.user.email);
    }
    this.users.set(input.user.id, input.user);
    this.workspaces.set(input.workspace.id, input.workspace);
    this.memberships.set(
      `${input.membership.workspaceId}:${input.membership.userId}`,
      input.membership,
    );
  }

  public async findWorkspaceById(id: string): Promise<WorkspaceRecord | null> {
    return this.workspaces.get(id) ?? null;
  }

  public async createWorkspace(workspace: WorkspaceRecord): Promise<WorkspaceRecord> {
    this.workspaces.set(workspace.id, workspace);
    return workspace;
  }

  public async getMembership(
    workspaceId: string,
    userId: string,
  ): Promise<MembershipRecord | null> {
    return this.memberships.get(`${workspaceId}:${userId}`) ?? null;
  }

  public async listMembershipsForUser(userId: string): Promise<MembershipRecord[]> {
    const result: MembershipRecord[] = [];
    for (const membership of this.memberships.values()) {
      if (membership.userId === userId) result.push(membership);
    }
    return result.sort((a, b) => a.createdAt - b.createdAt);
  }

  public async addMembership(membership: MembershipRecord): Promise<MembershipRecord> {
    this.memberships.set(`${membership.workspaceId}:${membership.userId}`, membership);
    return membership;
  }

  public async clear(): Promise<void> {
    this.users.clear();
    this.workspaces.clear();
    this.memberships.clear();
  }
}
