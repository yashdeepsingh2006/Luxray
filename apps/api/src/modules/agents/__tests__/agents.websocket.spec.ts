import { WebSocket } from 'ws';
import { AgentsService } from '../services/agents.service';
import { AgentCryptoService } from '../services/agent-crypto.service';
import { InMemoryAgentRepository } from '../storage/in-memory-agent.repository';
import { AgentsWebSocketServer } from '../gateway/agents-websocket.server';
import type {
  AgentConnectedMessage,
  AgentHeartbeatAckMessage,
  AgentRevokedMessage,
} from '@luxray/shared';
import { testConfig } from '../../../test-support/test-config';

const PATH = '/v1/agent/socket';

describe('AgentsWebSocketServer', () => {
  let repository: InMemoryAgentRepository;
  let agentsService: AgentsService;
  let wsServer: AgentsWebSocketServer;
  let testPort: number;

  beforeAll(async () => {
    repository = new InMemoryAgentRepository();
    agentsService = new AgentsService(repository, new AgentCryptoService(), testConfig());
    wsServer = new AgentsWebSocketServer(agentsService, testConfig());
    wsServer.onModuleInit();
    testPort = await wsServer.listen(0, '127.0.0.1', PATH);
  });

  afterAll(() => {
    wsServer.onModuleDestroy();
  });

  function url(): string {
    return `ws://127.0.0.1:${testPort}${PATH}`;
  }

  /** Polls until `predicate` holds; used for frames the server handles asynchronously. */
  async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('Condition was not met before the timeout.');
  }

  function hello(agentId: string, token: string): string {
    return JSON.stringify({
      type: 'agent.hello',
      version: '1.0',
      agentId,
      token,
      agentVersion: '0.1.0',
      platform: 'linux',
      arch: 'x64',
      timestamp: Date.now(),
    });
  }

  async function register(name: string) {
    return agentsService.registerAgent(
      { workspaceId: 'ws_1', name, platform: 'linux', arch: 'x64', version: '0.1.0' },
      'user_1',
    );
  }

  /** Opens a socket, completes the handshake, and resolves with the ack. */
  function connect(agentId: string, token: string): Promise<{
    client: WebSocket;
    connected: AgentConnectedMessage;
  }> {
    const client = new WebSocket(url());

    return new Promise((resolve, reject) => {
      client.on('open', () => client.send(hello(agentId, token)));

      client.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'agent.connected') {
          resolve({ client, connected: msg });
        }
      });

      client.on('error', reject);
      client.on('close', (code) => reject(new Error(`closed before handshake: ${code}`)));
    });
  }

  it('authenticates a valid agent.hello and replies with agent.connected', async () => {
    const reg = await register('MacBook');
    const { client, connected } = await connect(reg.agent.id, reg.token);

    expect(connected.type).toBe('agent.connected');
    expect(connected.agentId).toBe(reg.agent.id);
    expect(connected.connectionId).toBeTruthy();
    expect(connected.heartbeatIntervalMs).toBe(10_000);

    expect(wsServer.isAgentConnected(reg.agent.id)).toBe(true);
    client.close();
  });

  it('rejects an invalid token with close code 4401', async () => {
    const client = new WebSocket(url());
    const closeCode = await new Promise<number>((resolve) => {
      client.on('open', () =>
        client.send(
          hello(
            'fake_agent_id',
            'lux_agt_0000000000000000000000000000000000000000000000000000000000000000',
          ),
        ),
      );
      client.on('close', (code) => resolve(code));
    });

    expect(closeCode).toBe(4401);
  });

  it('rejects an agent.hello with a mismatched agentId', async () => {
    const reg = await register('Mismatch Device');
    const client = new WebSocket(url());
    const closeCode = await new Promise<number>((resolve) => {
      client.on('open', () => client.send(hello('some_other_agent', reg.token)));
      client.on('close', (code) => resolve(code));
    });

    expect(closeCode).toBe(4403);
  });

  it('rejects a malformed agent.hello without a token', async () => {
    const client = new WebSocket(url());
    const closeCode = await new Promise<number>((resolve) => {
      client.on('open', () =>
        client.send(JSON.stringify({ type: 'agent.hello', version: '1.0', agentId: 'x' })),
      );
      client.on('close', (code) => resolve(code));
    });

    expect(closeCode).toBe(4400);
  });

  it('rejects non-hello messages before authentication', async () => {
    const client = new WebSocket(url());
    const closeCode = await new Promise<number>((resolve) => {
      client.on('open', () =>
        client.send(
          JSON.stringify({
            type: 'agent.heartbeat',
            version: '1.0',
            agentId: 'unauthenticated_agent',
            timestamp: Date.now(),
          }),
        ),
      );
      client.on('close', (code) => resolve(code));
    });

    expect(closeCode).toBe(4401);
  });

  it('rejects malformed JSON frames without a 500-style crash', async () => {
    const client = new WebSocket(url());
    const message = await new Promise<string>((resolve) => {
      client.on('open', () => client.send('{ not json'));
      client.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'agent.error') resolve(msg.code);
      });
    });

    expect(message).toBe('MALFORMED_MESSAGE');
    client.close();
  });

  it('exchanges heartbeats on an authenticated connection', async () => {
    const reg = await register('Heartbeat Device');
    const { client } = await connect(reg.agent.id, reg.token);

    const ack = await new Promise<AgentHeartbeatAckMessage>((resolve) => {
      client.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'agent.heartbeat.ack') resolve(msg);
      });

      client.send(
        JSON.stringify({
          type: 'agent.heartbeat',
          version: '1.0',
          agentId: reg.agent.id,
          memoryUsageMb: 85,
          uptimeSeconds: 120,
          timestamp: Date.now(),
        }),
      );
    });

    expect(ack.type).toBe('agent.heartbeat.ack');
    expect(ack.agentId).toBe(reg.agent.id);
    client.close();
  });

  it('applies a terminal report that is still queued when the agent disconnects', async () => {
    // Regression: inbound frames are serialized per socket, so a completion
    // sent immediately before the agent closes can still be queued behind the
    // last progress write. The gateway used to check the live connection
    // registry at handler time, reject that completion as UNAUTHENTICATED and
    // leave the task RUNNING with no trace beyond a nack nobody received.
    const reg = await register('Flush Device');
    const { client } = await connect(reg.agent.id, reg.token);

    const handled: string[] = [];
    wsServer.setTaskHandler({
      onAgentConnected: () => {},
      handleTaskMessage: async (_agent, message) => {
        handled.push(message.type);
        // Stalls the chain exactly like a durable write does.
        await new Promise((resolve) => setTimeout(resolve, 50));
      },
    });

    try {
      const base = { version: '1.0', agentId: reg.agent.id, taskId: 'task_1', timestamp: Date.now() };
      client.send(JSON.stringify({ ...base, type: 'task.progress', leaseId: 'lease_1', percent: 50, message: 'half' }));
      client.send(JSON.stringify({ ...base, type: 'task.complete', leaseId: 'lease_1', summary: { pagesVisited: 1 } }));
      client.close(1000, 'Agent Stopped Manually');

      await waitFor(() => handled.includes('task.complete'));
      expect(handled).toEqual(['task.progress', 'task.complete']);
    } finally {
      wsServer.setTaskHandler(null);
    }
  });

  it('replaces a duplicate connection and closes the older socket with 4009', async () => {
    const reg = await register('Dupe Device');
    const first = await connect(reg.agent.id, reg.token);

    const closed = new Promise<number>((resolve) => {
      first.client.on('close', (code) => resolve(code));
    });

    const second = await connect(reg.agent.id, reg.token);

    expect(await closed).toBe(4009);
    expect(wsServer.isAgentConnected(reg.agent.id)).toBe(true);

    second.client.close();
  });

  it('pushes instant revocation and closes the socket with 4401', async () => {
    const reg = await register('Revoke Device');
    const { client } = await connect(reg.agent.id, reg.token);

    const revokedPromise = new Promise<{ msg?: AgentRevokedMessage; code: number }>((resolve) => {
      let revokedMsg: AgentRevokedMessage | undefined;
      client.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'agent.revoked') revokedMsg = msg;
      });
      client.on('close', (code) => resolve({ msg: revokedMsg, code }));
    });

    await agentsService.revokeAgent('ws_1', reg.agent.id, 'admin');

    const result = await revokedPromise;
    expect(result.code).toBe(4401);
    expect(result.msg?.type).toBe('agent.revoked');
    expect(result.msg?.agentId).toBe(reg.agent.id);
  });

  it('closes the live socket when credentials are rotated', async () => {
    const reg = await register('Rotation Device');
    const { client } = await connect(reg.agent.id, reg.token);

    const closed = new Promise<number>((resolve) => {
      client.on('close', (code) => resolve(code));
    });

    await agentsService.rotateCredentials('ws_1', reg.agent.id, 'admin');

    expect(await closed).toBe(4401);
  });

  it('rejects a browser origin that is not allow-listed', async () => {
    const client = new WebSocket(url(), { origin: 'http://evil.example' });

    const status = await new Promise<number>((resolve, reject) => {
      client.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      client.on('open', () => reject(new Error('connection should have been rejected')));
      client.on('error', () => {
        // Some ws versions surface the abort as a plain error instead.
        resolve(403);
      });
    });

    expect([403, 401]).toContain(status);
  });
});
