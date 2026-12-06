/**
 * Topic names and record keys.
 *
 * One topic per direction rather than one per agent: a topic per agent is
 * unbounded topic creation on a broker that is supposed to be boring. The
 * broker appends events to one log per topic, so every record is ordered
 * globally; the key is still carried in the payload to identify the owning
 * agent or task:
 *
 * - commands are keyed by agent, so one agent's offers stay grouped together;
 * - reports are keyed by task, so one task's pages, ack, progress and completion
 *   can be associated when diagnosing an out-of-order report;
 * - results are keyed by task, for the same reason.
 */
export const STREAM_TOPICS = {
  /** Server to agent: offers, control frames, lease renewals, nacks. */
  commands: 'luxray.agent.commands',
  /**
   * Agent to server: page observations and acks/progress/checkpoints/completion.
   *
   * Pages share this topic with reports on purpose. The broker keeps one log
   * per topic, so the control plane applies every page before the report that
   * closes the same attempt. A `report` record always follows this order.
   */
  reports: 'luxray.agent.reports',
  /** Server to subscribers: durable lifecycle events, mirrored for consumers. */
  events: 'luxray.tasks.events',
  /** Server to subscribers: page observations, mirrored after they persist. */
  results: 'luxray.crawl.results',
} as const;

export type StreamTopic = (typeof STREAM_TOPICS)[keyof typeof STREAM_TOPICS];

/**
 * Every stream topic, in the order a fresh broker should be given them.
 *
 * Consumers create topics explicitly before subscribing: subscribing to a topic
 * that does not exist yet would make the first poll fail, and a control plane
 * must not fail to start on that transient.
 */
export const STREAM_TOPIC_LIST: readonly StreamTopic[] = [
  STREAM_TOPICS.commands,
  STREAM_TOPICS.reports,
  STREAM_TOPICS.results,
  STREAM_TOPICS.events,
];

/** Each agent is its own consumer group, so it sees only its own commands. */
export function agentConsumerGroup(agentId: string): string {
  return `luxray-agent-${agentId}`;
}

/** All API instances share a group: a report is applied exactly once. */
export const API_REPORTS_GROUP = 'luxray-api-reports';
export const API_RESULTS_GROUP = 'luxray-api-results';
