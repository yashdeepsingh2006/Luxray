import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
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
   * throw leaves the record unacknowledged and it is redelivered: every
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

interface BrokerErrorBody {
  error?: {
    code?: unknown;
    message?: unknown;
  };
}

interface TopicInfo {
  name: string;
  log_start_offset: number;
  event_count: number;
  next_offset: number;
}

interface TopicList {
  topics: TopicInfo[];
}

interface BrokerEvent {
  event_id: string;
  topic: string;
  offset: number;
  timestamp: string;
  payload: unknown;
  metadata?: Record<string, unknown> | null;
}

interface PollResponse {
  events: BrokerEvent[];
  committed_offset?: number;
  lag?: number;
}

interface JoinResponse {
  session_token: string;
  ack_timeout_ms: number;
}

/** A non-2xx answer from the broker, with the structured error code kept. */
export class BrokerRequestError extends Error {
  public override readonly name = 'BrokerRequestError';

  constructor(
    public readonly status: number,
    public readonly code: string | null,
    message: string,
  ) {
    super(message);
  }
}

function isRetryable(error: unknown): boolean {
  if (error instanceof BrokerRequestError) {
    return error.status >= 500 || error.status === 429;
  }
  return error instanceof StreamUnavailableError;
}

async function withRetry<T>(
  config: StreamConfig,
  operation: () => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= config.retryCount || !isRetryable(error)) throw error;
      // 300ms, 600ms, 1.2s... A failed publish is not retried forever: the
      // caller's handler decides whether a later attempt still makes sense.
      await delay(300 * 2 ** attempt);
    }
  }
}

/**
 * One HTTP round trip to the broker.
 *
 * The API key is always a bearer header, never a query parameter: the broker
 * rejects keys in URLs and the key is a secret.
 */
