import { WebSocket } from 'ws';
import * as os from 'node:os';
import type {
  AgentPlatform,
  AgentArchitecture,
  AgentProtocolMessage,
  AgentConnectedMessage,
  AgentHeartbeatAckMessage,
  AgentErrorMessage,
  AgentRevokedMessage,
  AgentStatusMessage,
  AgentTaskClientMessage,
  AgentTaskPageMessage,
  AgentTaskServerMessage,
  CrawlPageResult,
} from '@luxray/shared';

export type AgentClientState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'stopped'
  | 'revoked';

export interface AgentClientOptions {
  wsUrl: string;
  agentId: string;
  token: string;
  version?: string;
  platform?: AgentPlatform;
  arch?: AgentArchitecture;
  heartbeatIntervalMs?: number;
  autoReconnect?: boolean;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  onConnected?: (msg: AgentConnectedMessage) => void;
  onHeartbeatAck?: (msg: AgentHeartbeatAckMessage) => void;
  onRevoked?: (msg: AgentRevokedMessage) => void;
  onError?: (err: Error) => void;
  onDisconnect?: (code: number, reason: string) => void;
  /**
   * Receives task commands pushed over this socket.
   *
   * Installed by the task transport, which owns the executor handlers. The
   * socket is also the connection that authenticates the device, so task
   * commands on it inherit that identity instead of a separate broker login.
   */
  onTaskMessage?: (msg: AgentTaskServerMessage) => void;
  logger?: {
    info: (...args: any[]) => void;
    warn: (...args: any[]) => void;
    error: (...args: any[]) => void;
    debug: (...args: any[]) => void;
  };
}

export class AgentClient {
  private ws: WebSocket | null = null;
  private state: AgentClientState = 'idle';
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;
  private isIntentionallyClosed = false;
  private activeHeartbeatIntervalMs = 10000;
  private connectionId: string | null = null;
  private taskMessageHandler: ((msg: AgentTaskServerMessage) => void) | null = null;

  private readonly wsUrl: string;
  private readonly agentId: string;
  private readonly token: string;
  private readonly version: string;
  private readonly platform: AgentPlatform;
  private readonly arch: AgentArchitecture;
  private readonly autoReconnect: boolean;
  private readonly initialBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly logger: NonNullable<AgentClientOptions['logger']>;

  constructor(private readonly options: AgentClientOptions) {
    this.wsUrl = options.wsUrl;
    this.agentId = options.agentId;
    this.token = options.token;
    this.version = options.version || '0.1.0';
    this.platform = options.platform || (os.platform() as AgentPlatform);
    this.arch = options.arch || (os.arch() as AgentArchitecture);
    this.autoReconnect = options.autoReconnect ?? true;
    this.initialBackoffMs = options.initialBackoffMs ?? 1000;
    this.maxBackoffMs = options.maxBackoffMs ?? 30000;
    this.activeHeartbeatIntervalMs = options.heartbeatIntervalMs ?? 10000;
    this.logger = options.logger ?? {
      info: (...args) => console.log('[LuxrayAgent]', ...args),
      warn: (...args) => console.warn('[LuxrayAgent:WARN]', ...args),
      error: (...args) => console.error('[LuxrayAgent:ERROR]', ...args),
      debug: (...args) => {},
    };
  }

  public getState(): AgentClientState {
    return this.state;
  }

  public getConnectionId(): string | null {
    return this.connectionId;
  }

  public isConnected(): boolean {
    return this.state === 'connected' && this.ws?.readyState === WebSocket.OPEN;
  }

  /**
   * Installs the handler for task commands arriving on this socket.
   *
   * Passing null detaches it, which is what the transport does on shutdown so
   * a closing run cannot execute a command it has already abandoned.
   */
  public setTaskMessageHandler(
    handler: ((msg: AgentTaskServerMessage) => void) | null,
  ): void {
    this.taskMessageHandler = handler;
  }

  /**
   * Sends one task report over the socket.
   *
   * Returns false when the socket is not open, matching the Kafka transport's
   * contract: the executor lets the lease expire instead of claiming a report
   * that never left the process.
   */
  public sendTaskMessage(message: AgentTaskClientMessage): boolean {
    return this.sendProtocolFrame(message);
  }

  /** Streams one observed page over the socket, in order with reports. */
  public sendTaskPage(page: CrawlPageResult): boolean {
    const message: AgentTaskPageMessage = {
      type: 'task.page',
      version: '1.0',
      agentId: this.agentId,
      page,
      timestamp: Date.now(),
    };
    return this.sendProtocolFrame(message);
  }

  private sendProtocolFrame(message: AgentProtocolMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;

    try {
      this.ws.send(JSON.stringify(message));
      return true;
    } catch (err: any) {
      this.logger.warn(`Failed to send ${message.type}:`, err.message);
      return false;
    }
  }

