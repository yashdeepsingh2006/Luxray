import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type {
  AgentTaskClientMessage,
  AgentTaskServerMessage,
  CrawlPageResult,
  StreamEnvelope,
  TaskStreamEvent,
} from '@luxray/shared';
import {
  API_REPORTS_GROUP,
  BrokerPublisher,
  BrokerSubscriber,
  STREAM_TOPIC_LIST,
  STREAM_TOPICS,
  decodeEnvelope,
  encodeEnvelope,
  ensureTopics,
  type StreamPublisher,
  type StreamSubscriber,
} from '@luxray/streaming';
import { CONFIG, type AppConfig } from '../../config/app-config';
import type { StreamHandlers, StreamTransport } from './stream-transport';

/**
 * Event-broker side of the control plane.
 *
 * It is a transport, not an authority. Every message either describes a change
 * the task service will make (and re-validate against the leased row) or a
 * mirror of one it already made. Nothing here decides whether work may run.
 */
@Injectable()
export class StreamBridge implements StreamTransport, OnModuleDestroy {
  private readonly logger = new Logger(StreamBridge.name);
  private publisher: StreamPublisher | null = null;
  private reportSubscriber: StreamSubscriber | null = null;
  private consuming = false;

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  public get isConsuming(): boolean {
    return this.consuming;
  }

  /**
   * Connects the producer and starts the consumer.
   *
   * Throws when the broker is unreachable: a control plane that silently keeps
   * running without its transport would accept work no agent can ever see.
   */
  public async start(handlers: StreamHandlers): Promise<void> {
    if (this.consuming) {
      throw new Error('The stream bridge is already consuming.');
    }

    const streamConfig = this.config.stream;
    const logger = {
      info: (message: string) => this.logger.log(message),
      warn: (message: string) => this.logger.warn(message),
      error: (message: string) => this.logger.error(message),
      debug: (message: string) => this.logger.debug(message),
    };

    const publisher = new BrokerPublisher(streamConfig, logger);
    // One consumer for one topic. Pages and completions share the topic log,
    // so a single subscription is also what guarantees a page written before
    // its report is applied before it.
    const reports = new BrokerSubscriber(streamConfig, API_REPORTS_GROUP, {
      logger,
    });

    try {
      // Topics first: subscribing to a topic the broker has not created yet
      // would fail the first poll and abort startup.
      await ensureTopics(streamConfig, STREAM_TOPIC_LIST, logger);
      await publisher.connect();
      await reports.connect();

      await reports.subscribe([STREAM_TOPICS.reports], async (message) => {
        const envelope = decodeEnvelope<
          AgentTaskClientMessage | CrawlPageResult
        >(message.value, ['report', 'result']);
        // The topic carries two kinds; only the envelope says which one. Agent
        // commands keep the `report` kind so older records stay readable.
        if (envelope.kind === 'result') {
          await handlers.onResult(envelope as StreamEnvelope<CrawlPageResult>);
          return;
        }
        await handlers.onReport(
          envelope as StreamEnvelope<AgentTaskClientMessage>,
        );
      });
    } catch (error) {
      await Promise.allSettled([publisher.disconnect(), reports.disconnect()]);
      throw error;
    }

    this.publisher = publisher;
    this.reportSubscriber = reports;
    this.consuming = true;
    this.logger.log(
      `Stream transport ready on ${streamConfig.url} ` +
        `(topics: ${STREAM_TOPIC_LIST.join(', ')}).`,
    );
  }

  /** Server to agent frame: offers, control, renewals, nacks. */
  public async publishCommand(
    agentId: string,
    workspaceId: string,
    message: AgentTaskServerMessage,
  ): Promise<void> {
    const envelope: StreamEnvelope<AgentTaskServerMessage> = {
      envelope: 1,
      kind: 'task',
      agentId,
      workspaceId,
      sentAt: Date.now(),
      payload: message,
    };
    await this.publish(
      STREAM_TOPICS.commands,
      agentId,
      encodeEnvelope(envelope),
    );
  }

  /**
   * Mirror of a stored page for consumers outside this API.
   *
   * Published only after PostgreSQL accepted the page, so the mirror never
   * announces an observation the control plane failed to persist. The original
   * envelope is reused so the record keeps its producer identity and timestamp.
   */
  public async publishResult(
    envelope: StreamEnvelope<CrawlPageResult>,
  ): Promise<void> {
    await this.publish(
      STREAM_TOPICS.results,
      envelope.payload.taskId,
      encodeEnvelope(envelope),
    );
  }

  /** Mirror of a durable lifecycle change, for consumers outside this API. */
  public async publishEvent(event: TaskStreamEvent): Promise<void> {
    const envelope: StreamEnvelope<TaskStreamEvent> = {
      envelope: 1,
      kind: 'event',
      agentId: event.agentId,
      workspaceId: event.workspaceId,
      sentAt: Date.now(),
      payload: event,
    };
    await this.publish(
      STREAM_TOPICS.events,
      event.taskId,
      encodeEnvelope(envelope),
    );
  }

  private async publish(
    topic: string,
    key: string,
    value: string,
  ): Promise<void> {
    const publisher = this.publisher;
    if (!publisher) {
      throw new Error(
        `The stream transport is not started; cannot publish to ${topic}.`,
      );
    }
    await publisher.publish(topic, key, value);
  }

  public async onModuleDestroy(): Promise<void> {
    const publisher = this.publisher;
    const reports = this.reportSubscriber;
    this.publisher = null;
    this.reportSubscriber = null;
    this.consuming = false;

    // Draining the producer first means a completion published just before
    // shutdown still reaches the broker.
    if (publisher) await publisher.flush().catch(() => {});
    await Promise.allSettled([
      publisher?.disconnect() ?? Promise.resolve(),
      reports?.disconnect() ?? Promise.resolve(),
    ]);
  }
}
