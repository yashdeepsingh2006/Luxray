import { Injectable } from '@nestjs/common';
import { AgentEntity } from '../domain/agent.entity';
import type { AgentRepository } from '../domain/agent.repository';
import { DatabaseService } from '../../../database/database.service';
import type { AgentRow } from '../../../database/migrations';

function toAgentEntity(row: AgentRow): AgentEntity {
  return new AgentEntity({
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    name: row.name,
    platform: row.platform,
    arch: row.arch,
    version: row.version,
    status: row.status,
    tokenHash: row.token_hash,
    keyPrefix: row.key_prefix,
    registeredAt: Number(row.registered_at),
    lastConnectedAt:
      row.last_connected_at === null ? undefined : Number(row.last_connected_at),
    lastHeartbeatAt:
      row.last_heartbeat_at === null ? undefined : Number(row.last_heartbeat_at),
    revokedAt: row.revoked_at === null ? undefined : Number(row.revoked_at),
    activeConnectionId: row.active_connection_id,
    activeConnectionGeneration: Number(row.active_connection_generation),
    metadata: row.metadata ?? undefined,
  });
}

const COLUMNS = `
  id, workspace_id, user_id, name, platform, arch, version, status,
  token_hash, key_prefix, registered_at, last_connected_at, last_heartbeat_at,
  revoked_at, active_connection_id, active_connection_generation, metadata
`;

@Injectable()
export class PostgresAgentRepository implements AgentRepository {
  constructor(private readonly db: DatabaseService) {}

  public async create(agent: AgentEntity): Promise<AgentEntity> {
    const result = await this.db.query<AgentRow>(
      `INSERT INTO agents (${COLUMNS})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
       RETURNING ${COLUMNS}`,
      [
        agent.id,
        agent.workspaceId,
        agent.userId,
        agent.name,
        agent.platform,
        agent.arch,
        agent.version,
        agent.status,
        agent.tokenHash,
        agent.keyPrefix,
        agent.registeredAt,
        agent.lastConnectedAt ?? null,
        agent.lastHeartbeatAt ?? null,
        agent.revokedAt ?? null,
        agent.activeConnectionId ?? null,
        agent.activeConnectionGeneration,
        agent.metadata ?? null,
      ],
    );

    const row = result.rows[0];
    if (!row) throw new Error('Failed to persist agent record.');
    return toAgentEntity(row);
  }

  public async findById(id: string): Promise<AgentEntity | null> {
    const result = await this.db.query<AgentRow>(
      `SELECT ${COLUMNS} FROM agents WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    return row ? toAgentEntity(row) : null;
  }

  public async findByWorkspaceAndId(
    workspaceId: string,
    id: string,
  ): Promise<AgentEntity | null> {
    const result = await this.db.query<AgentRow>(
      `SELECT ${COLUMNS} FROM agents WHERE workspace_id = $1 AND id = $2`,
      [workspaceId, id],
    );
    const row = result.rows[0];
    return row ? toAgentEntity(row) : null;
  }

  public async findByTokenHash(tokenHash: string): Promise<AgentEntity | null> {
    const result = await this.db.query<AgentRow>(
      `SELECT ${COLUMNS} FROM agents WHERE token_hash = $1`,
      [tokenHash],
    );
    const row = result.rows[0];
    return row ? toAgentEntity(row) : null;
  }

  public async findByWorkspace(workspaceId: string): Promise<AgentEntity[]> {
    const result = await this.db.query<AgentRow>(
      `SELECT ${COLUMNS} FROM agents WHERE workspace_id = $1 ORDER BY registered_at ASC, id ASC`,
      [workspaceId],
    );
    return result.rows.map(toAgentEntity);
  }

  public async countByWorkspace(workspaceId: string): Promise<number> {
    const result = await this.db.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM agents WHERE workspace_id = $1',
      [workspaceId],
    );
    return Number(result.rows[0]?.count ?? '0');
  }

  public async markConnected(
    id: string,
    connectionId: string,
    at: number,
  ): Promise<AgentEntity | null> {
    const result = await this.db.query<AgentRow>(
      `UPDATE agents
          SET status = 'CONNECTED',
              last_connected_at = $2,
              last_heartbeat_at = $2,
              active_connection_id = $3,
              active_connection_generation = active_connection_generation + 1
        WHERE id = $1 AND status <> 'REVOKED'
        RETURNING ${COLUMNS}`,
      [id, at, connectionId],
    );
    const row = result.rows[0];
    return row ? toAgentEntity(row) : null;
  }

  public async touchHeartbeat(
    id: string,
    connectionId: string,
    at: number,
  ): Promise<AgentEntity | null> {
    const result = await this.db.query<AgentRow>(
      `UPDATE agents
          SET last_heartbeat_at = $3, status = 'CONNECTED'
        WHERE id = $1 AND active_connection_id = $2 AND status <> 'REVOKED'
        RETURNING ${COLUMNS}`,
      [id, connectionId, at],
    );
    const row = result.rows[0];
    return row ? toAgentEntity(row) : null;
  }

  public async markDisconnected(
    id: string,
    connectionId: string,
  ): Promise<AgentEntity | null> {
    const result = await this.db.query<AgentRow>(
      `UPDATE agents
          SET status = 'DISCONNECTED', active_connection_id = NULL
        WHERE id = $1 AND active_connection_id = $2 AND status <> 'REVOKED'
        RETURNING ${COLUMNS}`,
      [id, connectionId],
    );
    const row = result.rows[0];
    return row ? toAgentEntity(row) : null;
  }

  public async reconcileConnectedStates(): Promise<number> {
    const result = await this.db.query<{ id: string }>(
      `UPDATE agents
          SET status = 'DISCONNECTED', active_connection_id = NULL
        WHERE status <> 'REVOKED'
          AND (status = 'CONNECTED' OR active_connection_id IS NOT NULL)
        RETURNING id`,
    );
    return result.rowCount ?? 0;
  }

  public async rotateToken(
    workspaceId: string,
    id: string,
    tokenHash: string,
    keyPrefix: string,
  ): Promise<AgentEntity | null> {
    const result = await this.db.query<AgentRow>(
      `UPDATE agents
          SET token_hash = $3,
              key_prefix = $4,
              active_connection_id = NULL,
              status = 'DISCONNECTED'
        WHERE workspace_id = $1 AND id = $2 AND status <> 'REVOKED'
        RETURNING ${COLUMNS}`,
      [workspaceId, id, tokenHash, keyPrefix],
    );
    const row = result.rows[0];
    return row ? toAgentEntity(row) : null;
  }

  public async revoke(
    workspaceId: string,
    id: string,
    at: number,
  ): Promise<AgentEntity | null> {
    const result = await this.db.query<AgentRow>(
      `UPDATE agents
          SET status = 'REVOKED', revoked_at = $3, active_connection_id = NULL
        WHERE workspace_id = $1 AND id = $2 AND status <> 'REVOKED'
        RETURNING ${COLUMNS}`,
      [workspaceId, id, at],
    );
    const row = result.rows[0];
    return row ? toAgentEntity(row) : null;
  }

  public async delete(workspaceId: string, id: string): Promise<boolean> {
    const result = await this.db.query(
      'DELETE FROM agents WHERE workspace_id = $1 AND id = $2',
      [workspaceId, id],
    );
    return (result.rowCount ?? 0) > 0;
  }

  public async clear(): Promise<void> {
    await this.db.query('DELETE FROM agents');
  }
}