  /**
   * Resolves once every queued WebSocket frame has been handed to the socket.
   *
   * `send()` returns before the bytes are written when the socket is applying
   * backpressure. A completion frame is much larger than a progress frame, so
   * the close handshake must wait for it instead of racing it. The caller can
   * then close the connection knowing the terminal report is ahead of the
   * close frame, not dropped behind it.
   */
  public async flushOutput(timeoutMs = 2_000): Promise<void> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    const deadline = Date.now() + timeoutMs;
    while (ws.bufferedAmount > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    if (ws.bufferedAmount > 0) {
      this.logger.warn(
        `WebSocket still has ${ws.bufferedAmount} buffered byte(s) after ${timeoutMs}ms; closing anyway.`,
      );
      return;
    }

    // One event-loop turn so a frame accepted by `send()` is not immediately
    // followed by a close frame in the same tick.
    await new Promise((resolve) => setImmediate(resolve));
  }

  /**
   * Connects to the Luxray Cloud WebSocket server and completes the hello handshake.
   */
  public connect(): Promise<AgentConnectedMessage> {
    if (this.state === 'revoked') {
      return Promise.reject(new Error('Agent credentials have been revoked. Cannot connect.'));
    }

    this.isIntentionallyClosed = false;
    this.state = 'connecting';

    return new Promise((resolve, reject) => {
      let isResolved = false;

      try {
        this.ws = new WebSocket(this.wsUrl);
      } catch (err: any) {
        this.state = 'idle';
        return reject(err);
      }

      const connectionTimeout = setTimeout(() => {
        if (!isResolved) {
          isResolved = true;
          this.logger.error('Connection timed out waiting for server response.');
          this.ws?.terminate();
          reject(new Error('Connection timed out.'));
        }
      }, 15000);

      this.ws.on('open', () => {
        this.logger.info(`WebSocket transport opened to ${this.wsUrl}. Sending agent.hello...`);
        this.sendHello();
      });

      this.ws.on('message', (raw: Buffer | string) => {
        try {
          const msg = JSON.parse(raw.toString()) as AgentProtocolMessage;
          this.handleIncomingMessage(msg, (connected) => {
            if (!isResolved) {
              isResolved = true;
              clearTimeout(connectionTimeout);
              resolve(connected);
            }
          });
        } catch (err: any) {
          this.logger.error('Failed to parse incoming WebSocket message:', err.message);
        }
      });

      this.ws.on('close', (code, reasonBuf) => {
        clearTimeout(connectionTimeout);
        const reason = reasonBuf.toString();
        this.handleClose(code, reason);
        if (!isResolved) {
          isResolved = true;
          reject(new Error(`WebSocket closed during handshake (code: ${code}, reason: ${reason})`));
        }
      });

      this.ws.on('error', (err) => {
        this.logger.error('WebSocket transport error:', err.message);
        if (this.options.onError) {
          this.options.onError(err);
        }
      });
    });
  }

  /**
   * Sends the agent.hello greeting to identify and authenticate this agent.
   */
  private sendHello(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    const helloPayload = {
      type: 'agent.hello' as const,
      version: '1.0' as const,
      agentId: this.agentId,
      token: this.token,
      agentVersion: this.version,
      platform: this.platform,
      arch: this.arch,
      timestamp: Date.now(),
    };

    this.ws.send(JSON.stringify(helloPayload));
  }

  /**
   * Handles incoming protocol messages.
   */
  private handleIncomingMessage(
    msg: AgentProtocolMessage,
    onConnectedFirstTime: (connected: AgentConnectedMessage) => void,
  ): void {
    switch (msg.type) {
      case 'agent.connected': {
        const connectedMsg = msg as AgentConnectedMessage;
        this.state = 'connected';
        this.reconnectAttempt = 0;
        this.connectionId = connectedMsg.connectionId;
        this.activeHeartbeatIntervalMs = connectedMsg.heartbeatIntervalMs || 10000;
        this.logger.info(
          `Successfully connected & authenticated with Luxray Cloud! Connection ID: ${connectedMsg.connectionId}`,
        );

        this.startHeartbeatLoop();
        onConnectedFirstTime(connectedMsg);

        if (this.options.onConnected) {
          this.options.onConnected(connectedMsg);
        }
        break;
      }

      case 'agent.heartbeat.ack': {
        const ackMsg = msg as AgentHeartbeatAckMessage;
        this.logger.debug(`Heartbeat acknowledged by server (ack: ${ackMsg.timestamp})`);
        if (this.options.onHeartbeatAck) {
          this.options.onHeartbeatAck(ackMsg);
        }
        break;
      }

      case 'agent.revoked': {
        const revokedMsg = msg as AgentRevokedMessage;
        this.state = 'revoked';
        this.isIntentionallyClosed = true;
        this.logger.error(`CRITICAL: Agent credentials have been revoked. Reason: ${revokedMsg.reason}`);
        this.stopHeartbeatLoop();
        if (this.options.onRevoked) {
          this.options.onRevoked(revokedMsg);
        }
        this.ws?.close(4401, 'Agent Revoked');
        break;
      }

      case 'agent.error': {
        const errMsg = msg as AgentErrorMessage;
        this.logger.error(`Server error [${errMsg.code}]: ${errMsg.message}`);
        if (errMsg.fatal) {
          this.logger.error('Fatal server error encountered. Closing connection.');
          this.ws?.close(4000, errMsg.message);
        }
        break;
      }

      case 'task.offer':
      case 'task.cancel':
      case 'task.pause':
      case 'task.renewed':
      case 'task.nack': {
        const handler = this.taskMessageHandler ?? this.options.onTaskMessage;
        if (!handler) {
          // Without a runtime there is nothing to execute. Naming the frame is
          // enough: a reconnect replays pending offers from PostgreSQL. This is
          // debug, not warn: a late renewal response during shutdown is normal.
          this.logger.debug(`Received ${msg.type} but no task handler is installed; ignoring it.`);
          break;
        }
        try {
          handler(msg);
        } catch (err: any) {
          this.logger.error(`Task handler failed for ${msg.type}:`, err.message);
        }
        break;
      }

      default:
        this.logger.debug('Unhandled message type:', (msg as any).type);
    }
  }

