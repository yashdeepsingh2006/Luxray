import type { AgentEntity } from './agent.entity';

export const AGENT_REPOSITORY = Symbol('AGENT_REPOSITORY');

/**
 * Persistence port for agent identity records.
 *
 * Connection-lifecycle operations are expressed as atomic, fenced mutations
 * rather than read-modify-write cycles so that concurrent sockets (or
 * concurrent API replicas) cannot clobber one another.
 */
export interface AgentRepository {
  create(agent: AgentEntity): Promise<AgentEntity>;

  findById(id: string): Promise<AgentEntity | null>;
  findByWorkspaceAndId(workspaceId: string, id: string): Promise<AgentEntity | null>;
  findByTokenHash(tokenHash: string): Promise<AgentEntity | null>;
  findByWorkspace(workspaceId: string): Promise<AgentEntity[]>;
  countByWorkspace(workspaceId: string): Promise<number>;

  /**
   * Marks the agent CONNECTED under `connectionId`, incrementing the connection
   * generation. Returns null when the agent is missing or revoked.
   */
  markConnected(id: string, connectionId: string, at: number): Promise<AgentEntity | null>;

  /**
   * Records a heartbeat only when `connectionId` is still the active connection.
   * Returns null for stale connections, unknown agents, or revoked agents.
   */
  touchHeartbeat(id: string, connectionId: string, at: number): Promise<AgentEntity | null>;

  /**
   * Marks the agent DISCONNECTED only when `connectionId` is still active.
   * Returns null when the event is stale.
   */
  markDisconnected(id: string, connectionId: string): Promise<AgentEntity | null>;

  /**
   * Clears every CONNECTED status and active connection id. Called once at
   * startup: no socket can survive a process restart.
   */
  reconcileConnectedStates(): Promise<number>;

  /**
   * Replaces the credential hash and drops any live connection binding.
   * Returns null when the agent is missing or revoked.
   */
  rotateToken(
    workspaceId: string,
    id: string,
    tokenHash: string,
    keyPrefix: string,
  ): Promise<AgentEntity | null>;

  /**
   * Permanently revokes the agent. Returns null when already revoked or missing.
   */
  revoke(workspaceId: string, id: string, at: number): Promise<AgentEntity | null>;

  delete(workspaceId: string, id: string): Promise<boolean>;
  clear(): Promise<void>;
}
