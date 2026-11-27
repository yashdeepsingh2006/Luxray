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

  it('nacks a task report when no task handler is installed', async () => {
    // A gateway without the tasks module must not accept work. The sender gets
    // a nack naming the transport, so a half-configured server cannot look
    // like a successful report.
    const reg = await register('Wrong Transport Device');
    const { client } = await connect(reg.agent.id, reg.token);

    try {
      const nack = new Promise<{ code: string; retryable: boolean; taskId: string }>((resolve) => {
        client.on('message', (data) => {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'task.nack') resolve(msg);
        });
      });

      client.send(
        JSON.stringify({
          type: 'task.complete',
          version: '1.0',
          agentId: reg.agent.id,
          taskId: 'task_1',
          leaseId: 'lease_1',
          summary: { pagesVisited: 1 },
          timestamp: Date.now(),
        }),
      );

      const result = await nack;
      expect(result.code).toBe('TRANSPORT_UNAVAILABLE');
      expect(result.retryable).toBe(false);
      expect(result.taskId).toBe('task_1');
    } finally {
      client.close();
    }
  });

  it('routes task frames to the installed handler with the authenticated identity', async () => {
    const reg = await register('Task Frame Device');
    const received: Array<{
      agentId: string;
      workspaceId: string;
      message: { type: string };
    }> = [];

    wsServer.setTaskHandler(async (agent, message) => {
      received.push({ agentId: agent.id, workspaceId: agent.workspaceId, message });
    });

    const { client } = await connect(reg.agent.id, reg.token);

    try {
      client.send(
        JSON.stringify({
          type: 'task.progress',
          version: '1.0',
          agentId: reg.agent.id,
          taskId: 'task_route_1',
          leaseId: 'lease_1',
          percent: 42,
          timestamp: Date.now(),
        }),
      );
      client.send(
        JSON.stringify({
          type: 'task.page',
          version: '1.0',
          agentId: reg.agent.id,
          page: { taskId: 'task_route_1', sequence: 1 },
          timestamp: Date.now(),
        }),
      );

      const deadline = Date.now() + 2_000;
      while (received.length < 2 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      expect(received.map((entry) => entry.message.type)).toEqual([
        'task.progress',
        'task.page',
      ]);
      // Authority comes from the handshake, never from the frame's agentId.
      expect(received[0]?.agentId).toBe(reg.agent.id);
      expect(received[0]?.workspaceId).toBe('ws_1');
    } finally {
      wsServer.setTaskHandler(null);
      client.close();
    }
  });

  it('delivers task commands to a connected agent and reports absence otherwise', async () => {
    const reg = await register('Command Device');
    const cancel = {
      type: 'task.cancel' as const,
      version: '1.0' as const,
      taskId: 'task_cmd_1',
      leaseId: null,
      reason: 'test',
      timestamp: Date.now(),
    };

    expect(wsServer.sendTaskCommand(reg.agent.id, cancel)).toBe(false);

    const { client } = await connect(reg.agent.id, reg.token);
    try {
      const received = new Promise<{ type: string; taskId: string }>((resolve) => {
        client.on('message', (data) => {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'task.cancel') resolve(msg);
        });
      });

      expect(wsServer.sendTaskCommand(reg.agent.id, cancel)).toBe(true);
      await expect(received).resolves.toMatchObject({
        type: 'task.cancel',
        taskId: 'task_cmd_1',
      });
    } finally {
      client.close();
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