  /**
   * Starts periodic heartbeat transmission.
   */
  private startHeartbeatLoop(): void {
    this.stopHeartbeatLoop();
    this.heartbeatTimer = setInterval(() => {
      this.sendHeartbeat();
    }, this.activeHeartbeatIntervalMs);
  }

  private stopHeartbeatLoop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /**
   * Transmits heartbeat metrics to the cloud.
   */
  private sendHeartbeat(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    const memoryMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
    const uptime = Math.round(process.uptime());

    const heartbeatPayload = {
      type: 'agent.heartbeat' as const,
      version: '1.0' as const,
      agentId: this.agentId,
      memoryUsageMb: memoryMb,
      uptimeSeconds: uptime,
      timestamp: Date.now(),
    };

    try {
      this.ws.send(JSON.stringify(heartbeatPayload));
      this.logger.debug(`Heartbeat sent: memory=${memoryMb}MB, uptime=${uptime}s`);
    } catch (err: any) {
      this.logger.warn('Failed to transmit heartbeat:', err.message);
    }
  }

  /**
   * Handles WebSocket closure and schedules reconnection if appropriate.
   */
  private handleClose(code: number, reason: string): void {
    this.stopHeartbeatLoop();
    this.connectionId = null;

    if (this.options.onDisconnect) {
      this.options.onDisconnect(code, reason);
    }

    if (code === 4401 || this.state === 'revoked') {
      this.state = 'revoked';
      this.logger.error('Connection closed: Agent credentials revoked. Will NOT reconnect.');
      return;
    }

    if (this.isIntentionallyClosed) {
      this.state = 'stopped';
      this.logger.info('Agent stopped gracefully.');
      return;
    }

    if (code === 4009) {
      this.logger.warn('Another instance of this agent connected elsewhere. Backing off.');
    }

    if (!this.autoReconnect) {
      this.state = 'idle';
      this.logger.info(`Connection closed (code: ${code}, reason: ${reason}). Auto-reconnect is disabled.`);
      return;
    }

    this.scheduleReconnect();
  }

  /**
   * Exponential backoff with random jitter for reconnects.
   */
  private scheduleReconnect(): void {
    this.state = 'reconnecting';
    this.reconnectAttempt++;

    // Backoff formula: initialBackoffMs * 1.5^(attempt - 1) + jitter (0 - 1000ms)
    const exponential = this.initialBackoffMs * Math.pow(1.5, Math.min(this.reconnectAttempt, 10));
    const jitter = Math.floor(Math.random() * 1000);
    const delay = Math.min(exponential + jitter, this.maxBackoffMs);

    this.logger.warn(
      `Connection lost. Reconnecting in ${(delay / 1000).toFixed(1)}s (attempt ${this.reconnectAttempt})...`,
    );

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }

    this.reconnectTimer = setTimeout(async () => {
      try {
        await this.connect();
      } catch (err: any) {
        this.logger.warn('Reconnect attempt failed:', err.message);
        // The close event will trigger the next reconnect attempt
      }
    }, delay);
  }

  /**
   * Gracefully stops the agent connection and notifies cloud.
   *
   * Resolves once the socket has actually closed, not when closing was
   * requested. A job's terminal frame (a completion or a failure) may still be
   * in the send buffer, and the peer processes frames in order: waiting for the
   * close handshake means the report was delivered before this process exits
   * and claims the run ended.
   */
  public async disconnect(timeoutMs = 1_000): Promise<void> {
    this.isIntentionallyClosed = true;
    this.state = 'stopped';

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.stopHeartbeatLoop();

    const ws = this.ws;
    this.ws = null;
    if (!ws) return;

    // Send a graceful goodbye status before closing if socket is open
    if (ws.readyState === WebSocket.OPEN) {
      const goodbyePayload: AgentStatusMessage = {
        type: 'agent.status',
        version: '1.0',
        agentId: this.agentId,
        status: 'DISCONNECTED',
        timestamp: Date.now(),
      };
      try {
        ws.send(JSON.stringify(goodbyePayload));
      } catch {}
    }

    if (ws.readyState === WebSocket.CLOSED) return;

    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();

      ws.once('close', () => {
        clearTimeout(timer);
        resolve();
      });

      try {
        ws.close(1000, 'Agent Stopped Manually');
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }
}
