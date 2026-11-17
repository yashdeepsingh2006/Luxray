import { WebSocket } from 'ws';
import type {
  AgentConnectedMessage,
  AgentProtocolMessage,
  AgentTaskCancelMessage,
  AgentTaskNackMessage,
  AgentTaskOfferMessage,
} from '@luxray/shared';
import { AgentsService } from '../../agents/services/agents.service';
import { AgentCryptoService } from '../../agents/services/agent-crypto.service';
import { InMemoryAgentRepository } from '../../agents/storage/in-memory-agent.repository';
import { AgentsWebSocketServer } from '../../agents/gateway/agents-websocket.server';
import { testConfig } from '../../../test-support/test-config';
import { ExplorationTasksService } from '../services/exploration-tasks.service';
import { InMemoryTaskRepository } from '../storage/in-memory-task.repository';
import { AgentTaskDispatcher } from '../gateway/agent-task.dispatcher';

const PATH = '/v1/agent/socket';
const WS = 'ws_1';
const USER = 'usr_1';

interface TestClient {
  readonly ws: WebSocket;
  readonly connected: AgentConnectedMessage;
  readonly messages: AgentProtocolMessage[];
  close(): void;
}

function waitFor<T>(
  check: () => T | null | undefined | false,
  timeoutMs = 3_000,
): Promise<T> {
  const startedAt = Date.now();
  return new Promise<T>((resolve, reject) => {
    const tick = (): void => {
      const value = check();
      if (value) {
        resolve(value);
        return;
      }
      if (Date.now() - startedAt > timeoutMs) {
        reject(new Error('Timed out waiting for condition.'));
        return;
      }
      setTimeout(tick, 5);
    };
    tick();
  });
}

