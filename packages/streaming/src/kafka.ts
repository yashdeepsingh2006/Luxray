import { Kafka, logLevel, type Consumer, type Producer, type SASLOptions } from 'kafkajs';
import type { StreamConfig } from './config.js';
import { unavailableError } from './config.js';
import { StreamProtocolError, StreamUnavailableError } from './errors.js';
export interface StreamLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  debug: (...args: unknown[]) => void;
}

/** One record as consumers receive it. */
export interface StreamMessage {
  readonly key: string | null;
  readonly value: string;
}

export interface StreamPublisher {
  connect(): Promise<void>;
  publish(topic: string, key: string, value: string): Promise<void>;
  /** Resolves once every accepted record has been acknowledged by the broker. */
  flush(): Promise<void>;
  disconnect(): Promise<void>;
  readonly publishedCount: number;
  readonly failedCount: number;
}

export interface StreamSubscriber {
  connect(): Promise<void>;
  /**
   * Subscribes to `topics` and starts consuming. The handler is awaited, so a
   * throw leaves the offset uncommitted and the record is redelivered: every
   * handler must therefore be idempotent (the task service already is).
   */
  subscribe(
    topics: readonly string[],
    handler: (message: StreamMessage) => Promise<void>,
  ): Promise<void>;
  disconnect(): Promise<void>;
  readonly handledCount: number;
  readonly skippedCount: number;
}

function saslOptions(config: StreamConfig): SASLOptions | undefined {
  if (!config.sasl) return undefined;
  return {
    mechanism: config.sasl.mechanism,
    username: config.sasl.username,
    password: config.sasl.password,
  };
}

function createKafka(config: StreamConfig): Kafka {
  return new Kafka({
    clientId: config.clientId,
    brokers: [...config.brokers],
    ssl: config.ssl || undefined,
    sasl: saslOptions(config),
    connectionTimeout: config.connectionTimeoutMs,
    retry: { retries: config.retryCount, initialRetryTime: 300 },
    logLevel: logLevel.ERROR,
  });
}

/**
 * Creates the stream topics if the broker does not have them yet.
 *
 * Subscribing to a missing topic would make metadata refresh race the broker's
 * auto-creation, which surfaces as a transient `REPLICA_NOT_AVAILABLE` and
 * aborts startup. Creating the topics first, and waiting for their leaders, makes
 * the first subscribe deterministic on a fresh broker. Existing topics are left
 * untouched, including their partition count.
 *
 * Existing topics are filtered out before the create call: asking the broker to
 * create a topic that already exists is answered with a per-topic error, which
 * kafkajs reports at ERROR level. That noise on every restart trains operators
 * to ignore the stream logs, so the check is done here instead.
 */
export async function ensureTopics(
  config: StreamConfig,
  topics: readonly string[],
  logger?: StreamLogger,
): Promise<void> {
  const admin = createKafka(config).admin();
  try {
    await admin.connect();
  } catch (error) {
    await admin.disconnect().catch(() => {});
    throw unavailableError(config, error);
  }

  try {
    const existing = new Set(await admin.listTopics());
    const missing = topics.filter((topic) => !existing.has(topic));
    if (missing.length === 0) return;

    const partitions = config.topicPartitions ?? 3;
    const replicationFactor = config.replicationFactor ?? 1;
    await admin.createTopics({
      topics: missing.map((topic) => ({
        topic,
        numPartitions: partitions,
        replicationFactor,
      })),
      waitForLeaders: true,
    });
    logger?.info(
      `Created stream topics: ${missing.join(', ')} ` +
        `(${partitions} partition(s), replication ${replicationFactor}).`,
    );
  } catch (error) {
    throw new StreamUnavailableError(
      `Could not create the stream topics (${topics.join(', ')}): ${(error as Error).message}`,
      config.brokers,
      error,
    );
  } finally {
    await admin.disconnect().catch(() => {});
  }
}

/**
 * Ordered, at-least-once producer.
 *
 * Sends are chained rather than fired in parallel so the broker sees one
 * agent's frames in the order they were produced. `acks: -1` means the promise
 * resolves only after every in-sync replica has the record, which is what makes
 * `flush()` a real guarantee before the process exits.
 */
export class KafkaPublisher implements StreamPublisher {
  private producer: Producer | null = null;
  private tail: Promise<void> = Promise.resolve();
  private sent = 0;
  private failed = 0;

  constructor(
    private readonly config: StreamConfig,
    private readonly logger?: StreamLogger,
  ) {}

