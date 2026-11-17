import type {
  AgentDevice,
  AgentStatus,
  AgentPlatform,
  AgentArchitecture,
  AgentCredentialMetadata,
} from '@luxray/shared';

export interface AgentEntityProps {
  id: string;
  workspaceId: string;
  userId: string;
  name: string;
  platform: AgentPlatform | string;
  arch: AgentArchitecture | string;
  version: string;
  status: AgentStatus;
  tokenHash: string;
  keyPrefix: string;
  registeredAt: number;
  lastConnectedAt?: number;
  lastHeartbeatAt?: number;
  revokedAt?: number;
  activeConnectionId?: string | null;
  activeConnectionGeneration?: number;
  metadata?: Record<string, unknown>;
}

/**
 * Domain entity representing a persistent local agent device.
 * Maintains the internal cryptographic token hash while providing
 * safe serialization to the client-facing AgentDevice model.
 */
export class AgentEntity {
  public readonly id: string;
  public readonly workspaceId: string;
  public readonly userId: string;
  public readonly name: string;
  public readonly platform: AgentPlatform | string;
  public readonly arch: AgentArchitecture | string;
  public readonly version: string;
  public status: AgentStatus;
  public tokenHash: string;
  public keyPrefix: string;
  public readonly registeredAt: number;
  public lastConnectedAt?: number;
  public lastHeartbeatAt?: number;
  public revokedAt?: number;
  public activeConnectionId?: string | null;
  public activeConnectionGeneration: number;
  public metadata?: Record<string, unknown>;

  constructor(props: AgentEntityProps) {
    this.id = props.id;
    this.workspaceId = props.workspaceId;
    this.userId = props.userId;
    this.name = props.name;
    this.platform = props.platform;
    this.arch = props.arch;
    this.version = props.version;
    this.status = props.status;
    this.tokenHash = props.tokenHash;
    this.keyPrefix = props.keyPrefix;
    this.registeredAt = props.registeredAt;
    this.lastConnectedAt = props.lastConnectedAt;
    this.lastHeartbeatAt = props.lastHeartbeatAt;
    this.revokedAt = props.revokedAt;
    this.activeConnectionId = props.activeConnectionId ?? null;
    this.activeConnectionGeneration = props.activeConnectionGeneration ?? 0;
    this.metadata = props.metadata;
  }

  /**
   * Evaluates if the agent is actively connected.
   * If status is CONNECTED but heartbeat is older than timeoutMs, it is derived as DISCONNECTED.
   */
  public getDerivedStatus(heartbeatTimeoutMs = 30000): AgentStatus {
    if (this.status === 'REVOKED') {
      return 'REVOKED';
    }
    if (this.status === 'CONNECTED') {
      const now = Date.now();
      const lastPing = this.lastHeartbeatAt ?? this.lastConnectedAt ?? 0;
      if (now - lastPing > heartbeatTimeoutMs) {
        return 'DISCONNECTED';
      }
      return 'CONNECTED';
    }
    return this.status;
  }

  /**
   * Serializes the entity to a safe, external AgentDevice representation.
   * Never leaks tokenHash or cryptographic secrets.
   */
  public toDto(heartbeatTimeoutMs = 30000): AgentDevice {
    const credentialMetadata: AgentCredentialMetadata = {
      keyPrefix: this.keyPrefix,
      createdAt: this.registeredAt,
    };

    return {
      id: this.id,
      workspaceId: this.workspaceId,
      userId: this.userId,
      name: this.name,
      platform: this.platform,
      arch: this.arch,
      version: this.version,
      status: this.getDerivedStatus(heartbeatTimeoutMs),
      registeredAt: this.registeredAt,
      lastConnectedAt: this.lastConnectedAt,
      lastHeartbeatAt: this.lastHeartbeatAt,
      revokedAt: this.revokedAt,
      credential: credentialMetadata,
      metadata: this.metadata,
    };
  }
}
