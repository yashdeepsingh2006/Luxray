import {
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
} from '@luxray/shared';
import { AgentsService } from '../services/agents.service';

interface ActiveConnection {
  connectionId: string;
  agentId: string;
  ws: WebSocket;
  connectedAt: number;
  lastHeartbeatAt: number;
  messageHistory: number[];
}

@Injectable()
export class AgentsWebSocketServer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AgentsWebSocketServer.name);
  private wss: WebSocketServer | null = null;
  private readonly activeConnections = new Map<string, ActiveConnection>();
  private sweepTimer: NodeJS.Timeout | null = null;
  private unsubscribeRevocation: (() => void) | null = null;
  private unsubscribeRotation: (() => void) | null = null;

  private static readonly MAX_PAYLOAD_BYTES = 64 * 1024; // 64 KB
  private static readonly RATE_LIMIT_WINDOW_MS = 10000; // 10s
  private static readonly RATE_LIMIT_MAX_MESSAGES = 50; // max 50 msgs / 10s

  constructor(private readonly agentsService: AgentsService) {}

  public onModuleInit(): void {
    // Listen for agent revocations to immediately sever connections
    this.unsubscribeRevocation = this.agentsService.onRevoke((agentId) => {
      this.handleAgentRevocation(agentId);
    });

    // Listen for credential rotations to require re-authentication
    this.unsubscribeRotation = this.agentsService.onRotate((agentId) => {
      this.handleAgentRotation(agentId);
    });

    // Start background heartbeat sweep timer (every 10s)
    this.sweepTimer = setInterval(() => {
      this.sweepStaleConnections();
    }, 10000);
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
   * Attaches the WebSocket server to an existing HTTP server.
   */
  public attachToServer(server: any, path = '/v1/agent/socket'): void {
    this.wss = new WebSocketServer({
      server,
      path,
      maxPayload: AgentsWebSocketServer.MAX_PAYLOAD_BYTES,
    });
    this.setupListeners();
    this.logger.log(`Agents WebSocket Server attached on path ${path} (maxPayload: 64KB)`);
  }

  /**
   * Binds to a standalone port for isolated testing or service mode.
   */
  public listen(port = 0, host = '127.0.0.1', path = '/v1/agent/socket'): Promise<number> {
    return new Promise((resolve) => {
      this.wss = new WebSocketServer(
        {
          port,
          host,
          path,
          maxPayload: AgentsWebSocketServer.MAX_PAYLOAD_BYTES,
        },
        () => {
          this.setupListeners();
          const addr = this.wss?.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : port;
          this.logger.log(`Agents WebSocket Server listening on http://${host}:${actualPort}${path}`);
          resolve(actualPort);
        },
      );
    });
  }

  public getActiveConnectionCount(): number {
    return this.activeConnections.size;
  }

  public isAgentConnected(agentId: string): boolean {
    return this.activeConnections.has(agentId);
  }

  private setupListeners(): void {
    if (!this.wss) return;

    this.wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      this.handleRawConnection(ws, req);
    });
  }

  private handleRawConnection(ws: WebSocket, req: IncomingMessage): void {
    const connectionId = crypto.randomUUID();
    let authenticatedAgentId: string | null = null;
    const socketMessageHistory: number[] = [];

    // Timeout handshake if client sends nothing within 10 seconds
    const authTimeout = setTimeout(() => {
      if (!authenticatedAgentId) {
        this.sendError(ws, 'HANDSHAKE_TIMEOUT', 'Authentication handshake timed out.', true);
        ws.close(4008, 'Handshake Timeout');
      }
    }, 10000);

    ws.on('message', async (data: Buffer | string) => {
      const now = Date.now();

      // Rate limiting: clean up older entries in sliding window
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

      try {
        const raw = typeof data === 'string' ? data : data.toString('utf-8');
        const msg = JSON.parse(raw) as AgentProtocolMessage;

        if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
          this.sendError(ws, 'MALFORMED_MESSAGE', 'Message must be a valid JSON object with a type string.');
          return;
        }

        // Enforce pre-authentication check: ONLY agent.hello allowed before authentication
        if (!authenticatedAgentId && msg.type !== 'agent.hello') {
          this.sendError(ws, 'UNAUTHENTICATED', 'Must send agent.hello before any other messages.', true);
          ws.close(4401, 'Unauthorized');
          return;
        }

        // Prevent repeated agent.hello on an already authenticated socket
        if (authenticatedAgentId && msg.type === 'agent.hello') {
          this.sendError(ws, 'ALREADY_AUTHENTICATED', 'Socket is already authenticated.');
          return;
        }

        await this.handleMessage(ws, connectionId, msg, (agentId) => {
          authenticatedAgentId = agentId;
          clearTimeout(authTimeout);
        });
      } catch (err: unknown) {
        this.logger.error(`Error processing message: ${(err as Error).message}`);
        this.sendError(ws, 'MALFORMED_MESSAGE', 'Failed to parse JSON protocol message.');
      }
    });

    ws.on('close', (code, reason) => {
      clearTimeout(authTimeout);
      if (authenticatedAgentId) {
        this.handleDisconnection(authenticatedAgentId, connectionId, code, reason.toString());
      }
    });

    ws.on('error', (err) => {
      this.logger.error(`Socket error [${connectionId}]: ${err.message}`);
    });
  }

  private async handleMessage(
    ws: WebSocket,
    connectionId: string,
    msg: AgentProtocolMessage,
    onAuthSuccess: (agentId: string) => void,
  ): Promise<void> {
    switch (msg.type) {
      case 'agent.hello': {
        await this.handleHello(ws, connectionId, msg, onAuthSuccess);
        break;
      }
      case 'agent.heartbeat': {
        await this.handleHeartbeat(ws, connectionId, msg);
        break;
      }
      case 'agent.status': {
        this.logger.log(`Agent ${msg.agentId} reported status: ${msg.status}`);
        break;
      }
      default: {
        this.sendError(ws, 'UNKNOWN_MESSAGE_TYPE', `Unknown message type: ${(msg as any).type}`);
      }
    }
  }

  private async handleHello(
    ws: WebSocket,
    connectionId: string,
    msg: any,
    onAuthSuccess: (agentId: string) => void,
  ): Promise<void> {
    try {
      const agent = await this.agentsService.authenticateToken(msg.token);

      // Verify the authenticated agent ID matches the supplied agentId
      if (agent.id !== msg.agentId) {
        this.sendError(ws, 'INVALID_IDENTITY', 'Supplied agentId does not match token identity.', true);
        ws.close(4403, 'Forbidden');
        return;
      }

      // Check for duplicate connection: replace old connection gracefully
      const existing = this.activeConnections.get(agent.id);
      if (existing && existing.connectionId !== connectionId) {
        this.logger.warn(`Duplicate connection detected for agent ${agent.id}. Terminating older session.`);
        this.sendError(
          existing.ws,
          'DUPLICATE_CONNECTION',
          'A newer connection has replaced this session.',
          true,
        );
        existing.ws.close(4009, 'Replaced by Newer Connection');
        this.activeConnections.delete(agent.id);
      }

      onAuthSuccess(agent.id);
      const now = Date.now();

      this.activeConnections.set(agent.id, {
        connectionId,
        agentId: agent.id,
        ws,
        connectedAt: now,
        lastHeartbeatAt: now,
        messageHistory: [],
      });

      await this.agentsService.recordConnection(agent.id, connectionId);

      const ack: AgentConnectedMessage = {
        type: 'agent.connected',
        version: '1.0',
        agentId: agent.id,
        connectionId,
        heartbeatIntervalMs: 10000,
        timestamp: now,
      };

      ws.send(JSON.stringify(ack));
      this.logger.log(`Agent connected & verified: ${agent.name} (${agent.id})`);
    } catch (err: unknown) {
      this.logger.warn(`Authentication failed for agent ${msg.agentId}: ${(err as Error).message}`);
      this.sendError(ws, 'UNAUTHORIZED', (err as Error).message, true);
      ws.close(4401, 'Unauthorized');
    }
  }

  private async handleHeartbeat(
    ws: WebSocket,
    connectionId: string,
    msg: any,
  ): Promise<void> {
    const active = this.activeConnections.get(msg.agentId);
    if (!active || active.connectionId !== connectionId) {
      this.sendError(ws, 'UNAUTHENTICATED', 'Heartbeat rejected from unauthenticated connection.', true);
      ws.close(4401, 'Unauthorized');
      return;
    }

    try {
      await this.agentsService.recordHeartbeat(msg.agentId);
      active.lastHeartbeatAt = Date.now();

      const ack: AgentHeartbeatAckMessage = {
        type: 'agent.heartbeat.ack',
        version: '1.0',
        agentId: msg.agentId,
        receivedAt: active.lastHeartbeatAt,
        timestamp: Date.now(),
      };

      ws.send(JSON.stringify(ack));
    } catch (err: unknown) {
      this.logger.warn(`Heartbeat error for ${msg.agentId}: ${(err as Error).message}`);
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
    // Generation fencing: Only delete and update DB if this socket is still the active one
    if (active && active.connectionId === connectionId) {
      this.activeConnections.delete(agentId);
      this.agentsService.recordDisconnection(agentId, connectionId).catch(() => {});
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
      reason: 'Agent has been permanently revoked by workspace administrator.',
      timestamp: Date.now(),
    };

    try {
      active.ws.send(JSON.stringify(msg));
      active.ws.close(4401, 'Agent Revoked');
    } catch {
      // Ignore if socket already closed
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
      'Agent credentials were rotated. Please re-authenticate with new token.',
      true,
    );

    try {
      active.ws.close(4401, 'Credentials Rotated');
    } catch {}

    this.activeConnections.delete(agentId);
  }

  private sweepStaleConnections(): void {
    const now = Date.now();
    const timeoutThreshold = 30000; // 30 seconds

    for (const [agentId, active] of this.activeConnections.entries()) {
      if (now - active.lastHeartbeatAt > timeoutThreshold) {
        this.logger.warn(`Terminating stale connection for agent ${agentId}. No heartbeat in ${now - active.lastHeartbeatAt}ms`);
        this.sendError(active.ws, 'HEARTBEAT_TIMEOUT', 'Heartbeat timeout. Disconnecting stale session.', true);
        try {
          active.ws.terminate();
        } catch {}
        this.activeConnections.delete(agentId);
        this.agentsService.recordDisconnection(agentId, active.connectionId).catch(() => {});
      }
    }
  }

  private sendError(
    ws: WebSocket,
    code: string,
    message: string,
    fatal = false,
  ): void {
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
    } catch {}
  }

  public close(): void {
    if (this.wss) {
      for (const active of this.activeConnections.values()) {
        try {
          active.ws.close(1001, 'Server Shutting Down');
        } catch {}
      }
      this.activeConnections.clear();
      this.wss.close();
      this.wss = null;
    }
  }
}