  public get publishedCount(): number {
    return this.sent;
  }

  public get failedCount(): number {
    return this.failed;
  }

  public async connect(): Promise<void> {
    if (this.producer) return;
    const kafka = createKafka(this.config);
    try {
      const producer = kafka.producer({ allowAutoTopicCreation: true, idempotent: true });
      await producer.connect();
      this.producer = producer;
    } catch (error) {
      throw unavailableError(this.config, error);
    }
    this.logger?.debug(`Kafka producer connected to ${this.config.brokers.join(', ')}.`);
  }

  public publish(topic: string, key: string, value: string): Promise<void> {
    const producer = this.producer;
    if (!producer) {
      return Promise.reject(
        new StreamUnavailableError(
          'The Kafka producer is not connected.',
          this.config.brokers,
        ),
      );
    }

    const send = this.tail.then(() =>
      producer.send({ topic, acks: -1, messages: [{ key, value }] }),
    );
    const settled = send.then(
      () => {
        this.sent += 1;
      },
      (error: unknown) => {
        this.failed += 1;
        this.logger?.error(
          `Could not publish to ${topic}: ${(error as Error).message}`,
        );
        throw error;
      },
    );
    // The chain must survive a failed send, or one broker hiccup would stall
    // every later record.
    this.tail = settled.catch(() => {});
    return settled;
  }

  public async flush(): Promise<void> {
    await this.tail;
  }

  public async disconnect(): Promise<void> {
    const producer = this.producer;
    this.producer = null;
    if (!producer) return;
    await this.tail.catch(() => {});
    await producer.disconnect().catch(() => {});
  }
}

/**
 * Consumer for one group.
 *
 * A poison record (bad envelope) is logged and skipped; anything else throws, so
 * the offset stays put and the record is retried. That is the only split where
 * at-least-once is safe: malformed input can never become authority, and valid
 * input is idempotent downstream.
 */
export class KafkaSubscriber implements StreamSubscriber {
  private consumer: Consumer | null = null;
  private started = false;
  private handled = 0;
  private skipped = 0;

  constructor(
    private readonly config: StreamConfig,
    private readonly groupId: string,
    private readonly options?: {
      readonly fromBeginning?: boolean;
      readonly logger?: StreamLogger;
    },
  ) {}

  public get handledCount(): number {
    return this.handled;
  }

  public get skippedCount(): number {
    return this.skipped;
  }

  public async connect(): Promise<void> {
    if (this.consumer) return;
    const kafka = createKafka(this.config);
    const consumer = kafka.consumer({
      groupId: this.groupId,
      sessionTimeout: 30_000,
      heartbeatInterval: 3_000,
    });
    try {
      await consumer.connect();
    } catch (error) {
      await consumer.disconnect().catch(() => {});
      throw unavailableError(this.config, error);
    }
    this.consumer = consumer;
    this.options?.logger?.debug(
      `Kafka consumer ${this.groupId} connected to ${this.config.brokers.join(', ')}.`,
    );
  }

  public async subscribe(
    topics: readonly string[],
    handler: (message: StreamMessage) => Promise<void>,
  ): Promise<void> {
    const consumer = this.consumer;
    if (!consumer) {
      throw new StreamUnavailableError(
        `Kafka consumer ${this.groupId} is not connected.`,
        this.config.brokers,
      );
    }
    if (this.started) {
      throw new Error(`Kafka consumer ${this.groupId} is already running.`);
    }

    const fromBeginning = this.options?.fromBeginning ?? false;
    for (const topic of topics) {
      await consumer.subscribe({ topic, fromBeginning });
    }

    await consumer.run({
      autoCommit: true,
      partitionsConsumedConcurrently: 1,
      eachMessage: async ({ topic, message }) => {
        if (!message.value) return;
        try {
          await handler({
            key: message.key ? message.key.toString() : null,
            value: message.value.toString(),
          });
          this.handled += 1;
        } catch (error) {
          if (error instanceof StreamProtocolError) {
            this.skipped += 1;
            this.options?.logger?.warn(
              `Skipping a malformed record on ${topic}: ${error.message}`,
            );
            return;
          }
          throw error;
        }
      },
    });
    this.started = true;
  }

  public async disconnect(): Promise<void> {
    const consumer = this.consumer;
    this.consumer = null;
    this.started = false;
    if (!consumer) return;
    await consumer.disconnect().catch(() => {});
  }
}
