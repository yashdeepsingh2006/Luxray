import type {
  AgentTaskClientMessage,
  AgentTaskServerMessage,
  CrawlPageResult,
} from '@luxray/shared';
import type { AgentClient } from './agent-client.js';
import {
  dispatchTaskCommand,
  type TaskStreamHandlers,
  type TaskStreamLogger,
  type TaskTransport,
} from './task-stream.js';

export interface SocketTaskStreamOptions {
  /** The authenticated agent socket. It must be connected before `connect()`. */
  readonly client: AgentClient;
  readonly handlers: TaskStreamHandlers;
  readonly logger?: TaskStreamLogger;
}

/**
 * Task transport over the authenticated agent WebSocket.
 *
 * This is the zero-configuration path: the same socket that authenticates the
 * device with its agent token also carries task commands and reports, so a
 * machine never needs broker credentials. Node preserves WebSocket frame order
 * per connection, which means a completion can never overtake the pages it
 * describes.
 *
 * The transport deliberately does not own the client's lifecycle. The CLI
 * connects the client so it can report a gateway failure before any task
 * exists, and closes it after the transport has flushed.
 */
export class SocketTaskStream implements TaskTransport {
  private readonly client: AgentClient;
  private readonly handlers: TaskStreamHandlers;
  private readonly logger: TaskStreamLogger;
  private connected = false;
  private accepted = 0;

  constructor(options: SocketTaskStreamOptions) {
    this.client = options.client;
    this.handlers = options.handlers;
    this.logger = options.logger ?? {
      info: () => {},
      warn: (...args: unknown[]) => console.warn(...args),
      error: (...args: unknown[]) => console.error(...args),
      debug: () => {},
    };
  }

  public get isConnected(): boolean {
    return this.connected && this.client.isConnected();
  }

  public get publishedCount(): number {
    return this.accepted;
  }

  /**
   * Attaches command handling to the already-authenticated socket.
   *
   * Installing the handler before checking the connection also means a pending
   * offer replayed on reconnect lands in the executor rather than being logged
   * as unhandled.
   */
  public async connect(): Promise<void> {
    if (this.connected) return;

    this.client.setTaskMessageHandler((message) => this.receive(message));
    if (!this.client.isConnected()) {
      this.client.setTaskMessageHandler(null);
      throw new Error(
        'The agent socket is not connected. Connect the agent client before starting the socket task transport.',
      );
    }

    this.connected = true;
  }

  /**
   * Sends one execution report over the socket.
   *
   * The return value has the same meaning as the Kafka transport's: false says
   * the frame did not leave the process, and the executor must not claim the
   * task completed.
   */
  public report(message: AgentTaskClientMessage): boolean {
    if (!this.connected) return false;
    if (!this.client.sendTaskMessage(message)) return false;
    this.accepted++;
    return true;
  }

  /** Streams one observed page over the socket, in order with reports. */
  public publishPage(page: CrawlPageResult): boolean {
    if (!this.connected) return false;
    if (!this.client.sendTaskPage(page)) return false;
    this.accepted++;
    return true;
  }

  /**
   * Waits for every frame already accepted by `ws.send()` to reach the socket.
   *
   * WebSocket sends are queued synchronously by `ws`, but a large completion
   * frame can sit in its sender when the socket applies backpressure. The
   * close handshake must not overtake it, or the control plane keeps the task
   * RUNNING until the lease expires.
   */
  public async flush(): Promise<void> {
    await this.client.flushOutput();
  }

  public async close(): Promise<void> {
    await this.flush();
    this.connected = false;
    this.client.setTaskMessageHandler(null);
  }

  private receive(message: AgentTaskServerMessage): void {
    dispatchTaskCommand(this.handlers, message, this.logger);
  }
}
