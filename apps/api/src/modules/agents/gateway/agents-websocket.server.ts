import {
  Inject,
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage } from 'node:http';
import * as crypto from 'node:crypto';
import type {
  AgentProtocolMessage,
  AgentConnectedMessage,
  AgentHeartbeatAckMessage,
  AgentErrorMessage,
  AgentRevokedMessage,
  AgentTaskClientMessage,
  AgentTaskNackMessage,
  AgentTaskPageMessage,
  AgentTaskServerMessage,
} from '@luxray/shared';
import { AgentsService } from '../services/agents.service';
import { CONFIG, type AppConfig } from '../../../config/app-config';

interface ActiveConnection {
  connectionId: string;
  agentId: string;
  workspaceId: string;
  ws: WebSocket;
  connectedAt: number;
  lastHeartbeatAt: number;
}

/**
 * Lifecycle hooks implemented by the tasks module.
 *
 * Task traffic can travel over this socket or over Kafka. The durable task row
 * remains the authority either way. The gateway owns transport and
 * authentication only; lease decisions belong to the tasks module.
 */
export interface AgentLifecycleHandler {
  /** Called after a successful handshake, so pending offers can be replayed. */
  onAgentConnected(agent: { readonly id: string; readonly workspaceId: string }): Promise<void> | void;
  /** Called when the authenticated socket closes. */
  onAgentDisconnected?(agentId: string): void;
}

/**
 * Task frames that may arrive on an authenticated agent socket.
 *
 * The gateway does not interpret them: the tasks module installs a handler and
 * owns every lease decision. The socket is the default transport for devices
 * that cannot or should not reach Kafka directly.
 */
export type AgentSocketTaskMessage = AgentTaskClientMessage | AgentTaskPageMessage;

export type AgentSocketTaskHandler = (
  agent: { readonly id: string; readonly workspaceId: string },
  message: AgentSocketTaskMessage,
) => Promise<void>;

const AGENT_TASK_CLIENT_TYPES: ReadonlySet<string> = new Set<AgentTaskClientMessage['type']>([
  'task.ack',
  'task.progress',
  'task.checkpoint',
  'task.complete',
  'task.fail',
  'task.renew',
]);

export function isAgentTaskClientMessage(msg: AgentProtocolMessage): msg is AgentTaskClientMessage {
  return AGENT_TASK_CLIENT_TYPES.has(msg.type);
}

/** Identity established by `agent.hello`, scoped to one socket. */
interface AuthenticatedAgent {
  readonly id: string;
  readonly workspaceId: string;
}

