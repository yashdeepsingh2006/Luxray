import type {
  AgentTaskClientMessage,
  AgentTaskServerMessage,
  CrawlPageResult,
  StreamEnvelope,
  TaskStreamEvent,
} from '@luxray/shared';

/**
 * The transport seam.
 *
 * Declared without any Kafka import on purpose: the dispatcher depends on what
 * it needs (publish a command, publish an event, receive reports and results)
 * and nothing else, so the lease logic can be tested against an in-memory
 * transport and the broker library stays an implementation detail.
 */
export interface StreamHandlers {
  readonly onReport: (envelope: StreamEnvelope<AgentTaskClientMessage>) => Promise<void>;
  readonly onResult: (envelope: StreamEnvelope<CrawlPageResult>) => Promise<void>;
}

export interface StreamTransport {
  start(handlers: StreamHandlers): Promise<void>;
  publishCommand(
    agentId: string,
    workspaceId: string,
    message: AgentTaskServerMessage,
  ): Promise<void>;
  publishEvent(event: TaskStreamEvent): Promise<void>;
}

export const STREAM_TRANSPORT = Symbol('STREAM_TRANSPORT');
