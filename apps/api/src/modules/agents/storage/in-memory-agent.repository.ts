import { Injectable } from '@nestjs/common';
import { AgentEntity } from '../domain/agent.entity';
import type { AgentRepository } from '../domain/agent.repository';

/**
 * In-memory implementation with the same fencing semantics as the Postgres
 * adapter. Used by unit tests; never by the running API.
 */
@Injectable()
export class InMemoryAgentRepository implements AgentRepository {
  private readonly agents = new Map<string, AgentEntity>();

  public async create(agent: AgentEntity): Promise<AgentEntity> {
    this.agents.set(agent.id, agent);
    return agent;
  }

  public async findById(id: string): Promise<AgentEntity | null> {
    return this.agents.get(id) ?? null;
  }

  public async findByWorkspaceAndId(
    workspaceId: string,
    id: string,
  ): Promise<AgentEntity | null> {
    const agent = this.agents.get(id);
    return agent && agent.workspaceId === workspaceId ? agent : null;
  }

  public async findByTokenHash(tokenHash: string): Promise<AgentEntity | null> {
    for (const agent of this.agents.values()) {
      if (agent.tokenHash === tokenHash) return agent;
    }
    return null;
  }

  public async findByWorkspace(workspaceId: string): Promise<AgentEntity[]> {
    return Array.from(this.agents.values())
      .filter((agent) => agent.workspaceId === workspaceId)
      .sort((a, b) => a.registeredAt - b.registeredAt || a.id.localeCompare(b.id));
  }

  public async countByWorkspace(workspaceId: string): Promise<number> {
    let count = 0;
    for (const agent of this.agents.values()) {
      if (agent.workspaceId === workspaceId) count += 1;
    }
    return count;
  }

  public async markConnected(
    id: string,
    connectionId: string,
    at: number,
  ): Promise<AgentEntity | null> {
    const agent = this.agents.get(id);
    if (!agent || agent.status === 'REVOKED') return null;

    agent.status = 'CONNECTED';
    agent.lastConnectedAt = at;
    agent.lastHeartbeatAt = at;
    agent.activeConnectionId = connectionId;
    agent.activeConnectionGeneration += 1;
    return agent;
  }

  public async touchHeartbeat(
    id: string,
    connectionId: string,
    at: number,
  ): Promise<AgentEntity | null> {
    const agent = this.agents.get(id);
    if (!agent || agent.status === 'REVOKED') return null;
    if (agent.activeConnectionId !== connectionId) return null;

    agent.lastHeartbeatAt = at;
    agent.status = 'CONNECTED';
    return agent;
  }

  public async markDisconnected(
    id: string,
    connectionId: string,
  ): Promise<AgentEntity | null> {
    const agent = this.agents.get(id);
    if (!agent || agent.status === 'REVOKED') return null;
    if (agent.activeConnectionId !== connectionId) return null;

    agent.status = 'DISCONNECTED';
    agent.activeConnectionId = null;
    return agent;
  }

  public async reconcileConnectedStates(): Promise<number> {
    let count = 0;
    for (const agent of this.agents.values()) {
      if (agent.status === 'CONNECTED' || agent.activeConnectionId !== null) {
        agent.status = agent.status === 'CONNECTED' ? 'DISCONNECTED' : agent.status;
        agent.activeConnectionId = null;
        count += 1;
      }
    }
    return count;
  }

  public async rotateToken(
    workspaceId: string,
    id: string,
    tokenHash: string,
    keyPrefix: string,
  ): Promise<AgentEntity | null> {
    const agent = this.agents.get(id);
    if (!agent || agent.workspaceId !== workspaceId || agent.status === 'REVOKED') return null;

    agent.tokenHash = tokenHash;
    agent.keyPrefix = keyPrefix;
    agent.activeConnectionId = null;
    agent.status = 'DISCONNECTED';
    return agent;
  }

  public async revoke(
    workspaceId: string,
    id: string,
    at: number,
  ): Promise<AgentEntity | null> {
    const agent = this.agents.get(id);
    if (!agent || agent.workspaceId !== workspaceId || agent.status === 'REVOKED') return null;

    agent.status = 'REVOKED';
    agent.revokedAt = at;
    agent.activeConnectionId = null;
    return agent;
  }

  public async delete(workspaceId: string, id: string): Promise<boolean> {
    const agent = this.agents.get(id);
    if (!agent || agent.workspaceId !== workspaceId) return false;
    return this.agents.delete(id);
  }

  public async clear(): Promise<void> {
    this.agents.clear();
  }
}
