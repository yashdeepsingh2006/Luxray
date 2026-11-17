import type { AgentEntity } from './agent.entity';

export const AGENT_REPOSITORY = Symbol('AGENT_REPOSITORY');

export interface AgentRepository {
  create(agent: AgentEntity): Promise<AgentEntity>;
  findById(id: string): Promise<AgentEntity | null>;
  findByWorkspaceAndId(workspaceId: string, id: string): Promise<AgentEntity | null>;
  findByTokenHash(tokenHash: string): Promise<AgentEntity | null>;
  findByWorkspace(workspaceId: string): Promise<AgentEntity[]>;
  update(agent: AgentEntity): Promise<AgentEntity>;
  delete(workspaceId: string, id: string): Promise<boolean>;
  clear(): Promise<void>;
}
