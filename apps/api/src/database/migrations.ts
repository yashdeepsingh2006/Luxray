import type { AgentStatus } from '@luxray/shared';
import type {
  MembershipRecord,
  UserRecord,
  WorkspaceRecord,
  WorkspaceRole,
} from '../modules/identity/domain';

export interface Migration {
  readonly id: string;
  readonly sql: string;
}

/**
 * Ordered, forward-only migrations. SQL lives in TypeScript so it is always
 * present in the build output without a copy step.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    id: '001_identity_and_agents',
    sql: `
      CREATE TABLE users (
        id            text   PRIMARY KEY,
        email         text   NOT NULL,
        password_hash text   NOT NULL,
        created_at    bigint NOT NULL
      );
      CREATE UNIQUE INDEX users_email_lower_uidx ON users (lower(email));

      CREATE TABLE workspaces (
        id         text   PRIMARY KEY,
        name       text   NOT NULL,
        created_at bigint NOT NULL
      );

      CREATE TABLE workspace_members (
        workspace_id text   NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        user_id      text   NOT NULL REFERENCES users(id)      ON DELETE CASCADE,
        role         text   NOT NULL,
        created_at   bigint NOT NULL,
        PRIMARY KEY (workspace_id, user_id),
        CONSTRAINT workspace_members_role_chk
          CHECK (role IN ('owner', 'admin', 'member', 'viewer'))
      );
      CREATE INDEX workspace_members_user_idx ON workspace_members (user_id);

      CREATE TABLE agents (
        id                          text    PRIMARY KEY,
        workspace_id                text    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        user_id                     text    NOT NULL REFERENCES users(id),
        name                        text    NOT NULL,
        platform                    text    NOT NULL,
        arch                        text    NOT NULL,
        version                     text    NOT NULL,
        status                      text    NOT NULL,
        token_hash                  text    NOT NULL,
        key_prefix                  text    NOT NULL,
        registered_at               bigint  NOT NULL,
        last_connected_at           bigint,
        last_heartbeat_at           bigint,
        revoked_at                  bigint,
        active_connection_id        text,
        active_connection_generation integer NOT NULL DEFAULT 0,
        metadata                    jsonb,
        CONSTRAINT agents_status_chk
          CHECK (status IN ('REGISTERED', 'CONNECTED', 'DISCONNECTED', 'REVOKED'))
      );
      CREATE UNIQUE INDEX agents_token_hash_uidx ON agents (token_hash);
      CREATE INDEX agents_workspace_idx ON agents (workspace_id);
    `,
  },
];

export interface AgentRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly user_id: string;
  readonly name: string;
  readonly platform: string;
  readonly arch: string;
  readonly version: string;
  readonly status: AgentStatus;
  readonly token_hash: string;
  readonly key_prefix: string;
  readonly registered_at: string | number;
  readonly last_connected_at: string | number | null;
  readonly last_heartbeat_at: string | number | null;
  readonly revoked_at: string | number | null;
  readonly active_connection_id: string | null;
  readonly active_connection_generation: number;
  readonly metadata: Record<string, unknown> | null;
}

export interface UserRow {
  readonly id: string;
  readonly email: string;
  readonly password_hash: string;
  readonly created_at: string | number;
}

export interface WorkspaceRow {
  readonly id: string;
  readonly name: string;
  readonly created_at: string | number;
}

export interface MembershipRow {
  readonly workspace_id: string;
  readonly user_id: string;
  readonly role: WorkspaceRole;
  readonly created_at: string | number;
}

export function toUserRecord(row: UserRow): UserRecord {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    createdAt: Number(row.created_at),
  };
}

export function toWorkspaceRecord(row: WorkspaceRow): WorkspaceRecord {
  return {
    id: row.id,
    name: row.name,
    createdAt: Number(row.created_at),
  };
}

export function toMembershipRecord(row: MembershipRow): MembershipRecord {
  return {
    workspaceId: row.workspace_id,
    userId: row.user_id,
    role: row.role,
    createdAt: Number(row.created_at),
  };
}
