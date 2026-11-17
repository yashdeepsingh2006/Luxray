import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import {
  toMembershipRecord,
  toUserRecord,
  toWorkspaceRecord,
  type MembershipRow,
  type UserRow,
  type WorkspaceRow,
} from '../../database/migrations';
import type {
  MembershipRecord,
  UserRecord,
  WorkspaceRecord,
} from './domain';
import type { IdentityRepository } from './identity.repository';

@Injectable()
export class PostgresIdentityRepository implements IdentityRepository {
  constructor(private readonly db: DatabaseService) {}

  public async findUserByEmail(email: string): Promise<UserRecord | null> {
    const result = await this.db.query<UserRow>(
      'SELECT id, email, password_hash, created_at FROM users WHERE lower(email) = lower($1)',
      [email],
    );
    const row = result.rows[0];
    return row ? toUserRecord(row) : null;
  }

  public async findUserById(id: string): Promise<UserRecord | null> {
    const result = await this.db.query<UserRow>(
      'SELECT id, email, password_hash, created_at FROM users WHERE id = $1',
      [id],
    );
    const row = result.rows[0];
    return row ? toUserRecord(row) : null;
  }

  public async createUser(user: UserRecord): Promise<UserRecord> {
    const result = await this.db.query<UserRow>(
      `INSERT INTO users (id, email, password_hash, created_at)
       VALUES ($1, $2, $3, $4)
       RETURNING id, email, password_hash, created_at`,
      [user.id, user.email, user.passwordHash, user.createdAt],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Failed to persist user.');
    return toUserRecord(row);
  }

  public async findWorkspaceById(id: string): Promise<WorkspaceRecord | null> {
    const result = await this.db.query<WorkspaceRow>(
      'SELECT id, name, created_at FROM workspaces WHERE id = $1',
      [id],
    );
    const row = result.rows[0];
    return row ? toWorkspaceRecord(row) : null;
  }

  public async createWorkspace(workspace: WorkspaceRecord): Promise<WorkspaceRecord> {
    const result = await this.db.query<WorkspaceRow>(
      `INSERT INTO workspaces (id, name, created_at)
       VALUES ($1, $2, $3)
       RETURNING id, name, created_at`,
      [workspace.id, workspace.name, workspace.createdAt],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Failed to persist workspace.');
    return toWorkspaceRecord(row);
  }

  public async getMembership(
    workspaceId: string,
    userId: string,
  ): Promise<MembershipRecord | null> {
    const result = await this.db.query<MembershipRow>(
      `SELECT workspace_id, user_id, role, created_at
         FROM workspace_members
        WHERE workspace_id = $1 AND user_id = $2`,
      [workspaceId, userId],
    );
    const row = result.rows[0];
    return row ? toMembershipRecord(row) : null;
  }

  public async listMembershipsForUser(userId: string): Promise<MembershipRecord[]> {
    const result = await this.db.query<MembershipRow>(
      `SELECT workspace_id, user_id, role, created_at
         FROM workspace_members
        WHERE user_id = $1
        ORDER BY created_at ASC`,
      [userId],
    );
    return result.rows.map(toMembershipRecord);
  }

  public async addMembership(membership: MembershipRecord): Promise<MembershipRecord> {
    const result = await this.db.query<MembershipRow>(
      `INSERT INTO workspace_members (workspace_id, user_id, role, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role
       RETURNING workspace_id, user_id, role, created_at`,
      [membership.workspaceId, membership.userId, membership.role, membership.createdAt],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Failed to persist workspace membership.');
    return toMembershipRecord(row);
  }

  public async clear(): Promise<void> {
    await this.db.query('DELETE FROM agents');
    await this.db.query('DELETE FROM workspace_members');
    await this.db.query('DELETE FROM workspaces');
    await this.db.query('DELETE FROM users');
  }
}