@Injectable()
export class AgentsWebSocketServer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AgentsWebSocketServer.name);
  private wss: WebSocketServer | null = null;
  private readonly activeConnections = new Map<string, ActiveConnection>();
  private sweepTimer: NodeJS.Timeout | null = null;
  private unsubscribeRevocation: (() => void) | null = null;
  private unsubscribeRotation: (() => void) | null = null;
  private lifecycleHandler: AgentLifecycleHandler | null = null;
  private taskHandler: AgentSocketTaskHandler | null = null;
  /**
   * Per-connection promise chain. Messages are executed one at a time in the
   * order they arrived, which is what makes acknowledgement followed by a
   * terminal report deterministic.
   */
  private readonly inboundChains = new Map<string, Promise<void>>();
  private readonly heartbeatIntervalMs = 10_000;

  private static readonly MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
  private static readonly RATE_LIMIT_WINDOW_MS = 10_000;
  private static readonly RATE_LIMIT_MAX_MESSAGES = 500;
  private static readonly HANDSHAKE_TIMEOUT_MS = 10_000;

  constructor(
    private readonly agentsService: AgentsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  public onModuleInit(): void {
    this.unsubscribeRevocation = this.agentsService.onRevoke((agentId) => {
      this.handleAgentRevocation(agentId);
    });

    this.unsubscribeRotation = this.agentsService.onRotate((agentId) => {
      this.handleAgentRotation(agentId);
    });

    this.sweepTimer = setInterval(() => {
      this.sweepStaleConnections();
    }, Math.min(10_000, this.config.heartbeatTimeoutMs));
    this.sweepTimer.unref?.();
  }

  public onModuleDestroy(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    if (this.unsubscribeRevocation) {
      this.unsubscribeRevocation();
      this.unsubscribeRevocation = null;
    }
    if (this.unsubscribeRotation) {
      this.unsubscribeRotation();
      this.unsubscribeRotation = null;
    }
    this.close();
  }

  /**
   * Binds a standalone listener. The agent gateway is intentionally a separate
   * port from the HTTP API so that it can be placed behind its own TLS proxy.
   */
  public listen(
    port: number = this.config.wsPort,
    host: string = this.config.wsHost,
    path: string = this.config.wsPath,
  ): Promise<number> {
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({
        port,
        host,
        path,
        maxPayload: AgentsWebSocketServer.MAX_PAYLOAD_BYTES,
        verifyClient: (info, callback) => {
          const origin = info.origin;
          if (origin && !this.isOriginAllowed(origin)) {
            callback(false, 403, 'Origin not allowed');
            return;
          }
          callback(true);
        },
      });

      this.wss = wss;

      wss.once('listening', () => {
        this.setupListeners();
        const address = wss.address();
        const actualPort = typeof address === 'object' && address ? address.port : port;
        this.logger.log(
          `Agent gateway listening on ws://${host}:${actualPort}${path} (maxPayload: 4MB)`,
        );
        resolve(actualPort);
      });

      wss.once('error', (err) => {
        this.logger.error(`Agent gateway failed to start: ${err.message}`);
        reject(err);
      });
    });
  }

  public getActiveConnectionCount(): number {
    return this.activeConnections.size;
  }

  /**
   * Installs the lifecycle hooks. Registered by the tasks module at startup;
   * the gateway deliberately does not depend on it at construction time.
   */
  public setLifecycleHandler(handler: AgentLifecycleHandler | null): void {
    this.lifecycleHandler = handler;
  }

  /**
   * Installs the task-frame handler. Registered by the tasks module; without
   * it the gateway can authenticate a device but cannot execute anything, so
   * task frames are rejected instead of being silently dropped.
   */
  public setTaskHandler(handler: AgentSocketTaskHandler | null): void {
    this.taskHandler = handler;
  }

  /**
   * Sends one task command to a connected agent.
   *
   * Returns false when the agent has no live socket. Callers keep their durable
   * record either way: an offer is in PostgreSQL and is replayed on reconnect.
   */
  public sendTaskCommand(agentId: string, message: AgentTaskServerMessage): boolean {
    const active = this.activeConnections.get(agentId);
    if (!active || active.ws.readyState !== WebSocket.OPEN) return false;

    try {
      active.ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  public isAgentConnected(agentId: string): boolean {
    return this.activeConnections.has(agentId);
  }

  private isOriginAllowed(origin: string): boolean {
    // Agents are native processes and normally send no Origin at all. A browser
    // can only reach this endpoint if its origin is explicitly allow-listed.
    return this.config.corsOrigins.includes('*') || this.config.corsOrigins.includes(origin);
  }

  private setupListeners(): void {
    if (!this.wss) return;
    this.wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      this.handleRawConnection(ws, req);
    });
  }

  private handleRawConnection(ws: WebSocket, req: IncomingMessage): void {
    const connectionId = crypto.randomUUID();
    let authenticatedAgent: AuthenticatedAgent | null = null;
    let handshakeInFlight = false;
    const socketMessageHistory: number[] = [];

    if (req.socket.remoteAddress) {
      this.logger.debug(`Inbound agent socket ${connectionId} from ${req.socket.remoteAddress}`);
    }

    const authTimeout = setTimeout(() => {
      if (!authenticatedAgent) {
        this.sendError(ws, 'HANDSHAKE_TIMEOUT', 'Authentication handshake timed out.', true);
        ws.close(4008, 'Handshake Timeout');
      }
    }, AgentsWebSocketServer.HANDSHAKE_TIMEOUT_MS);

    ws.on('message', async (data: Buffer | string) => {
      const now = Date.now();

      const cutoff = now - AgentsWebSocketServer.RATE_LIMIT_WINDOW_MS;
      while (socketMessageHistory.length > 0 && (socketMessageHistory[0] ?? 0) < cutoff) {
        socketMessageHistory.shift();
      }
      socketMessageHistory.push(now);

      if (socketMessageHistory.length > AgentsWebSocketServer.RATE_LIMIT_MAX_MESSAGES) {
        this.logger.warn(`Rate limit exceeded for connection ${connectionId}. Terminating.`);
        this.sendError(ws, 'RATE_LIMIT_EXCEEDED', 'Message rate limit exceeded.', true);
        ws.close(4029, 'Rate Limit Exceeded');
        return;
      }

      let msg: AgentProtocolMessage;
      try {
        const raw = typeof data === 'string' ? data : data.toString('utf-8');
        const parsed: unknown = JSON.parse(raw);
        if (
          typeof parsed !== 'object' ||
          parsed === null ||
          typeof (parsed as { type?: unknown }).type !== 'string'
        ) {
          this.sendError(
            ws,
            'MALFORMED_MESSAGE',
            'Message must be a valid JSON object with a type string.',
          );
          return;
        }
        msg = parsed as AgentProtocolMessage;
      } catch {
        this.sendError(ws, 'MALFORMED_MESSAGE', 'Failed to parse JSON protocol message.');
        return;
      }

      // Only agent.hello is permitted before authentication.
      if (!authenticatedAgent && msg.type !== 'agent.hello') {
        this.sendError(ws, 'UNAUTHENTICATED', 'Must send agent.hello before any other messages.', true);
        ws.close(4401, 'Unauthorized');
        return;
      }

      if (authenticatedAgent && msg.type === 'agent.hello') {
        this.sendError(ws, 'ALREADY_AUTHENTICATED', 'Socket is already authenticated.');
        return;
      }

      // Serialize the handshake so two rapid hello frames cannot both pass the
      // unauthenticated check before either completes.
      if (msg.type === 'agent.hello') {
        if (handshakeInFlight) {
          this.sendError(ws, 'HANDSHAKE_IN_PROGRESS', 'Handshake already in progress.', true);
          ws.close(4409, 'Handshake In Progress');
          return;
        }
        handshakeInFlight = true;
        try {
          const agent = await this.handleHello(ws, connectionId, msg);
          if (agent) {
            authenticatedAgent = agent;
            clearTimeout(authTimeout);
          }
        } finally {
          handshakeInFlight = false;
        }
        return;
      }

      if (!authenticatedAgent) return;

      try {
        // Frames on one authenticated socket are an ordered stream: an agent
        // acknowledges a lease and may immediately report success or failure.
        // Running those handlers concurrently lets the terminal report read a
        // pre-acknowledgement status and then fail its conditional update,
        // leaving the task stuck in RUNNING. Serialize per connection.
        const agent = authenticatedAgent;
        await this.enqueueInbound(connectionId, () =>
          this.handleMessage(ws, connectionId, agent, msg),
        );
      } catch (err) {
        this.logger.error(`Error processing message: ${(err as Error).message}`);
        this.sendError(ws, 'INTERNAL_ERROR', 'Failed to process protocol message.', true);
        ws.close(1011, 'Internal Error');
      }
    });

    ws.on('close', (code, reason) => {
      clearTimeout(authTimeout);
      this.inboundChains.delete(connectionId);
      if (authenticatedAgent) {
        this.handleDisconnection(authenticatedAgent.id, connectionId, code, reason.toString());
      }
    });

    ws.on('error', (err) => {
      this.logger.error(`Socket error [${connectionId}]: ${err.message}`);
    });
  }

  /**
   * Appends a frame handler to the connection's ordered chain and returns its
   * result. Rejections propagate to the caller but never poison the chain, so
   * one failed frame cannot stall the rest of the socket.
   */
  private enqueueInbound<T>(connectionId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.inboundChains.get(connectionId) ?? Promise.resolve();
    const run = previous.then(task);
    this.inboundChains.set(
      connectionId,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  private async handleMessage(
    ws: WebSocket,
    connectionId: string,
    agent: AuthenticatedAgent,
    msg: AgentProtocolMessage,
  ): Promise<void> {
    if (isAgentTaskClientMessage(msg) || msg.type === 'task.page') {
      const handler = this.taskHandler;
      if (!handler) {
        if (isAgentTaskClientMessage(msg)) {
          this.sendTaskNack(
            ws,
            msg,
            'TRANSPORT_UNAVAILABLE',
            'This server cannot apply task reports over the agent socket.',
            false,
          );
        } else {
          this.sendError(
            ws,
            'TRANSPORT_UNAVAILABLE',
            'This server cannot apply task pages over the agent socket.',
            false,
          );
        }
        return;
      }

      await handler(agent, msg);
      return;
    }

    switch (msg.type) {
      case 'agent.heartbeat': {
        await this.handleHeartbeat(ws, connectionId, msg.agentId);
        break;
      }
      case 'agent.status': {
        this.logger.log(`Agent ${msg.agentId} reported status: ${msg.status}`);
        break;
      }
      default: {
        this.sendError(ws, 'UNKNOWN_MESSAGE_TYPE', `Unknown message type: ${msg.type}`);
      }
    }
  }

  private sendTaskNack(
    ws: WebSocket,
    msg: AgentTaskClientMessage,
    code: string,
    message: string,
    retryable: boolean,
  ): void {
    // A rejected frame is the only trace of a task action that did not apply.
    // Without this line a dropped completion leaves the task RUNNING with
    // nothing in the log to explain it.
    this.logger.warn(
      `Rejected ${msg.type} for task ${msg.taskId}: ${code} — ${message}`,
    );

    const nack: AgentTaskNackMessage = {
      type: 'task.nack',
      version: '1.0',
      taskId: msg.taskId,
      leaseId: 'leaseId' in msg ? msg.leaseId : null,
      code,
      message,
      retryable,
      timestamp: Date.now(),
    };

    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(nack));
      } catch {
        // Socket closed while rejecting the action.
      }
    }
  }

  /**
   * Returns the authenticated agent id, or null when the handshake failed.
   */
  private async handleHello(
    ws: WebSocket,
    connectionId: string,
    msg: { agentId?: unknown; token?: unknown },
  ): Promise<AuthenticatedAgent | null> {
    const agentId = typeof msg.agentId === 'string' ? msg.agentId : '';
    const token = typeof msg.token === 'string' ? msg.token : '';

    if (!agentId || !token) {
      this.sendError(ws, 'MALFORMED_HELLO', 'agent.hello requires agentId and token.', true);
      ws.close(4400, 'Malformed Hello');
      return null;
    }

    try {
      const agent = await this.agentsService.authenticateToken(token);

      if (agent.id !== agentId) {
        this.sendError(ws, 'INVALID_IDENTITY', 'Supplied agentId does not match token identity.', true);
        ws.close(4403, 'Forbidden');
        return null;
      }

      const existing = this.activeConnections.get(agent.id);
      if (existing && existing.connectionId !== connectionId) {
        this.logger.warn(`Duplicate connection for agent ${agent.id}. Replacing older session.`);
        this.sendError(existing.ws, 'DUPLICATE_CONNECTION', 'A newer connection replaced this session.', true);
        try {
          existing.ws.close(4009, 'Replaced by Newer Connection');
        } catch {
          // Already gone.
        }
        this.activeConnections.delete(agent.id);
      }

      const now = Date.now();
      // Fenced DB write before the in-memory registration, so a concurrent
      // revocation rejects the connection instead of admitting it.
      await this.agentsService.recordConnection(agent.id, connectionId);

      this.activeConnections.set(agent.id, {
        connectionId,
        agentId: agent.id,
        workspaceId: agent.workspaceId,
        ws,
        connectedAt: now,
        lastHeartbeatAt: now,
      });

      const ack: AgentConnectedMessage = {
        type: 'agent.connected',
        version: '1.0',
        agentId: agent.id,
        connectionId,
        heartbeatIntervalMs: this.heartbeatIntervalMs,
        timestamp: now,
      };

      ws.send(JSON.stringify(ack));
      this.logger.log(`Agent connected & verified: ${agent.name} (${agent.id})`);

      if (this.lifecycleHandler) {
        // After the connected frame, so the agent knows the socket is usable
        // before offers arrive. Failure to dispatch must not fail the handshake.
        void Promise.resolve(
          this.lifecycleHandler.onAgentConnected({ id: agent.id, workspaceId: agent.workspaceId }),
        ).catch((err: unknown) => {
          this.logger.error(
            `Failed to dispatch pending tasks to ${agent.id}: ${(err as Error).message}`,
          );
        });
      }

      return { id: agent.id, workspaceId: agent.workspaceId };
    } catch (err) {
      this.logger.warn(`Authentication failed for agent ${agentId}: ${(err as Error).message}`);
      this.sendError(ws, 'UNAUTHORIZED', (err as Error).message, true);
      ws.close(4401, 'Unauthorized');
      return null;
    }
  }

  private async handleHeartbeat(
    ws: WebSocket,
    connectionId: string,
    agentId: string,
  ): Promise<void> {
    const active = this.activeConnections.get(agentId);
    if (!active || active.connectionId !== connectionId) {
      this.sendError(ws, 'UNAUTHENTICATED', 'Heartbeat rejected from unauthenticated connection.', true);
      ws.close(4401, 'Unauthorized');
      return;
    }

    try {
      await this.agentsService.recordHeartbeat(agentId, connectionId);
      active.lastHeartbeatAt = Date.now();

      const ack: AgentHeartbeatAckMessage = {
        type: 'agent.heartbeat.ack',
        version: '1.0',
        agentId,
        receivedAt: active.lastHeartbeatAt,
        timestamp: Date.now(),
      };

      ws.send(JSON.stringify(ack));
    } catch (err) {
      this.logger.warn(`Heartbeat rejected for ${agentId}: ${(err as Error).message}`);
      this.sendError(ws, 'HEARTBEAT_FAILED', (err as Error).message, true);
      ws.close(4401, 'Unauthorized');
    }
  }

  private handleDisconnection(
    agentId: string,
    connectionId: string,
    code: number,
    reason: string,
  ): void {
    const active = this.activeConnections.get(agentId);
    if (active && active.connectionId === connectionId) {
      this.activeConnections.delete(agentId);
      void this.agentsService.recordDisconnection(agentId, connectionId).catch((err) => {
        this.logger.error(`Failed to record disconnection for ${agentId}: ${(err as Error).message}`);
      });
      try {
        this.lifecycleHandler?.onAgentDisconnected?.(agentId);
      } catch (err) {
        this.logger.error(`Disconnect handler failed for ${agentId}: ${(err as Error).message}`);
      }
      this.logger.log(`Agent disconnected: ${agentId} (code: ${code}, reason: ${reason || 'none'})`);
    }
  }

  private handleAgentRevocation(agentId: string): void {
    const active = this.activeConnections.get(agentId);
    if (!active) return;

    this.logger.warn(`Pushing instant revocation disconnect to agent ${agentId}`);

    const msg: AgentRevokedMessage = {
      type: 'agent.revoked',
      version: '1.0',
      agentId,
      reason: 'Agent has been permanently revoked by a workspace administrator.',
      timestamp: Date.now(),
    };

    try {
      active.ws.send(JSON.stringify(msg));
      active.ws.close(4401, 'Agent Revoked');
    } catch {
      // Socket already closed.
    }

    this.activeConnections.delete(agentId);
  }

  private handleAgentRotation(agentId: string): void {
    const active = this.activeConnections.get(agentId);
    if (!active) return;

    this.logger.warn(`Pushing credential rotation disconnect to agent ${agentId}`);

    this.sendError(
      active.ws,
      'CREDENTIALS_ROTATED',
      'Agent credentials were rotated. Re-authenticate with the new token.',
      true,
    );

    try {
      active.ws.close(4401, 'Credentials Rotated');
    } catch {
      // Socket already closed.
    }

    this.activeConnections.delete(agentId);
  }

  private sweepStaleConnections(): void {
    const now = Date.now();
    const threshold = this.config.heartbeatTimeoutMs;

    for (const [agentId, active] of this.activeConnections.entries()) {
      if (now - active.lastHeartbeatAt > threshold) {
        this.logger.warn(
          `Terminating stale connection for agent ${agentId}. No heartbeat in ${now - active.lastHeartbeatAt}ms`,
        );
        this.sendError(active.ws, 'HEARTBEAT_TIMEOUT', 'Heartbeat timeout. Disconnecting stale session.', true);
        try {
          active.ws.terminate();
        } catch {
          // Ignore.
        }
        this.activeConnections.delete(agentId);
        void this.agentsService.recordDisconnection(agentId, active.connectionId).catch(() => {});
      }
    }
  }

  private sendError(ws: WebSocket, code: string, message: string, fatal = false): void {
    if (ws.readyState !== WebSocket.OPEN) return;

    const payload: AgentErrorMessage = {
      type: 'agent.error',
      version: '1.0',
      code,
      message,
      fatal,
      timestamp: Date.now(),
    };

    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore send failures on a closing socket.
    }
  }

  public close(): void {
    if (!this.wss) return;

    for (const active of this.activeConnections.values()) {
      try {
        active.ws.close(1001, 'Server Shutting Down');
      } catch {
        // Ignore.
      }
    }
    this.activeConnections.clear();
    this.wss.close();
    this.wss = null;
  }
}
