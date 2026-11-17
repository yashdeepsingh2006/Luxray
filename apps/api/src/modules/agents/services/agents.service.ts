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
import { CONFIG, type AppConfig } from '../../../config/app-config';

export type RevocationListener = (agentId: string) => void;
export type CredentialRotationListener = (agentId: string) => void;

const MAX_NAME_LENGTH = 100;
const MAX_VERSION_LENGTH = 32;
const MAX_PLATFORM_LENGTH = 32;
const MAX_METADATA_BYTES = 4096;

@Injectable()
export class AgentsService implements OnModuleInit {
  private readonly logger = new Logger(AgentsService.name);
  private readonly revocationListeners = new Set<RevocationListener>();
  private readonly rotationListeners = new Set<CredentialRotationListener>();

  constructor(
    @Inject(AGENT_REPOSITORY)
    private readonly repository: AgentRepository,
    private readonly cryptoService: AgentCryptoService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  public async onModuleInit(): Promise<void> {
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
   * No WebSocket can survive a process restart, so every persisted CONNECTED
   * status is wrong by definition. Clearing it at boot prevents the dashboard
   * from reporting phantom connectivity and prevents a phantom
   * `activeConnectionId` from later fencing out a legitimate connection.
   */
  public async reconcileServerRestart(): Promise<void> {
    const cleared = await this.repository.reconcileConnectedStates();
    if (cleared > 0) {
      this.logger.warn(`Reconciliation cleared ${cleared} stale CONNECTED agent state(s).`);
    } else {
      this.logger.log('Agent connection state reconciled: no stale connections found.');
    }
  }

  public async registerAgent(
    dto: RegisterAgentRequest,
    userId: string,
  ): Promise<RegisterAgentResponse> {
    const workspaceId = typeof dto.workspaceId === 'string' ? dto.workspaceId.trim() : '';
    if (!workspaceId) {
      throw new ConflictException('workspaceId is required.');
    }
    const name = this.requireBoundedString(dto.name, 'name', 1, MAX_NAME_LENGTH);
    const platform = this.requireBoundedString(
      dto.platform ?? 'unknown',
      'platform',
      1,
      MAX_PLATFORM_LENGTH,
    );
    const arch = this.requireBoundedString(dto.arch ?? 'unknown', 'arch', 1, MAX_PLATFORM_LENGTH);
    const version = this.requireBoundedString(
      dto.version ?? '0.1.0',
      'version',
      1,
      MAX_VERSION_LENGTH,
    );
    this.assertMetadataSize(dto.metadata);

    const existing = await this.repository.countByWorkspace(workspaceId);
    if (existing >= this.config.maxAgentsPerWorkspace) {
      throw new ConflictException(
        `Workspace has reached the maximum of ${this.config.maxAgentsPerWorkspace} registered agents.`,
      );
    }

    const id = crypto.randomUUID();
    const { token, tokenHash, keyPrefix } = this.cryptoService.generateAgentSecret();

    const entity = new AgentEntity({
      id,
      workspaceId,
      userId,
      name,
      platform,
      arch,
      version,
      status: 'REGISTERED',
      tokenHash,
      keyPrefix,
      registeredAt: Date.now(),
      metadata: dto.metadata,
      activeConnectionGeneration: 0,
    });

    const created = await this.repository.create(entity);
    this.logger.log(`Agent registered: ${created.name} (${created.id}) for workspace ${workspaceId}`);

    return {
      agent: created.toDto(this.config.heartbeatTimeoutMs),
      token,
    };
  }

  public async authenticateToken(token: string): Promise<AgentEntity> {
    if (!token || !this.cryptoService.isValidTokenFormat(token)) {
      throw new ForbiddenException('Invalid agent credentials.');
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

  /** Fenced: only the newest connection can own the agent's live state. */
  public async recordConnection(agentId: string, connectionId: string): Promise<AgentEntity> {
    const agent = await this.repository.markConnected(agentId, connectionId, Date.now());
    if (!agent) {
      throw new ForbiddenException('Agent is missing or has been revoked.');
    }
    return agent;
  }

  /**
   * Fenced heartbeat. A heartbeat arriving on a superseded connection is
   * rejected instead of resurrecting CONNECTED state.
   */
  public async recordHeartbeat(agentId: string, connectionId: string): Promise<AgentEntity> {
    const agent = await this.repository.touchHeartbeat(agentId, connectionId, Date.now());
    if (!agent) {
      throw new ForbiddenException('Heartbeat rejected: connection is no longer active.');
    }
    return agent;
  }

  public async recordDisconnection(
    agentId: string,
    connectionId: string,
  ): Promise<AgentEntity | null> {
    const agent = await this.repository.markDisconnected(agentId, connectionId);
    if (!agent) {
      this.logger.debug(
        `Ignored stale disconnect for agent ${agentId} (connection ${connectionId} is not active).`,
      );
    }
    return agent;
  }

  public async rotateCredentials(
    workspaceId: string,
    agentId: string,
    userId: string,
  ): Promise<RegisterAgentResponse> {
    const existing = await this.repository.findByWorkspaceAndId(workspaceId, agentId);
    if (!existing) {
      throw new NotFoundException(`Agent ${agentId} not found in workspace ${workspaceId}.`);
    }
    if (existing.status === 'REVOKED') {
      throw new ForbiddenException('Cannot rotate credentials for a revoked agent.');
    }

    const { token, tokenHash, keyPrefix } = this.cryptoService.generateAgentSecret();
    const rotated = await this.repository.rotateToken(
      workspaceId,
      agentId,
      tokenHash,
      keyPrefix,
    );

    if (!rotated) {
      throw new ForbiddenException('Cannot rotate credentials for a revoked agent.');
    }

    this.logger.log(`Credentials rotated for agent: ${rotated.name} (${rotated.id}) by user ${userId}`);

    for (const listener of this.rotationListeners) {
      try {
        listener(agentId);
      } catch (err) {
        this.logger.error(`Error notifying rotation listener: ${(err as Error).message}`);
      }
    }

    return {
      agent: rotated.toDto(this.config.heartbeatTimeoutMs),
      token,
    };
  }

  public async revokeAgent(
    workspaceId: string,
    agentId: string,
    _userId: string,
  ): Promise<AgentDevice> {
    const revoked = await this.repository.revoke(workspaceId, agentId, Date.now());

    if (!revoked) {
      // Either it does not exist in this workspace, or it was already revoked.
      const existing = await this.repository.findByWorkspaceAndId(workspaceId, agentId);
      if (!existing) {
        throw new NotFoundException(`Agent ${agentId} not found in workspace ${workspaceId}.`);
      }
      return existing.toDto(this.config.heartbeatTimeoutMs);
    }

    this.logger.warn(`Agent revoked: ${revoked.name} (${revoked.id}) in workspace ${workspaceId}`);

    for (const listener of this.revocationListeners) {
      try {
        listener(agentId);
      } catch (err) {
        this.logger.error(`Error notifying revocation listener: ${(err as Error).message}`);
      }
    }

    return revoked.toDto(this.config.heartbeatTimeoutMs);
  }

  public async listAgents(workspaceId: string): Promise<AgentDevice[]> {
    const agents = await this.repository.findByWorkspace(workspaceId);
    return agents.map((agent) => agent.toDto(this.config.heartbeatTimeoutMs));
  }

  public async getAgent(workspaceId: string, agentId: string): Promise<AgentDevice> {
    const agent = await this.repository.findByWorkspaceAndId(workspaceId, agentId);
    if (!agent) {
      throw new NotFoundException(`Agent ${agentId} not found in workspace ${workspaceId}.`);
    }
    return agent.toDto(this.config.heartbeatTimeoutMs);
  }

  public getHeartbeatTimeoutMs(): number {
    return this.config.heartbeatTimeoutMs;
  }

  private requireBoundedString(
    value: unknown,
    field: string,
    min: number,
    max: number,
  ): string {
    if (typeof value !== 'string') {
      throw new ConflictException(`${field} must be a string.`);
    }
    const trimmed = value.trim();
    if (trimmed.length < min || trimmed.length > max) {
      throw new ConflictException(`${field} must be between ${min} and ${max} characters.`);
    }
    return trimmed;
  }

  private assertMetadataSize(metadata: unknown): void {
    if (metadata === undefined || metadata === null) return;
    if (typeof metadata !== 'object' || Array.isArray(metadata)) {
      throw new ConflictException('metadata must be an object.');
    }
    const size = Buffer.byteLength(JSON.stringify(metadata), 'utf8');
    if (size > MAX_METADATA_BYTES) {
      throw new ConflictException(`metadata must be at most ${MAX_METADATA_BYTES} bytes.`);
    }
  }
}
