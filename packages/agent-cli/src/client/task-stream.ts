import type {
  AgentTaskCancelMessage,
  AgentTaskClientMessage,
  AgentTaskNackMessage,
  AgentTaskOfferMessage,
  AgentTaskPauseMessage,
  AgentTaskRenewedMessage,
  AgentTaskServerMessage,
  CrawlPageResult,
  StreamEnvelope,
} from '@luxray/shared';
import {
  KafkaPublisher,
  KafkaSubscriber,
  STREAM_TOPICS,
  agentConsumerGroup,
  decodeEnvelope,
  encodeEnvelope,
  ensureTopics,
  type StreamConfig,
  type StreamMessage,
  type StreamPublisher,
  type StreamSubscriber,
} from '@luxray/streaming';

export interface TaskStreamLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  debug: (...args: unknown[]) => void;
}

/**
 * Receives the commands addressed to this agent.
 *
 * Handlers are synchronous by design: the executor's decisions (ack, run, stop)
 * are decisions about local state, and a Kafka handler that awaits a long job
 * would stall the partition behind it.
 */
export interface TaskStreamHandlers {
  readonly onOffer: (message: AgentTaskOfferMessage) => void;
  readonly onCancel: (message: AgentTaskCancelMessage) => void;
  readonly onPause: (message: AgentTaskPauseMessage) => void;
  readonly onRenewed: (message: AgentTaskRenewedMessage) => void;
  readonly onNack: (message: AgentTaskNackMessage) => void;
}

export interface TaskStreamOptions {
  readonly config: StreamConfig;
  readonly agentId: string;
  readonly workspaceId: string;
  readonly handlers: TaskStreamHandlers;
  readonly logger?: TaskStreamLogger;
  /** Injected in tests so the stream can be exercised without a broker. */
  readonly publisher?: StreamPublisher;
  readonly subscriber?: StreamSubscriber;
  /** Injected in tests; the default creates the topics on the real broker. */
  readonly ensureTopics?: (config: StreamConfig) => Promise<void>;
}

/**
 * The transport contract shared by the Kafka stream and the agent socket.
 *
 * The executor only needs "send a report", "send a page" and "who receives
 * commands", so both transports are interchangeable here. Implementations
 * return false instead of throwing when the transport is not open: the
 * executor already treats that as a transient gap and lets the lease expire.
 */
