import { Injectable } from '@nestjs/common';
import { AgentEntity } from '../domain/agent.entity';
import type { AgentRepository } from '../domain/agent.repository';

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

  public async findByWorkspaceAndId(workspaceId: string, id: string): Promise<AgentEntity | null> {
    const agent = this.agents.get(id);
    if (!agent || agent.workspaceId !== workspaceId) {
      return null;
    }
    return agent;
  }

  public async findByTokenHash(tokenHash: string): Promise<AgentEntity | null> {
    for (const agent of this.agents.values()) {
      if (agent.tokenHash === tokenHash) {
        return agent;
      }
    }
    return null;
  }

  public async findByWorkspace(workspaceId: string): Promise<AgentEntity[]> {
    const list: AgentEntity[] = [];
    for (const agent of this.agents.values()) {
      if (agent.workspaceId === workspaceId) {
        list.push(agent);
      }
    }
    return list;
  }

  public async update(agent: AgentEntity): Promise<AgentEntity> {
    this.agents.set(agent.id, agent);
    return agent;
  }

  public async delete(workspaceId: string, id: string): Promise<boolean> {
    const agent = this.agents.get(id);
    if (!agent || agent.workspaceId !== workspaceId) {
      return false;
    }
    return this.agents.delete(id);
  }

  public async clear(): Promise<void> {
    this.agents.clear();
  }
}
