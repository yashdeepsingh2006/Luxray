import type {
  AgentTaskClientMessage,
  AgentTaskNackMessage,
  AgentTaskOfferMessage,
  AgentTaskServerMessage,
  CrawlPageResult,
  ExplorationReport,
  ExplorationTask,
  StreamEnvelope,
  TaskStreamEvent,
} from '@luxray/shared';
import { createHash } from 'node:crypto';
import { AgentsService } from '../../agents/services/agents.service';
import { AgentCryptoService } from '../../agents/services/agent-crypto.service';
import { InMemoryAgentRepository } from '../../agents/storage/in-memory-agent.repository';
import { AgentsWebSocketServer } from '../../agents/gateway/agents-websocket.server';
import { testConfig } from '../../../test-support/test-config';
import { ExplorationTasksService } from '../services/exploration-tasks.service';
import { InMemoryTaskRepository } from '../storage/in-memory-task.repository';
import { AgentTaskDispatcher } from '../gateway/agent-task.dispatcher';
import type { StreamHandlers, StreamTransport } from '../../streaming/stream-transport';

const WS = 'ws_1';
const USER = 'usr_1';

/**
 * In-memory stand-in for the Kafka bridge.
 *
 * It records what the dispatcher published and replays reports into the same
 * handlers a broker would call, which is the whole seam: the dispatcher's
 * behaviour must be identical whether the bytes crossed Kafka or memory.
 */
class FakeTransport implements StreamTransport {
  public handlers: StreamHandlers | null = null;
  public readonly commands: Array<{
    agentId: string;
    workspaceId: string;
    message: AgentTaskServerMessage;
  }> = [];
  public readonly events: TaskStreamEvent[] = [];
  public readonly results: StreamEnvelope<CrawlPageResult>[] = [];

  public async start(handlers: StreamHandlers): Promise<void> {
    if (this.handlers) throw new Error('Already started.');
    this.handlers = handlers;
  }

  public async publishCommand(
    agentId: string,
    workspaceId: string,
    message: AgentTaskServerMessage,
  ): Promise<void> {
    this.commands.push({ agentId, workspaceId, message });
  }

  public async publishResult(envelope: StreamEnvelope<CrawlPageResult>): Promise<void> {
    this.results.push(envelope);
  }

  public async publishEvent(event: TaskStreamEvent): Promise<void> {
    this.events.push(event);
  }

  /** Delivers one agent report to the control plane, as a consumer would. */
  public async report(
    agentId: string,
    workspaceId: string,
    payload: AgentTaskClientMessage,
  ): Promise<void> {
    if (!this.handlers) throw new Error('Transport was not started.');
    const envelope: StreamEnvelope<AgentTaskClientMessage> = {
      envelope: 1,
      kind: 'report',
      agentId,
      workspaceId,
      sentAt: Date.now(),
      payload,
    };
    await this.handlers.onReport(envelope);
  }

  /** Delivers one streamed page, as a consumer would. */
  public async result(
    agentId: string,
    workspaceId: string,
    payload: CrawlPageResult,
  ): Promise<void> {
    if (!this.handlers) throw new Error('Transport was not started.');
    const envelope: StreamEnvelope<CrawlPageResult> = {
      envelope: 1,
      kind: 'result',
      agentId,
      workspaceId,
      sentAt: Date.now(),
      payload,
    };
    await this.handlers.onResult(envelope);
  }

  public offers(taskId: string): AgentTaskOfferMessage[] {
    return this.commands
      .map((entry) => entry.message)
      .filter(
        (message): message is AgentTaskOfferMessage =>
          message.type === 'task.offer' && message.task.id === taskId,
      );
  }

  public nacks(taskId: string): AgentTaskNackMessage[] {
    return this.commands
      .map((entry) => entry.message)
      .filter(
        (message): message is AgentTaskNackMessage =>
          message.type === 'task.nack' && message.taskId === taskId,
      );
  }
}

