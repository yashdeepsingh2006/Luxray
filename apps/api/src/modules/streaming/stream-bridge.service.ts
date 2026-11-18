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
  API_RESULTS_GROUP,
  KafkaPublisher,
  KafkaSubscriber,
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
 * Kafka side of the control plane.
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
  private resultSubscriber: StreamSubscriber | null = null;
  private consuming = false;

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  public get isConsuming(): boolean {
    return this.consuming;
  }

  /**
   * Connects the producer and starts both consumers.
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

    const publisher = new KafkaPublisher(streamConfig, logger);
    const reports = new KafkaSubscriber(streamConfig, API_REPORTS_GROUP, { logger });
    const results = new KafkaSubscriber(streamConfig, API_RESULTS_GROUP, { logger });

    try {
      // Topics first: subscribing to a topic the broker has not created yet is
      // a transient metadata error that would otherwise abort startup.
      await ensureTopics(streamConfig, STREAM_TOPIC_LIST, logger);
      await publisher.connect();
      await reports.connect();
      await results.connect();

      await reports.subscribe([STREAM_TOPICS.reports], async (message) => {
        const envelope = decodeEnvelope<AgentTaskClientMessage>(message.value, 'report');
        await handlers.onReport(envelope);
      });
      await results.subscribe([STREAM_TOPICS.results], async (message) => {
        const envelope = decodeEnvelope<CrawlPageResult>(message.value, 'result');
        await handlers.onResult(envelope);
      });
    } catch (error) {
      await Promise.allSettled([publisher.disconnect(), reports.disconnect(), results.disconnect()]);
      throw error;
    }

    this.publisher = publisher;
    this.reportSubscriber = reports;
    this.resultSubscriber = results;
    this.consuming = true;
    this.logger.log(
      `Stream transport ready on ${streamConfig.brokers.join(', ')} ` +
        `(topics: ${STREAM_TOPICS.commands}, ${STREAM_TOPICS.reports}, ${STREAM_TOPICS.results}).`,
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
    await this.publish(STREAM_TOPICS.commands, agentId, encodeEnvelope(envelope));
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
    await this.publish(STREAM_TOPICS.events, event.taskId, encodeEnvelope(envelope));
  }

  private async publish(topic: string, key: string, value: string): Promise<void> {
    const publisher = this.publisher;
    if (!publisher) {
      throw new Error(`The stream transport is not started; cannot publish to ${topic}.`);
    }
    await publisher.publish(topic, key, value);
  }

  public async onModuleDestroy(): Promise<void> {
    const publisher = this.publisher;
    const reports = this.reportSubscriber;
    const results = this.resultSubscriber;
    this.publisher = null;
    this.reportSubscriber = null;
    this.resultSubscriber = null;
    this.consuming = false;

    // Draining the producer first means a completion published just before
    // shutdown still reaches the broker.
    if (publisher) await publisher.flush().catch(() => {});
    await Promise.allSettled([
      publisher?.disconnect() ?? Promise.resolve(),
      reports?.disconnect() ?? Promise.resolve(),
      results?.disconnect() ?? Promise.resolve(),
    ]);
  }
}