async function waitForAsync<T>(
  check: () => Promise<T | null | undefined | false>,
  timeoutMs = 3_000,
): Promise<T> {
  const startedAt = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for condition.');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('AgentTaskDispatcher over the authenticated socket', () => {
  let taskRepository: InMemoryTaskRepository;
  let agentRepository: InMemoryAgentRepository;
  let tasks: ExplorationTasksService;
  let agents: AgentsService;
  let gateway: AgentsWebSocketServer;
  let dispatcher: AgentTaskDispatcher;
  let port: number;
  const clients: WebSocket[] = [];

  beforeAll(async () => {
    const config = testConfig({ taskLeaseTtlSeconds: 300 });
    taskRepository = new InMemoryTaskRepository();
    agentRepository = new InMemoryAgentRepository();
    agents = new AgentsService(agentRepository, new AgentCryptoService(), config);
    tasks = new ExplorationTasksService(taskRepository, agentRepository, config);
    gateway = new AgentsWebSocketServer(agents, config);
    dispatcher = new AgentTaskDispatcher(gateway, tasks);

    gateway.onModuleInit();
    dispatcher.onModuleInit();
    port = await gateway.listen(0, '127.0.0.1', PATH);
  });

  afterAll(() => {
    for (const client of clients) {
      try {
        client.close();
      } catch {
        // Already closed.
      }
    }
    dispatcher.onModuleDestroy();
    gateway.onModuleDestroy();
    tasks.onModuleDestroy();
  });

  function url(): string {
    return `ws://127.0.0.1:${port}${PATH}`;
  }

  async function register(name: string) {
    return agents.registerAgent(
      { workspaceId: WS, name, platform: 'linux', arch: 'x64', version: '0.1.0' },
      USER,
    );
  }

  function connect(agentId: string, token: string): Promise<TestClient> {
    const ws = new WebSocket(url());
    const messages: AgentProtocolMessage[] = [];
    clients.push(ws);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Handshake timed out.')), 3_000);

      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'agent.hello',
            version: '1.0',
            agentId,
            token,
            agentVersion: '0.1.0',
            platform: 'linux',
            arch: 'x64',
            timestamp: Date.now(),
          }),
        );
      });

      ws.on('message', (raw) => {
        const message = JSON.parse(raw.toString()) as AgentProtocolMessage;
        messages.push(message);
        if (message.type === 'agent.connected') {
          clearTimeout(timer);
          resolve({
            ws,
            connected: message,
            messages,
            close: () => ws.close(),
          });
        }
      });

      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  function send(client: TestClient, message: object): void {
    client.ws.send(JSON.stringify({ version: '1.0', timestamp: Date.now(), ...message }));
  }

  function offerFor(client: TestClient, taskId: string): AgentTaskOfferMessage | undefined {
    return client.messages.find(
      (message): message is AgentTaskOfferMessage =>
        message.type === 'task.offer' && message.task.id === taskId,
    );
  }

  async function createAssigned(agentId: string) {
    const task = await tasks.createTask(WS, USER, { jobType: 'TEST' });
    const assigned = await tasks.assignTask(WS, USER, task.id, agentId);
    return assigned;
  }

  it('offers, acknowledges, reports progress, checkpoints, and completes', async () => {
    const registration = await register('Dispatch Agent');
    const client = await connect(registration.agent.id, registration.token);

    const assigned = await createAssigned(registration.agent.id);
    const offer = await waitFor(() => offerFor(client, assigned.id));

    expect(offer.leaseId).toBe(assigned.leaseId);
    expect(offer.task.jobType).toBe('TEST');
    expect(offer.attempt).toBe(1);

    send(client, {
      type: 'task.ack',
      agentId: registration.agent.id,
      taskId: assigned.id,
      leaseId: offer.leaseId,
    });

    const running = await waitForAsync(async () => {
      const detail = await tasks.getTaskDetail(WS, assigned.id);
      return detail.task.explorationStatus === 'RUNNING' ? detail.task : null;
    });
    expect(running.acknowledgedAt).not.toBeNull();

    send(client, {
      type: 'task.progress',
      agentId: registration.agent.id,
      taskId: assigned.id,
      leaseId: offer.leaseId,
      percent: 40,
      message: 'halfway',
    });

    const progress = await waitForAsync(async () => {
      const detail = await tasks.getTaskDetail(WS, assigned.id);
      return detail.task.progress?.percent === 40 ? detail.task.progress : null;
    });
    expect(progress.message).toBe('halfway');

    send(client, {
      type: 'task.checkpoint',
      agentId: registration.agent.id,
      taskId: assigned.id,
      leaseId: offer.leaseId,
      label: 'halfway',
      state: { frontier: ['https://example.com/a'] },
    });

    const checkpoint = await waitForAsync(async () => {
      const checkpoints = await tasks.listTaskCheckpoints(WS, assigned.id);
      return checkpoints[0] ?? null;
    });
    expect(checkpoint.label).toBe('halfway');

    send(client, {
      type: 'task.complete',
      agentId: registration.agent.id,
      taskId: assigned.id,
      leaseId: offer.leaseId,
      summary: { steps: 5 },
    });

    const completed = await waitForAsync(async () => {
      const detail = await tasks.getTaskDetail(WS, assigned.id);
      return detail.task.explorationStatus === 'COMPLETED' ? detail.task : null;
    });
    expect(completed.leaseId).toBeNull();
    expect(completed.processingStatus).toBe('NOT_STARTED');
    client.close();
  });

  it('accepts an immediate failure reported right after the acknowledgement', async () => {
    const registration = await register('Sequential Agent');
    const client = await connect(registration.agent.id, registration.token);
    const assigned = await createAssigned(registration.agent.id);
    const offer = await waitFor(() => offerFor(client, assigned.id));

    // Back-to-back frames: the agent acknowledges and fails without waiting.
    // The gateway must process them in order, or the failure races the
    // acknowledgement and is rejected against a stale source status.
    send(client, {
      type: 'task.ack',
      agentId: registration.agent.id,
      taskId: assigned.id,
      leaseId: offer.leaseId,
    });
    send(client, {
      type: 'task.fail',
      agentId: registration.agent.id,
      taskId: assigned.id,
      leaseId: offer.leaseId,
      error: 'Job type EXPLORATION is not executable by this agent build.',
    });

    const failed = await waitForAsync(async () => {
      const detail = await tasks.getTaskDetail(WS, assigned.id);
      return detail.task.explorationStatus === 'FAILED' ? detail.task : null;
    });

    expect(failed.lastError).toContain('not executable');
    expect(failed.leaseId).toBeNull();
    expect(
      client.messages.filter(
        (message) => message.type === 'task.nack' && message.taskId === assigned.id,
      ),
    ).toHaveLength(0);
    client.close();
  });

  it('replays an unacknowledged offer when the agent connects later', async () => {
    const registration = await register('Offline Agent');
    const assigned = await createAssigned(registration.agent.id);

    const client = await connect(registration.agent.id, registration.token);
    const offer = await waitFor(() => offerFor(client, assigned.id));
    expect(offer.leaseId).toBe(assigned.leaseId);
    client.close();
  });

  it('pushes cancel and then fences the stale lease on the next action', async () => {
    const registration = await register('Cancel Agent');
    const client = await connect(registration.agent.id, registration.token);
    const assigned = await createAssigned(registration.agent.id);
    const offer = await waitFor(() => offerFor(client, assigned.id));

    send(client, {
      type: 'task.ack',
      agentId: registration.agent.id,
      taskId: assigned.id,
      leaseId: offer.leaseId,
    });
    await waitForAsync(async () => {
      const detail = await tasks.getTaskDetail(WS, assigned.id);
      return detail.task.explorationStatus === 'RUNNING';
    });

    await tasks.cancelTask(WS, USER, assigned.id);
    const cancel = await waitFor(() =>
      client.messages.find(
        (message): message is AgentTaskCancelMessage =>
          message.type === 'task.cancel' && message.taskId === assigned.id,
      ),
    );
    expect(cancel.leaseId).toBe(offer.leaseId);

    send(client, {
      type: 'task.progress',
      agentId: registration.agent.id,
      taskId: assigned.id,
      leaseId: offer.leaseId,
      percent: 50,
    });

    const nack = await waitFor(() => {
      const found = client.messages.find(
        (message): message is AgentTaskNackMessage =>
          message.type === 'task.nack' && message.taskId === assigned.id,
      );
      return found;
    });
    expect(nack.code).toBe('LEASE_CONFLICT');
    expect(nack.retryable).toBe(false);
    client.close();
  });

  it('rejects task messages from an unauthenticated socket', async () => {
    const ws = new WebSocket(url());
    clients.push(ws);
    const closeCode = await new Promise<number>((resolve, reject) => {
      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'task.ack',
            version: '1.0',
            agentId: 'agent_x',
            taskId: 'task_x',
            leaseId: 'lease_x',
            timestamp: Date.now(),
          }),
        );
      });
      ws.on('close', (code) => resolve(code));
      ws.on('error', reject);
    });
    expect(closeCode).toBe(4401);
  });

  it('rejects a task message whose agentId does not match the authenticated socket', async () => {
    const registration = await register('Identity Agent');
    const other = await register('Other Agent');
    const client = await connect(registration.agent.id, registration.token);

    send(client, {
      type: 'task.ack',
      agentId: other.agent.id,
      taskId: 'task_forged',
      leaseId: 'lease_forged',
    });

    const nack = await waitFor(() =>
      client.messages.find(
        (message): message is AgentTaskNackMessage => message.type === 'task.nack',
      ),
    );
    expect(nack.code).toBe('UNAUTHENTICATED');
    client.close();
  });
});