export interface TaskTransport {
  readonly isConnected: boolean;
  readonly publishedCount: number;
  connect(): Promise<void>;
  report(message: AgentTaskClientMessage): boolean;
  publishPage(page: CrawlPageResult): boolean;
  flush(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Routes one command to the handlers the executor installed.
 *
 * Shared by both transports so a new command type cannot be wired into one
 * path and forgotten in the other.
 */
export function dispatchTaskCommand(
  handlers: TaskStreamHandlers,
  payload: AgentTaskServerMessage,
  logger: TaskStreamLogger,
): void {
  switch (payload.type) {
    case 'task.offer':
      handlers.onOffer(payload);
      return;
    case 'task.cancel':
      handlers.onCancel(payload);
      return;
    case 'task.pause':
      handlers.onPause(payload);
      return;
    case 'task.renewed':
      handlers.onRenewed(payload);
      return;
    case 'task.nack':
      handlers.onNack(payload);
      return;
    default: {
      // A newer server may send a command this build does not know. Retrying
      // it can never succeed, so it is logged and dropped. The durable task
      // row is unaffected; the lease sweep is the backstop.
      const unknown = payload as { type?: unknown };
      logger.warn(`Ignoring an unknown task command: ${String(unknown.type)}.`);
      return;
    }
  }
}

/**
 * The agent's side of the Kafka transport.
 *
 * Reports and page results leave through the publisher; commands arrive on a
 * consumer group private to this agent. The group is what makes an offer
 * durable: a command produced while the agent is offline is still there when it
 * reconnects, whereas the old socket could only replay what the control plane
 * remembered to resend.
 */
export class TaskStream implements TaskTransport {
  private readonly publisher: StreamPublisher;
  private readonly subscriber: StreamSubscriber;
  private readonly handlers: TaskStreamHandlers;
  private readonly logger: TaskStreamLogger;
  private readonly prepareTopics: (config: StreamConfig) => Promise<void>;
  private connected = false;

  constructor(private readonly options: TaskStreamOptions) {
    this.publisher =
      options.publisher ?? new KafkaPublisher(options.config, options.logger);
    this.subscriber =
      options.subscriber ??
      new KafkaSubscriber(options.config, agentConsumerGroup(options.agentId), {
        fromBeginning: true,
        logger: options.logger,
      });
    this.handlers = options.handlers;
    this.prepareTopics =
      options.ensureTopics ??
      ((config) =>
        ensureTopics(config, [
          STREAM_TOPICS.commands,
          STREAM_TOPICS.reports,
          STREAM_TOPICS.results,
        ]));
    this.logger = options.logger ?? {
      info: () => {},
      warn: (...args: unknown[]) => console.warn(...args),
      error: (...args: unknown[]) => console.error(...args),
      debug: () => {},
    };
  }

  public get isConnected(): boolean {
    return this.connected;
  }

  public get publishedCount(): number {
    return this.publisher.publishedCount;
  }

  /**
   * Connects both sides before anything is produced.
   *
   * The subscriber connects first in spirit as well as in order: a command
   * published between "agent is online" and "agent is consuming" would still be
   * delivered later, but a producer that is not connected silently rejects
   * every report it is handed.
   */
  public async connect(): Promise<void> {
    if (this.connected) return;
    await this.subscriber.connect();
    try {
      await this.publisher.connect();
      // A fresh broker has no topics; creating them before subscribing avoids
      // the metadata race that would otherwise look like an unavailable broker.
      await this.prepareTopics(this.options.config);
      await this.subscriber.subscribe([STREAM_TOPICS.commands], (message) =>
        this.receive(message),
      );
    } catch (error) {
      await this.subscriber.disconnect().catch(() => {});
      await this.publisher.disconnect().catch(() => {});
      throw error;
    }
    this.connected = true;
  }

  /**
   * Publishes one execution report.
   *
   * Returns false when the stream is not connected, which the executor already
   * treats as a transient gap. A publish failure after acceptance is logged,
   * not thrown: the lease will expire and the control plane will reclaim the
   * task, which is the same outcome as a socket write that never arrived.
   */
  public report(message: AgentTaskClientMessage): boolean {
    if (!this.connected) return false;

    const envelope: StreamEnvelope<AgentTaskClientMessage> = {
      envelope: 1,
      kind: 'report',
      agentId: this.options.agentId,
      workspaceId: this.options.workspaceId,
      sentAt: Date.now(),
      payload: message,
    };

    // Keyed by task: one task's ack/progress/complete stay in order even when
    // several jobs on this agent publish at once.
    void this.publisher
      .publish(STREAM_TOPICS.reports, message.taskId, encodeEnvelope(envelope))
      .catch((error: unknown) => {
        this.logger.error(
          `Could not publish ${message.type} for task ${message.taskId}: ${(error as Error).message}`,
        );
      });
    return true;
  }

  /**
   * Streams one observed page while the crawl is still running.
   *
   * Pages share the topic with reports and are keyed by task, so the completion
   * that follows them lands in the same partition and can never overtake them.
   */
  public publishPage(page: CrawlPageResult): boolean {
    if (!this.connected) return false;

    const envelope: StreamEnvelope<CrawlPageResult> = {
      envelope: 1,
      kind: 'result',
      agentId: this.options.agentId,
      workspaceId: this.options.workspaceId,
      sentAt: Date.now(),
      payload: page,
    };

    void this.publisher
      .publish(STREAM_TOPICS.reports, page.taskId, encodeEnvelope(envelope))
      .catch((error: unknown) => {
        this.logger.warn(
          `Could not publish page ${page.sequence} of task ${page.taskId}: ${(error as Error).message}`,
        );
      });
    return true;
  }

  /** Waits until every accepted record was acknowledged by the broker. */
  public async flush(): Promise<void> {
    await this.publisher.flush();
  }

  public async close(): Promise<void> {
    if (!this.connected) {
      await this.publisher.disconnect().catch(() => {});
      await this.subscriber.disconnect().catch(() => {});
      return;
    }
    this.connected = false;
    // Flush before disconnecting, or a completion queued during shutdown is
    // dropped and the task sits RUNNING until its lease expires.
    await this.flush().catch((error: unknown) => {
      this.logger.error(`Could not flush the task stream: ${(error as Error).message}`);
    });
    await this.subscriber.disconnect();
    await this.publisher.disconnect();
  }

  private async receive(message: StreamMessage): Promise<void> {
    const envelope = decodeEnvelope<AgentTaskServerMessage>(message.value, 'task');

    // The group is private to this agent, so a foreign envelope means a
    // misconfigured producer, not a message for us. Ignoring it is safer than
    // executing a task this agent was never assigned.
    if (envelope.agentId !== this.options.agentId) {
      this.logger.warn(
        `Ignoring a ${envelope.payload.type} record addressed to agent ${envelope.agentId}.`,
      );
      return;
    }

    const payload = envelope.payload;
    dispatchTaskCommand(this.handlers, payload, this.logger);
  }
}
