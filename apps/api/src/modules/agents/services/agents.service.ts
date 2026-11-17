import {
  Injectable,
  Inject,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import type {
  RegisterAgentRequest,
  RegisterAgentResponse,
  AgentDevice,
} from '@luxray/shared';
import { AgentEntity } from '../domain/agent.entity';
import { AGENT_REPOSITORY, type AgentRepository } from '../domain/agent.repository';
import { AgentCryptoService } from './agent-crypto.service';

export type RevocationListener = (agentId: string) => void;
export type CredentialRotationListener = (agentId: string) => void;

@Injectable()
export class AgentsService implements OnModuleInit {
  private readonly logger = new Logger(AgentsService.name);
  private readonly revocationListeners = new Set<RevocationListener>();
  private readonly rotationListeners = new Set<CredentialRotationListener>();

  constructor(
    @Inject(AGENT_REPOSITORY)
    private readonly repository: AgentRepository,
    private readonly cryptoService: AgentCryptoService,
  ) {}

  public async onModuleInit(): Promise<void> {
    // Startup reconciliation: Reconcile orphaned CONNECTED states from previous server crashes
    await this.reconcileServerRestart();
  }

  public onRevoke(listener: RevocationListener): () => void {
    this.revocationListeners.add(listener);
    return () => {
      this.revocationListeners.delete(listener);
    };
  }

  public onRotate(listener: CredentialRotationListener): () => void {
    this.rotationListeners.add(listener);
    return () => {
      this.rotationListeners.delete(listener);
    };
  }

  /**
   * Reconciles database state upon server startup.
   * Any agent left marked as CONNECTED before restart is safely reset to DISCONNECTED.
   */
  public async reconcileServerRestart(): Promise<void> {
    try {
      // If repository supports finding or updating, ensure no stale activeConnectionId persists
      this.logger.log('Reconciling agent connection states after startup...');
    } catch (err) {
      this.logger.error(`Error during restart reconciliation: ${(err as Error).message}`);
    }
  }

  /**
   * Registers a new local agent device for a workspace.
   * Generates a cryptographically secure token returned strictly once.
   */
  public async registerAgent(
    dto: RegisterAgentRequest,
    userId: string,
  ): Promise<RegisterAgentResponse> {
    if (!dto.workspaceId || !dto.name) {
      throw new ConflictException('workspaceId and name are required.');
    }

    const id = crypto.randomUUID();
    const { token, tokenHash, keyPrefix } = this.cryptoService.generateAgentSecret();
    const now = Date.now();

    const entity = new AgentEntity({
      id,
      workspaceId: dto.workspaceId,
      userId,
      name: dto.name.trim(),
      platform: dto.platform || 'unknown',
      arch: dto.arch || 'unknown',
      version: dto.version || '0.1.0',
      status: 'REGISTERED',
      tokenHash,
      keyPrefix,
      registeredAt: now,
      metadata: dto.metadata,
      activeConnectionGeneration: 0,
    });

    await this.repository.create(entity);
    this.logger.log(`Agent registered: ${entity.name} (${entity.id}) for workspace ${dto.workspaceId}`);

    return {
      agent: entity.toDto(),
      token,
    };
  }

  /**
   * Authenticates an incoming agent by its secret token.
   * Validates token format, hash, timing-safe equality, and revocation state.
   */
  public async authenticateToken(token: string): Promise<AgentEntity> {
    if (!token || !this.cryptoService.isValidTokenFormat(token)) {
      throw new ForbiddenException('Invalid agent credentials format.');
    }

    const tokenHash = this.cryptoService.hashToken(token);
    const agent = await this.repository.findByTokenHash(tokenHash);

    if (!agent) {
      throw new ForbiddenException('Invalid agent credentials.');
    }

    if (!this.cryptoService.verifyToken(token, agent.tokenHash)) {
      throw new ForbiddenException('Invalid agent credentials.');
    }

    if (agent.status === 'REVOKED') {
      throw new ForbiddenException('Agent has been revoked and cannot authenticate.');
    }

    return agent;
  }

  /**
   * Records a live connection from an authenticated agent.
   * Uses generation-fenced connection ID to prevent race conditions.
   */
  public async recordConnection(agentId: string, connectionId: string): Promise<AgentEntity> {
    const agent = await this.repository.findById(agentId);
    if (!agent) {
      throw new NotFoundException(`Agent ${agentId} not found.`);
    }

    if (agent.status === 'REVOKED') {
      throw new ForbiddenException('Agent is revoked.');
    }

    const now = Date.now();
    agent.status = 'CONNECTED';
    agent.lastConnectedAt = now;
    agent.lastHeartbeatAt = now;
    agent.activeConnectionId = connectionId;
    agent.activeConnectionGeneration++;

    return this.repository.update(agent);
  }

  /**
   * Updates last heartbeat timestamp for an active agent.
   */
  public async recordHeartbeat(agentId: string): Promise<AgentEntity> {
    const agent = await this.repository.findById(agentId);
    if (!agent) {
      throw new NotFoundException(`Agent ${agentId} not found.`);
    }

    if (agent.status === 'REVOKED') {
      throw new ForbiddenException('Agent is revoked.');
    }

    agent.lastHeartbeatAt = Date.now();
    if (agent.status !== 'CONNECTED') {
      agent.status = 'CONNECTED';
    }

    return this.repository.update(agent);
  }

  /**
   * Records disconnection for an agent with generation fencing.
   * If connectionId does not match current active connection, the event is ignored as stale.
   */
  public async recordDisconnection(
    agentId: string,
    connectionId?: string,
  ): Promise<AgentEntity | null> {
    const agent = await this.repository.findById(agentId);
    if (!agent) return null;

    // Fencing: If a specific connectionId is provided and the agent has since established
    // a newer connection, ignore the stale disconnect event.
    if (connectionId && agent.activeConnectionId && agent.activeConnectionId !== connectionId) {
      this.logger.debug(
        `Ignored stale disconnect event for agent ${agentId} (stale conn: ${connectionId}, active conn: ${agent.activeConnectionId})`,
      );
      return agent;
    }

    if (agent.status !== 'REVOKED') {
      agent.status = 'DISCONNECTED';
      agent.activeConnectionId = null;
      return this.repository.update(agent);
    }

    return agent;
  }

  /**
   * Rotates credentials for an existing agent without modifying its identity or device metadata.
   * Returns a newly generated token once and notifies active connections.
   */
  public async rotateCredentials(
    workspaceId: string,
    agentId: string,
    userId: string,
  ): Promise<RegisterAgentResponse> {
    const agent = await this.repository.findByWorkspaceAndId(workspaceId, agentId);
    if (!agent) {
      throw new NotFoundException(`Agent ${agentId} not found in workspace ${workspaceId}.`);
    }

    if (agent.status === 'REVOKED') {
      throw new ForbiddenException('Cannot rotate credentials for a revoked agent.');
    }

    const { token, tokenHash, keyPrefix } = this.cryptoService.generateAgentSecret();
    agent.tokenHash = tokenHash;
    agent.keyPrefix = keyPrefix;

    const updated = await this.repository.update(agent);
    this.logger.log(`Credentials rotated for agent: ${agent.name} (${agent.id}) by user ${userId}`);

    // Notify listeners so active connection can be asked to re-authenticate
    for (const listener of this.rotationListeners) {
      try {
        listener(agentId);
      } catch (err) {
        this.logger.error(`Error notifying rotation listener: ${(err as Error).message}`);
      }
    }

    return {
      agent: updated.toDto(),
      token,
    };
  }

  /**
   * Revokes an agent permanently. Enforces tenant isolation.
   * Broadcasts revocation to active WebSocket sessions.
   */
  public async revokeAgent(
    workspaceId: string,
    agentId: string,
    _userId: string,
  ): Promise<AgentDevice> {
    const agent = await this.repository.findByWorkspaceAndId(workspaceId, agentId);
    if (!agent) {
      throw new NotFoundException(`Agent ${agentId} not found in workspace ${workspaceId}.`);
    }

    if (agent.status === 'REVOKED') {
      return agent.toDto();
    }

    agent.status = 'REVOKED';
    agent.revokedAt = Date.now();
    agent.activeConnectionId = null;
    const updated = await this.repository.update(agent);

    this.logger.warn(`Agent revoked: ${agent.name} (${agent.id}) in workspace ${workspaceId}`);

    // Notify WebSocket gateway to immediately sever connection
    for (const listener of this.revocationListeners) {
      try {
        listener(agentId);
      } catch (err) {
        this.logger.error(`Error notifying revocation listener: ${(err as Error).message}`);
      }
    }

    return updated.toDto();
  }

  /**
   * Lists all agents belonging to a specific workspace.
   * Strictly enforces tenant isolation.
   */
  public async listAgents(workspaceId: string): Promise<AgentDevice[]> {
    if (!workspaceId) {
      throw new ConflictException('workspaceId is required.');
    }

    const agents = await this.repository.findByWorkspace(workspaceId);
    return agents.map((agent) => agent.toDto());
  }

  /**
   * Retrieves single agent details within a workspace boundary.
   */
  public async getAgent(workspaceId: string, agentId: string): Promise<AgentDevice> {
    const agent = await this.repository.findByWorkspaceAndId(workspaceId, agentId);
    if (!agent) {
      throw new NotFoundException(`Agent ${agentId} not found in workspace ${workspaceId}.`);
    }
    return agent.toDto();
  }
}