describe('AgentTaskDispatcher over the stream transport', () => {
  let taskRepository: InMemoryTaskRepository;
  let agentRepository: InMemoryAgentRepository;
  let tasks: ExplorationTasksService;
  let agents: AgentsService;
  let gateway: AgentsWebSocketServer;
  let transport: FakeTransport;
  let dispatcher: AgentTaskDispatcher;

  beforeAll(async () => {
    const config = testConfig({ taskLeaseTtlSeconds: 300 });
    taskRepository = new InMemoryTaskRepository();
    agentRepository = new InMemoryAgentRepository();
    agents = new AgentsService(agentRepository, new AgentCryptoService(), config);
    tasks = new ExplorationTasksService(taskRepository, agentRepository, config);
    gateway = new AgentsWebSocketServer(agents, config);
    transport = new FakeTransport();
    dispatcher = new AgentTaskDispatcher(gateway, transport, tasks);

    gateway.onModuleInit();
    await dispatcher.onModuleInit();
  });

  afterAll(() => {
    dispatcher.onModuleDestroy();
    gateway.onModuleDestroy();
    tasks.onModuleDestroy();
  });

  async function register(name: string) {
    return agents.registerAgent(
      { workspaceId: WS, name, platform: 'linux', arch: 'x64', version: '0.1.0' },
      USER,
    );
  }

  async function createAssigned(agentId: string) {
    const task = await tasks.createTask(WS, USER, { jobType: 'TEST' });
    return tasks.assignTask(WS, USER, task.id, agentId);
  }

  function page(taskId: string, sequence: number, attempt = 1): CrawlPageResult {
    return {
      taskId,
      attempt,
      sequence,
      url: `https://example.test/${sequence}`,
      depth: 0,
      httpStatus: 200,
      title: `Page ${sequence}`,
      fingerprint: `fp_${sequence}`,
      duplicateOf: null,
      linksFound: 2,
      transactions: 0,
      durationMs: 12,
      observedAt: 1_700_000_000_000 + sequence,
      error: null,
      authRequired: false,
    };
  }

  function digestOf(pages: readonly CrawlPageResult[]): string {
    const hash = createHash('sha256');
    for (const entry of pages) hash.update(`${entry.sequence}:${entry.url}\n`);
    return `sha256:${hash.digest('hex')}`;
  }

  function reportFor(
    task: ExplorationTask,
    pages: readonly CrawlPageResult[],
    overrides: Partial<ExplorationReport> = {},
  ): ExplorationReport {
    const startedAt = 1_700_000_000_000;
    return {
      version: 1,
      taskId: task.id,
      attempt: task.attempts,
      outcome: 'completed',
      startUrl: task.startUrl,
      startedAt,
      finishedAt: startedAt + 1_000,
      durationMs: 1_000,
      truncatedByLimit: false,
      limits: {
        maxPages: 25,
        maxDepth: 2,
        pageTimeoutMs: 20_000,
        settleTimeoutMs: 3_000,
        maxDurationMs: 480_000,
        checkpointEveryPages: 5,
      },
      totals: {
        pagesVisited: pages.length,
        pagesFailed: 0,
        duplicatePages: 0,
        authRequiredPages: 0,
        transactionsCaptured: 0,
        linksDiscovered: 0,
        frontierRemaining: 0,
      },
      authentication: null,
      pageCount: pages.length,
      pageDigest: digestOf(pages),
      artifactDir: '/var/lib/luxray/artifacts',
      ...overrides,
    };
  }

  it('publishes an offer for the assigned agent even with no live socket', async () => {
    const registration = await register('Dispatch Agent');
    const assigned = await createAssigned(registration.agent.id);

    const offer = transport.offers(assigned.id)[0];
    expect(offer).toBeDefined();
    expect(offer?.leaseId).toBe(assigned.leaseId);
    expect(offer?.agentId).toBe(registration.agent.id);
    expect(transport.commands.at(-1)?.agentId).toBe(registration.agent.id);
  });

  it('also delivers an offer over the socket channel', async () => {
    const registration = await register('Dual Channel Agent');
    const sendTaskCommand = jest.spyOn(gateway, 'sendTaskCommand');

    try {
      const assigned = await createAssigned(registration.agent.id);

      expect(sendTaskCommand).toHaveBeenCalledWith(
        registration.agent.id,
        expect.objectContaining({
          type: 'task.offer',
          agentId: registration.agent.id,
          leaseId: assigned.leaseId,
        }),
      );
      expect(transport.offers(assigned.id)).toHaveLength(1);
    } finally {
      sendTaskCommand.mockRestore();
    }
  });

  it('applies ack, progress, checkpoint and completion reports in order', async () => {
    const registration = await register('Sequential Agent');
    const assigned = await createAssigned(registration.agent.id);
    const leaseId = assigned.leaseId ?? '';
    const agentId = registration.agent.id;

    await transport.report(agentId, WS, {
      type: 'task.ack',
      version: '1.0',
      agentId,
      taskId: assigned.id,
      leaseId,
      timestamp: Date.now(),
    });

    const running = await tasks.getTaskDetail(WS, assigned.id);
    expect(running.task.explorationStatus).toBe('RUNNING');

    await transport.report(agentId, WS, {
      type: 'task.progress',
      version: '1.0',
      agentId,
      taskId: assigned.id,
      leaseId,
      percent: 40,
      message: 'halfway',
      timestamp: Date.now(),
    });

    const progressed = await tasks.getTaskDetail(WS, assigned.id);
    expect(progressed.task.progress?.percent).toBe(40);

    // Progress renews the lease, so the agent is told the new expiry without
    // having to ask for it.
    const renewed = transport.commands
      .map((entry) => entry.message)
      .filter((message) => message.type === 'task.renewed' && message.taskId === assigned.id);
    expect(renewed.length).toBeGreaterThan(0);

    await transport.report(agentId, WS, {
      type: 'task.checkpoint',
      version: '1.0',
      agentId,
      taskId: assigned.id,
      leaseId,
      label: 'halfway',
      state: { frontier: ['https://example.test/a'] },
      timestamp: Date.now(),
    });
    const checkpoints = await tasks.listTaskCheckpoints(WS, assigned.id);
    expect(checkpoints[0]?.label).toBe('halfway');

    await transport.report(agentId, WS, {
      type: 'task.complete',
      version: '1.0',
      agentId,
      taskId: assigned.id,
      leaseId,
      summary: { steps: 5 },
      timestamp: Date.now(),
    });

    const completed = await tasks.getTaskDetail(WS, assigned.id);
    expect(completed.task.explorationStatus).toBe('COMPLETED');
    expect(completed.task.leaseId).toBeNull();
  });

  it('nacks a report from a fenced lease without throwing, so Kafka can move on', async () => {
    const registration = await register('Cancel Agent');
    const assigned = await createAssigned(registration.agent.id);
    const leaseId = assigned.leaseId ?? '';
    const agentId = registration.agent.id;

    await transport.report(agentId, WS, {
      type: 'task.ack',
      version: '1.0',
      agentId,
      taskId: assigned.id,
      leaseId,
      timestamp: Date.now(),
    });
    await tasks.cancelTask(WS, USER, assigned.id);

    const cancel = transport.commands
      .map((entry) => entry.message)
      .find((message) => message.type === 'task.cancel' && message.taskId === assigned.id);
    expect(cancel?.type).toBe('task.cancel');

    // A rejection that throws would leave the offset uncommitted and retry the
    // same doomed record forever, blocking every report behind it.
    await expect(
      transport.report(agentId, WS, {
        type: 'task.progress',
        version: '1.0',
        agentId,
        taskId: assigned.id,
        leaseId,
        percent: 50,
        timestamp: Date.now(),
      }),
    ).resolves.toBeUndefined();

    const nack = transport.nacks(assigned.id)[0];
    expect(nack?.code).toBe('LEASE_CONFLICT');
    expect(nack?.retryable).toBe(false);
  });

  it('nacks a report for a task this agent does not own', async () => {
    const registration = await register('Intruder Agent');
    const owner = await register('Owner Agent');
    const assigned = await createAssigned(owner.agent.id);

    await transport.report(registration.agent.id, WS, {
      type: 'task.ack',
      version: '1.0',
      agentId: registration.agent.id,
      taskId: assigned.id,
      leaseId: assigned.leaseId ?? '',
      timestamp: Date.now(),
    });

    const nack = transport.nacks(assigned.id)[0];
    expect(nack?.code).toBe('LEASE_CONFLICT');
    const detail = await tasks.getTaskDetail(WS, assigned.id);
    expect(detail.task.explorationStatus).toBe('INITIALIZING');
  });

  it('stores streamed pages idempotently and mirrors only durable observations', async () => {
    const registration = await register('Streaming Agent');
    const assigned = await createAssigned(registration.agent.id);
    const agentId = registration.agent.id;

    await transport.result(agentId, WS, page(assigned.id, 1));
    await transport.result(agentId, WS, page(assigned.id, 1));
    await transport.result(agentId, WS, page(assigned.id, 2));

    const pages = await tasks.listTaskPages(WS, assigned.id);
    expect(pages.map((entry) => entry.sequence)).toEqual([1, 2]);
    expect(pages[0]?.url).toBe('https://example.test/1');

    const mirrored = transport.results.filter((entry) => entry.payload.taskId === assigned.id);
    expect(mirrored.map((entry) => entry.payload.sequence)).toEqual([1, 2]);
    expect(mirrored[0]?.kind).toBe('result');
  });

  it('applies reports arriving on the authenticated agent socket', async () => {
    const registration = await register('Socket Report Agent');
    const assigned = await createAssigned(registration.agent.id);
    const agentId = registration.agent.id;
    const leaseId = assigned.leaseId ?? '';
    const agent = { id: agentId, workspaceId: WS };

    await dispatcher.handleSocketMessage(agent, {
      type: 'task.ack',
      version: '1.0',
      agentId,
      taskId: assigned.id,
      leaseId,
      timestamp: Date.now(),
    });
    await dispatcher.handleSocketMessage(agent, {
      type: 'task.complete',
      version: '1.0',
      agentId,
      taskId: assigned.id,
      leaseId,
      summary: { pagesVisited: 0 },
      timestamp: Date.now(),
    });

    const detail = await tasks.getTaskDetail(WS, assigned.id);
    expect(detail.task.explorationStatus).toBe('COMPLETED');
  });

  it('stores pages arriving on the authenticated agent socket and mirrors them', async () => {
    const registration = await register('Socket Page Agent');
    const assigned = await createAssigned(registration.agent.id);
    const agentId = registration.agent.id;
    const agent = { id: agentId, workspaceId: WS };

    await dispatcher.handleSocketMessage(agent, {
      type: 'task.page',
      version: '1.0',
      agentId,
      page: page(assigned.id, 1),
      timestamp: Date.now(),
    });
    // A replay of the same page is a no-op, exactly like the Kafka path.
    await dispatcher.handleSocketMessage(agent, {
      type: 'task.page',
      version: '1.0',
      agentId,
      page: page(assigned.id, 1),
      timestamp: Date.now(),
    });

    const pages = await tasks.listTaskPages(WS, assigned.id);
    expect(pages.map((entry) => entry.sequence)).toEqual([1]);
    expect(
      transport.results.filter((entry) => entry.payload.taskId === assigned.id),
    ).toHaveLength(1);
  });

  it('ignores a page from an attempt that is no longer current', async () => {
    const registration = await register('Stale Attempt Agent');
    const assigned = await createAssigned(registration.agent.id);

    await transport.result(registration.agent.id, WS, page(assigned.id, 1, 2));

    expect(await tasks.listTaskPages(WS, assigned.id)).toHaveLength(0);
    expect(transport.results.filter((entry) => entry.payload.taskId === assigned.id)).toHaveLength(0);
    const detail = await tasks.getTaskDetail(WS, assigned.id);
    expect(detail.task.explorationStatus).toBe('INITIALIZING');
  });

  it('ignores a page that arrives after the task completed', async () => {
    const registration = await register('Late Page Agent');
    const assigned = await createAssigned(registration.agent.id);
    const agentId = registration.agent.id;
    const leaseId = assigned.leaseId ?? '';
    await tasks.acknowledgeTask(WS, agentId, assigned.id, leaseId);

    await transport.report(agentId, WS, {
      type: 'task.complete',
      version: '1.0',
      agentId,
      taskId: assigned.id,
      leaseId,
      timestamp: Date.now(),
    });

    await transport.result(agentId, WS, page(assigned.id, 1));

    expect(await tasks.listTaskPages(WS, assigned.id)).toHaveLength(0);
    expect(transport.results.filter((entry) => entry.payload.taskId === assigned.id)).toHaveLength(0);
  });

  it('stores the structured report in the same transition as the completion', async () => {
    const registration = await register('Report Agent');
    const assigned = await createAssigned(registration.agent.id);
    const agentId = registration.agent.id;
    const leaseId = assigned.leaseId ?? '';
    // What the server knows about the assignment at dispatch time.
    const dispatched = await tasks.getTaskDetail(WS, assigned.id);
    await tasks.acknowledgeTask(WS, agentId, assigned.id, leaseId);
    const pages = [page(assigned.id, 1), page(assigned.id, 2)];
    for (const entry of pages) await transport.result(agentId, WS, entry);

    const report = reportFor(dispatched.task, pages);
    await transport.report(agentId, WS, {
      type: 'task.complete',
      version: '1.0',
      agentId,
      taskId: assigned.id,
      leaseId,
      summary: { pagesVisited: 2 },
      report,
      timestamp: Date.now(),
    });

    const detail = await tasks.getTaskDetail(WS, assigned.id);
    expect(detail.task.explorationStatus).toBe('COMPLETED');

    const stored = await tasks.getTaskReport(WS, assigned.id);
    expect(stored).not.toBeNull();
    expect(stored?.attempt).toBe(dispatched.task.attempts);
    expect(stored?.pageCount).toBe(2);
    expect(stored?.pageDigest).toBe(report.pageDigest);
    expect(stored?.report.totals.pagesVisited).toBe(2);
    expect(transport.nacks(assigned.id)).toHaveLength(0);
  });

  it('stores generated OpenAPI documents alongside the report', async () => {
    const registration = await register('Spec Agent');
    const assigned = await createAssigned(registration.agent.id);
    const agentId = registration.agent.id;
    const leaseId = assigned.leaseId ?? '';
    const dispatched = await tasks.getTaskDetail(WS, assigned.id);
    await tasks.acknowledgeTask(WS, agentId, assigned.id, leaseId);

    const pages = [page(assigned.id, 1)];
    for (const entry of pages) await transport.result(agentId, WS, entry);

    const json = '{"openapi":"3.1.0","paths":{"/v1/users":{"get":{}}}}';
    const yaml = 'openapi: 3.1.0\npaths:\n  /v1/users:\n    get: {}\n';
    const openApi = {
      version: 1 as const,
      taskId: assigned.id,
      attempt: dispatched.task.attempts,
      summary: {
        version: '3.1.0' as const,
        endpointCount: 1,
        schemaCount: 0,
        relationshipCount: 0,
        sourceTransactions: 1,
        generatedAt: 1_700_000_000_000,
        jsonBytes: Buffer.byteLength(json, 'utf8'),
        yamlBytes: Buffer.byteLength(yaml, 'utf8'),
        omission: null,
      },
      json: {
        format: 'json' as const,
        contentType: 'application/json' as const,
        byteLength: Buffer.byteLength(json, 'utf8'),
        content: json,
      },
      yaml: {
        format: 'yaml' as const,
        contentType: 'application/yaml' as const,
        byteLength: Buffer.byteLength(yaml, 'utf8'),
        content: yaml,
      },
    };

    await transport.report(agentId, WS, {
      type: 'task.complete',
      version: '1.0',
      agentId,
      taskId: assigned.id,
      leaseId,
      summary: { pagesVisited: 1 },
      report: reportFor(dispatched.task, pages),
      openApi,
      timestamp: Date.now(),
    });

    expect(transport.nacks(assigned.id)).toHaveLength(0);
    const detail = await tasks.getTaskDetail(WS, assigned.id);
    expect(detail.task.explorationStatus).toBe('COMPLETED');

    const metadata = await tasks.getTaskOpenApi(WS, assigned.id);
    expect(metadata?.summary.endpointCount).toBe(1);
    const document = await tasks.getTaskOpenApiDocument(WS, assigned.id, 'json');
    expect(document.content).toBe(json);
  });

  it('treats a redelivered completion as a no-op when the report matches', async () => {
    const registration = await register('Replay Report Agent');
    const assigned = await createAssigned(registration.agent.id);
    const agentId = registration.agent.id;
    const leaseId = assigned.leaseId ?? '';
    const dispatched = await tasks.getTaskDetail(WS, assigned.id);
    const report = reportFor(dispatched.task, []);
    await tasks.acknowledgeTask(WS, agentId, assigned.id, leaseId);

    const message: AgentTaskClientMessage = {
      type: 'task.complete',
      version: '1.0',
      agentId,
      taskId: assigned.id,
      leaseId,
      report,
      timestamp: Date.now(),
    };

    await transport.report(agentId, WS, message);
    const first = await tasks.getTaskReport(WS, assigned.id);
    // Another delivery of the same record must not rewrite the stored row.
    await transport.report(agentId, WS, message);
    const second = await tasks.getTaskReport(WS, assigned.id);

    expect(first?.receivedAt).toBe(second?.receivedAt);
    expect(transport.nacks(assigned.id)).toHaveLength(0);
  });

  it('rejects a second, different report for an already completed attempt', async () => {
    const registration = await register('Conflicting Report Agent');
    const assigned = await createAssigned(registration.agent.id);
    const agentId = registration.agent.id;
    const leaseId = assigned.leaseId ?? '';
    const dispatched = await tasks.getTaskDetail(WS, assigned.id);
    await tasks.acknowledgeTask(WS, agentId, assigned.id, leaseId);
    const pages = [page(assigned.id, 1)];
    const first = reportFor(dispatched.task, pages);

    await transport.report(agentId, WS, {
      type: 'task.complete',
      version: '1.0',
      agentId,
      taskId: assigned.id,
      leaseId,
      report: first,
      timestamp: Date.now(),
    });

    // Same attempt, different page set: a different execution claiming the same
    // attempt, not a redelivery.
    const conflicting = reportFor(dispatched.task, []);
    await transport.report(agentId, WS, {
      type: 'task.complete',
      version: '1.0',
      agentId,
      taskId: assigned.id,
      leaseId,
      report: conflicting,
      timestamp: Date.now(),
    });

    const stored = await tasks.getTaskReport(WS, assigned.id);
    expect(stored?.pageDigest).toBe(first.pageDigest);
    expect(transport.nacks(assigned.id)).toHaveLength(1);
    expect(transport.nacks(assigned.id)[0]?.code).toBe('LEASE_CONFLICT');
  });

  it('rejects a report naming an attempt that is not current', async () => {
    const registration = await register('Stale Report Agent');
    const assigned = await createAssigned(registration.agent.id);
    const agentId = registration.agent.id;
    const dispatched = await tasks.getTaskDetail(WS, assigned.id);

    const stale = reportFor(dispatched.task, [], {
      attempt: dispatched.task.attempts + 1,
    });
    await transport.report(agentId, WS, {
      type: 'task.complete',
      version: '1.0',
      agentId,
      taskId: assigned.id,
      leaseId: assigned.leaseId ?? '',
      report: stale,
      timestamp: Date.now(),
    });

    const detail = await tasks.getTaskDetail(WS, assigned.id);
    expect(detail.task.explorationStatus).toBe('INITIALIZING');
    expect(await tasks.getTaskReport(WS, assigned.id)).toBeNull();
    expect(transport.nacks(assigned.id)[0]?.code).toBe('INVALID_TASK_MESSAGE');
  });

  it('does not store a report for a task that never completed', async () => {
    const registration = await register('Failed Report Agent');
    const assigned = await createAssigned(registration.agent.id);
    const agentId = registration.agent.id;
    const dispatched = await tasks.getTaskDetail(WS, assigned.id);

    await transport.report(agentId, WS, {
      type: 'task.fail',
      version: '1.0',
      agentId,
      taskId: assigned.id,
      leaseId: assigned.leaseId ?? '',
      error: 'browser crashed',
      // A failure never carries a report; the field is not even part of it.
      timestamp: Date.now(),
    });

    expect(await tasks.getTaskReport(WS, assigned.id)).toBeNull();
    const detail = await tasks.getTaskDetail(WS, assigned.id);
    expect(detail.task.explorationStatus).toBe('FAILED');
  });

  it('ignores a page record whose workspace does not own the task', async () => {
    const registration = await register('Wrong Workspace Agent');
    const assigned = await createAssigned(registration.agent.id);

    await transport.result(registration.agent.id, 'ws_other', page(assigned.id, 1));

    const pages = await tasks.listTaskPages(WS, assigned.id);
    expect(pages).toHaveLength(0);
  });

  it('mirrors accepted lifecycle changes for stream consumers', async () => {
    const registration = await register('Audit Agent');
    const assigned = await createAssigned(registration.agent.id);

    const mirrored = transport.events.filter((event) => event.taskId === assigned.id);
    expect(mirrored.map((event) => event.type)).toEqual(['CREATED', 'ASSIGNED']);
    expect(mirrored[1]?.status).toBe('INITIALIZING');
    expect(mirrored[1]?.agentId).toBe(registration.agent.id);
  });

  it('replays an unacknowledged offer when the agent connects', async () => {
    const registration = await register('Late Agent');
    const assigned = await createAssigned(registration.agent.id);

    // Simulate the offer having been lost on the stream: clear what was
    // published, then let the connect hook replay from the durable lease.
    transport.commands.length = 0;
    await dispatcher.onAgentConnected({
      id: registration.agent.id,
      workspaceId: WS,
    });

    const replay = transport.offers(assigned.id)[0];
    expect(replay?.leaseId).toBe(assigned.leaseId);
  });
});