async function request<T>(
  config: StreamConfig,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.apiKey}`,
    Accept: 'application/json',
  };

  let payload: string | undefined;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let response: Response;
  try {
    response = await fetch(`${config.url}${path}`, {
      method,
      headers,
      body: payload,
      signal: AbortSignal.timeout(config.connectionTimeoutMs),
    });
  } catch (error) {
    throw new StreamUnavailableError(
      `${method} ${path} to ${config.url} failed: ${(error as Error).message}`,
      [config.url],
      error,
    );
  }

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  if (!response.ok) {
    let code: string | null = null;
    let message = text.trim();
    try {
      const parsed = JSON.parse(text) as BrokerErrorBody;
      if (typeof parsed.error?.code === 'string') code = parsed.error.code;
      if (typeof parsed.error?.message === 'string') message = parsed.error.message;
    } catch {
      // A non-JSON error body is still a broker error; keep the text.
    }
    throw new BrokerRequestError(
      response.status,
      code,
      `${method} ${path} answered ${response.status}${code ? ` ${code}` : ''}: ${
        message || response.statusText
      }`,
    );
  }

  if (text.trim().length === 0) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new StreamProtocolError(
      `The broker answered ${method} ${path} with invalid JSON: ${(error as Error).message}`,
    );
  }
}

function topicPath(topic: string): string {
  return `/v1/topics/${encodeURIComponent(topic)}`;
}

function groupPath(group: string): string {
  return `/v1/consumer-groups/${encodeURIComponent(group)}`;
}

/**
 * Creates the stream topics the broker does not have yet.
 *
 * Listing first keeps a restart quiet: asking the broker to create an existing
 * topic answers with a per-topic error, and a control plane should not log an
 * error every time it starts. A create race is still harmless: `409` means
 * another process won and the topic now exists.
 */
export async function ensureTopics(
  config: StreamConfig,
  topics: readonly string[],
  logger?: StreamLogger,
): Promise<void> {
  let existing: Set<string>;
  try {
    const list = await withRetry(config, () =>
      request<TopicList>(config, 'GET', '/v1/topics'),
    );
    existing = new Set(list.topics.map((topic) => topic.name));
  } catch (error) {
    throw unavailableError(config, error);
  }

  const missing = topics.filter((topic) => !existing.has(topic));
  const created: string[] = [];

  for (const topic of missing) {
    try {
      await withRetry(config, () =>
        request<unknown>(config, 'POST', '/v1/topics', { name: topic }),
      );
      created.push(topic);
    } catch (error) {
      if (error instanceof BrokerRequestError && error.status === 409) continue;
      throw new StreamUnavailableError(
        `Could not create the stream topic "${topic}": ${(error as Error).message}`,
        [config.url],
        error,
      );
    }
  }

  if (created.length > 0) {
    logger?.info(`Created stream topics: ${created.join(', ')}.`);
  }
}

/**
 * Ordered, at-least-once producer.
 *
 * Sends are chained rather than fired in parallel so the broker sees one
 * agent's frames in the order they were produced. The broker assigns offsets
 * on receipt, so one outstanding request is also what keeps a task's page,
 * ack and completion in order.
 */
export class BrokerPublisher implements StreamPublisher {
  private connected = false;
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
    if (this.connected) return;
    try {
      // `/v1/topics` requires a valid active key, so this verifies both
      // reachability and authentication before any task traffic is accepted.
      await withRetry(this.config, () =>
        request<TopicList>(this.config, 'GET', '/v1/topics'),
      );
    } catch (error) {
      throw unavailableError(this.config, error);
    }
    this.connected = true;
    this.logger?.debug(`Event broker producer connected to ${this.config.url}.`);
  }

  public publish(topic: string, key: string, value: string): Promise<void> {
    if (!this.connected) {
      return Promise.reject(
        new StreamUnavailableError(
          'The event broker producer is not connected.',
          [this.config.url],
        ),
      );
    }

    // Send the envelope as a JSON object rather than as an escaped JSON
    // string: it keeps the broker payload readable for other consumers and
    // avoids adding an escaping layer to large completion reports. A value
    // that is not JSON is wrapped and tagged so the consumer can restore the
    // exact bytes.
    let payload: unknown;
    let encoding: 'string' | undefined;
    try {
      payload = JSON.parse(value);
    } catch {
      payload = { value };
      encoding = 'string';
    }
    const metadata: Record<string, unknown> = {
      source: this.config.clientId,
      key,
    };
    if (encoding) metadata['encoding'] = encoding;

    const send = this.tail.then(() =>
      withRetry(this.config, () =>
        request<BrokerEvent>(this.config, 'POST', `${topicPath(topic)}/events`, {
          payload,
          metadata,
        }),
      ),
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
    this.connected = false;
    await this.tail.catch(() => {});
  }
}

/**
 * Consumer-group subscriber.
 *
 * The broker hands each event to at most one member of a group and redelivers
 * it when the lease expires or the member leaves, so delivery is at-least-once.
 * A malformed record is skipped and acknowledged; anything else is left
 * unacknowledged and retried, because malformed input can never become
 * authority while valid input is idempotent downstream.
 */
export class BrokerSubscriber implements StreamSubscriber {
  private connected = false;
  private started = false;
  private running = false;
  private handled = 0;
  private skipped = 0;

  private topic: string | null = null;
  private fromBeginning = false;
  private sessionToken: string | null = null;
  private loop: Promise<void> | null = null;
  private readonly abort = new AbortController();
  private readonly consumerId: string;

  constructor(
    private readonly config: StreamConfig,
    private readonly groupId: string,
    private readonly options?: {
      readonly fromBeginning?: boolean;
      readonly logger?: StreamLogger;
      /** Overrides the generated stable-per-process member ID. */
      readonly consumerId?: string;
    },
  ) {
    const safeClientId = config.clientId.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80);
    this.consumerId =
      options?.consumerId ?? `${safeClientId}-${randomUUID()}`.slice(0, 128);
  }

  public get handledCount(): number {
    return this.handled;
  }

  public get skippedCount(): number {
    return this.skipped;
  }

  public async connect(): Promise<void> {
    if (this.connected) return;
    try {
      await withRetry(this.config, () =>
        request<TopicList>(this.config, 'GET', '/v1/topics'),
      );
    } catch (error) {
      throw unavailableError(this.config, error);
    }
    this.connected = true;
    this.options?.logger?.debug(
      `Event broker consumer ${this.groupId} connected to ${this.config.url}.`,
    );
  }

  public async subscribe(
    topics: readonly string[],
    handler: (message: StreamMessage) => Promise<void>,
  ): Promise<void> {
    if (!this.connected) {
      throw new StreamUnavailableError(
        `Event broker consumer ${this.groupId} is not connected.`,
        [this.config.url],
      );
    }
    if (this.started) {
      throw new Error(`Event broker consumer ${this.groupId} is already running.`);
    }
    if (topics.length !== 1) {
      throw new Error(
        `Consumer group ${this.groupId} needs exactly one topic (got ${topics.length}).`,
      );
    }

    this.topic = topics[0]!;
    this.fromBeginning = this.options?.fromBeginning ?? false;

    try {
      await this.ensureGroup(this.topic, this.fromBeginning);
      await this.join();
    } catch (error) {
      this.topic = null;
      throw error;
    }

    this.started = true;
    this.running = true;
    this.loop = this.consumeLoop(handler).catch((error: unknown) => {
      this.options?.logger?.error(
        `The ${this.groupId} consume loop stopped: ${(error as Error).message}`,
      );
    });
  }

  public async disconnect(): Promise<void> {
    this.running = false;
    this.abort.abort();

    const loop = this.loop;
    this.loop = null;
    if (loop) await loop.catch(() => {});

    await this.leave().catch(() => {});
    this.connected = false;
    this.started = false;
    this.topic = null;
  }

  private async consumeLoop(
    handler: (message: StreamMessage) => Promise<void>,
  ): Promise<void> {
    while (this.running) {
      try {
        if (!this.sessionToken) await this.join();
        const batch = await request<PollResponse>(
          this.config,
          'POST',
          `${groupPath(this.groupId)}/poll`,
          {
            consumer_id: this.consumerId,
            session_token: this.sessionToken,
            max_events: this.config.pollBatchSize,
          },
        );

        if (batch.events.length === 0) {
          await this.sleep(this.config.pollIntervalMs);
          continue;
        }

        await this.processBatch(batch.events, handler);
      } catch (error) {
        if (!this.running) break;
        const recovered = await this.recover(error);
        if (!recovered) break;
      }
    }
  }

  private async processBatch(
    events: readonly BrokerEvent[],
    handler: (message: StreamMessage) => Promise<void>,
  ): Promise<void> {
    const acked: number[] = [];

    for (const event of events) {
      let message: StreamMessage;
      try {
        message = decodeEvent(event);
      } catch (error) {
        if (!(error instanceof StreamProtocolError)) throw error;
        this.skipped += 1;
        this.options?.logger?.warn(
          `Skipping a malformed record on ${event.topic} at offset ${event.offset}: ${error.message}`,
        );
        acked.push(event.offset);
        continue;
      }

      try {
        await handler(message);
      } catch (error) {
        if (error instanceof StreamProtocolError) {
          this.skipped += 1;
          this.options?.logger?.warn(
            `Skipping a malformed record on ${event.topic} at offset ${event.offset}: ${error.message}`,
          );
          acked.push(event.offset);
          continue;
        }
        // Keep the successfully handled prefix from being redelivered; the
        // failed event keeps its lease until it expires or the session is
        // released, and is then retried.
        if (acked.length > 0) await this.ack(acked).catch(() => {});
        throw error;
      }

      this.handled += 1;
      acked.push(event.offset);
    }

    if (acked.length > 0) await this.ack(acked);
  }

  private async ensureGroup(topic: string, fromBeginning: boolean): Promise<void> {
    const body: Record<string, unknown> = {
      name: this.groupId,
      topic,
      ack_timeout_ms: this.config.ackTimeoutMs,
    };

    if (!fromBeginning) {
      // A new group for a live consumer starts at the current tail, matching
      // `fromBeginning: false` on the Kafka consumer. An existing group keeps
      // its persisted committed offset.
      const info = await withRetry(this.config, () =>
        request<TopicInfo>(this.config, 'GET', topicPath(topic)),
      );
      body['start_offset'] = info.next_offset;
    }

    try {
      await withRetry(this.config, () =>
        request<unknown>(this.config, 'POST', '/v1/consumer-groups', body),
      );
    } catch (error) {
      if (error instanceof BrokerRequestError && error.status === 409) return;
      throw error;
    }
  }

  private async join(): Promise<void> {
    const joined = await withRetry(this.config, () =>
      request<JoinResponse>(this.config, 'POST', `${groupPath(this.groupId)}/join`, {
        consumer_id: this.consumerId,
      }),
    );
    this.sessionToken = joined.session_token;
  }

  private async ack(offsets: readonly number[]): Promise<void> {
    const token = this.sessionToken;
    if (!token) {
      throw new StreamUnavailableError(
        `Consumer group ${this.groupId} has no session to acknowledge with.`,
        [this.config.url],
      );
    }
    await withRetry(this.config, () =>
      request<unknown>(this.config, 'POST', `${groupPath(this.groupId)}/ack`, {
        consumer_id: this.consumerId,
        session_token: token,
        offsets: [...offsets],
      }),
    );
  }

  private async leave(): Promise<void> {
    const token = this.sessionToken;
    this.sessionToken = null;
    if (!token) return;
    await request<unknown>(this.config, 'POST', `${groupPath(this.groupId)}/leave`, {
      consumer_id: this.consumerId,
      session_token: token,
    });
  }

  /**
   * Decides whether the consumer can continue after one failed operation.
   *
   * A missing/replaced session is re-established, an expired lease is released
   * and re-joined, and a transient broker outage backs off. Authentication and
   * permission failures stop the loop: retrying them can never succeed.
   */
  private async recover(error: unknown): Promise<boolean> {
    if (!this.running) return false;
    const logger = this.options?.logger;

    if (error instanceof BrokerRequestError) {
      if (error.code === 'consumer_session_invalid') {
        logger?.warn(`Consumer session ${this.groupId} expired; rejoining.`);
        this.sessionToken = null;
        return this.rejoin();
      }
      if (error.code === 'consumer_group_not_found') {
        logger?.warn(`Consumer group ${this.groupId} is gone; recreating it.`);
        this.sessionToken = null;
        return this.recreateAndJoin();
      }
      if (error.code === 'offset_not_assigned') {
        // The lease expired while the handler was running. Releasing the
        // session puts the event back in the redelivery pool.
        logger?.warn(`Offsets for ${this.groupId} were reassigned; rejoining.`);
        return this.rejoin();
      }
      if (error.status === 401 || error.status === 403) {
        logger?.error(
          `The event broker rejected ${this.groupId}: ${error.message}. ` +
            'Check EVENT_BROKER_API_KEY and its topic permissions.',
        );
        return false;
      }
      if (error.status >= 500 || error.status === 429) {
        logger?.warn(`The event broker is unavailable; retrying: ${error.message}`);
        await this.sleep(this.config.pollIntervalMs);
        return this.running;
      }
      logger?.error(`Consumer ${this.groupId} stopped: ${error.message}`);
      return false;
    }

    if (error instanceof StreamUnavailableError) {
      logger?.warn(`The event broker is unavailable; retrying: ${error.message}`);
      await this.sleep(this.config.pollIntervalMs);
      return this.running;
    }

    // A handler failed for a reason other than a malformed record. Release the
    // lease and retry after a pause; downstream handlers are idempotent.
    logger?.error(
      `Handler for ${this.groupId} failed; retrying after releasing the batch: ${
        (error as Error).message
      }`,
    );
    await this.rejoin().catch(() => false);
    await this.sleep(1_000);
    return this.running;
  }

  private async rejoin(): Promise<boolean> {
    try {
      await this.leave().catch(() => {});
      await this.join();
      return true;
    } catch (error) {
      this.options?.logger?.error(
        `Could not rejoin ${this.groupId}: ${(error as Error).message}`,
      );
      return false;
    }
  }

  private async recreateAndJoin(): Promise<boolean> {
    const topic = this.topic;
    if (!topic) return false;
    try {
      await this.ensureGroup(topic, this.fromBeginning);
      await this.join();
      return true;
    } catch (error) {
      this.options?.logger?.error(
        `Could not recreate ${this.groupId}: ${(error as Error).message}`,
      );
      return false;
    }
  }

  private async sleep(ms: number): Promise<void> {
    try {
      await delay(ms, undefined, { signal: this.abort.signal });
    } catch {
      // Aborted by disconnect; the loop checks `running` next.
    }
  }
}

/**
 * Unwraps one broker event back into the key/value shape.
 *
 * Anything that is not a payload this transport published is a protocol error,
 * not a partially usable message.
 */
function decodeEvent(event: BrokerEvent): StreamMessage {
  const metadata = event.metadata ?? {};
  const key = typeof metadata['key'] === 'string' ? metadata['key'] : null;

  if (metadata['encoding'] === 'string') {
    const payload = event.payload;
    if (
      payload === null ||
      typeof payload !== 'object' ||
      Array.isArray(payload) ||
      typeof (payload as Record<string, unknown>)['value'] !== 'string'
    ) {
      throw new StreamProtocolError('Event payload has no string value.');
    }
    return {
      key,
      value: (payload as Record<string, string>)['value']!,
    };
  }

  const payload = event.payload;
  if (payload === null || payload === undefined) {
    throw new StreamProtocolError('Event payload is empty.');
  }
  return { key, value: JSON.stringify(payload) };
}

