import { WebSocket } from 'ws';
import { AgentsService } from '../services/agents.service';
import { AgentCryptoService } from '../services/agent-crypto.service';
import { InMemoryAgentRepository } from '../storage/in-memory-agent.repository';
import { AgentsWebSocketServer } from '../gateway/agents-websocket.server';
import type { AgentConnectedMessage, AgentHeartbeatAckMessage, AgentRevokedMessage } from '@luxray/shared';

describe('AgentsWebSocketServer', () => {
  let repository: InMemoryAgentRepository;
  let cryptoService: AgentCryptoService;
  let agentsService: AgentsService;
  let wsServer: AgentsWebSocketServer;
  let testPort: number;

  beforeAll(async () => {
    repository = new InMemoryAgentRepository();
    cryptoService = new AgentCryptoService();
    agentsService = new AgentsService(repository, cryptoService);
    wsServer = new AgentsWebSocketServer(agentsService);
    wsServer.onModuleInit();
    testPort = await wsServer.listen(0, '127.0.0.1', '/v1/agent/socket');
  });

  afterAll(() => {
    wsServer.onModuleDestroy();
  });

  it('should authenticate agent on valid agent.hello and respond with agent.connected', async () => {
    const reg = await agentsService.registerAgent(
      { workspaceId: 'ws_1', name: 'MacBook', platform: 'darwin', arch: 'arm64', version: '0.1.0' },
      'user_1',
    );

    const client = new WebSocket(`ws://127.0.0.1:${testPort}/v1/agent/socket`);

    const connectedMsg = await new Promise<AgentConnectedMessage>((resolve, reject) => {
      client.on('open', () => {
        client.send(
          JSON.stringify({
            type: 'agent.hello',
            version: '1.0',
            agentId: reg.agent.id,
            token: reg.token,
            agentVersion: '0.1.0',
            platform: 'darwin',
            arch: 'arm64',
            timestamp: Date.now(),
          }),
        );
      });

      client.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'agent.connected') {
          resolve(msg);
        }
      });

      client.on('error', reject);
    });

    expect(connectedMsg.type).toBe('agent.connected');
    expect(connectedMsg.agentId).toBe(reg.agent.id);
    expect(connectedMsg.connectionId).toBeDefined();
    expect(connectedMsg.heartbeatIntervalMs).toBe(10000);

    expect(wsServer.isAgentConnected(reg.agent.id)).toBe(true);
    client.close();
  });

  it('should reject agent with invalid token and close socket with 4401', async () => {
    const client = new WebSocket(`ws://127.0.0.1:${testPort}/v1/agent/socket`);

    const closeCode = await new Promise<number>((resolve) => {
      client.on('open', () => {
        client.send(
          JSON.stringify({
            type: 'agent.hello',
            version: '1.0',
            agentId: 'fake_agent_id',
            token: 'lux_agt_0000000000000000000000000000000000000000000000000000000000000000',
            agentVersion: '0.1.0',
            platform: 'darwin',
            arch: 'arm64',
            timestamp: Date.now(),
          }),
        );
      });

      client.on('close', (code) => {
        resolve(code);
      });
    });

    expect(closeCode).toBe(4401);
  });

  it('should immediately reject non-hello messages prior to authentication and close socket', async () => {
    const client = new WebSocket(`ws://127.0.0.1:${testPort}/v1/agent/socket`);

    const closeCode = await new Promise<number>((resolve) => {
      client.on('open', () => {
        // Send heartbeat before agent.hello
        client.send(
          JSON.stringify({
            type: 'agent.heartbeat',
            version: '1.0',
            agentId: 'unauthenticated_agent',
            timestamp: Date.now(),
          }),
        );
      });

      client.on('close', (code) => {
        resolve(code);
      });
    });

    expect(closeCode).toBe(4401);
  });

  it('should exchange heartbeats successfully', async () => {
    const reg = await agentsService.registerAgent(
      { workspaceId: 'ws_1', name: 'Heartbeat Device', platform: 'linux', arch: 'x64', version: '0.1.0' },
      'user_1',
    );

    const client = new WebSocket(`ws://127.0.0.1:${testPort}/v1/agent/socket`);

    const ack = await new Promise<AgentHeartbeatAckMessage>((resolve, reject) => {
      client.on('open', () => {
        client.send(
          JSON.stringify({
            type: 'agent.hello',
            version: '1.0',
            agentId: reg.agent.id,
            token: reg.token,
            agentVersion: '0.1.0',
            platform: 'linux',
            arch: 'x64',
            timestamp: Date.now(),
          }),
        );
      });

      client.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'agent.connected') {
          // Send heartbeat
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
        } else if (msg.type === 'agent.heartbeat.ack') {
          resolve(msg);
        }
      });

      client.on('error', reject);
    });

    expect(ack.type).toBe('agent.heartbeat.ack');
    expect(ack.agentId).toBe(reg.agent.id);
    client.close();
  });

  it('should handle duplicate connections by gracefully terminating the older session', async () => {
    const reg = await agentsService.registerAgent(
      { workspaceId: 'ws_1', name: 'Dupe Device', platform: 'linux', arch: 'x64', version: '0.1.0' },
      'user_1',
    );

    const client1 = new WebSocket(`ws://127.0.0.1:${testPort}/v1/agent/socket`);

    // Wait for client1 to connect
    await new Promise<void>((resolve) => {
      client1.on('open', () => {
        client1.send(
          JSON.stringify({
            type: 'agent.hello',
            version: '1.0',
            agentId: reg.agent.id,
            token: reg.token,
            agentVersion: '0.1.0',
            platform: 'linux',
            arch: 'x64',
            timestamp: Date.now(),
          }),
        );
      });
      client1.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'agent.connected') resolve();
      });
    });

    // Now connect client2 with the same agentId and token
    const client1ClosedPromise = new Promise<{ code: number; reason: string }>((resolve) => {
      client1.on('close', (code, reason) => {
        resolve({ code, reason: reason.toString() });
      });
    });

    const client2 = new WebSocket(`ws://127.0.0.1:${testPort}/v1/agent/socket`);
    await new Promise<void>((resolve) => {
      client2.on('open', () => {
        client2.send(
          JSON.stringify({
            type: 'agent.hello',
            version: '1.0',
            agentId: reg.agent.id,
            token: reg.token,
            agentVersion: '0.1.0',
            platform: 'linux',
            arch: 'x64',
            timestamp: Date.now(),
          }),
        );
      });
      client2.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'agent.connected') resolve();
      });
    });

    // Check that client1 was closed with duplicate connection status code 4009
    const client1Result = await client1ClosedPromise;
    expect(client1Result.code).toBe(4009);

    client2.close();
  });

  it('should immediately terminate active connection when agent is revoked', async () => {
    const reg = await agentsService.registerAgent(
      { workspaceId: 'ws_1', name: 'Revoke Device', platform: 'linux', arch: 'x64', version: '0.1.0' },
      'user_1',
    );

    const client = new WebSocket(`ws://127.0.0.1:${testPort}/v1/agent/socket`);

    await new Promise<void>((resolve) => {
      client.on('open', () => {
        client.send(
          JSON.stringify({
            type: 'agent.hello',
            version: '1.0',
            agentId: reg.agent.id,
            token: reg.token,
            agentVersion: '0.1.0',
            platform: 'linux',
            arch: 'x64',
            timestamp: Date.now(),
          }),
        );
      });
      client.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'agent.connected') resolve();
      });
    });

    const revokedPromise = new Promise<{ msg: AgentRevokedMessage; code: number }>((resolve) => {
      let revokedMsg: AgentRevokedMessage;
      client.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'agent.revoked') {
          revokedMsg = msg;
        }
      });
      client.on('close', (code) => {
        resolve({ msg: revokedMsg, code });
      });
    });

    // Trigger revocation from service
    await agentsService.revokeAgent('ws_1', reg.agent.id, 'admin');

    const result = await revokedPromise;
    expect(result.code).toBe(4401);
    expect(result.msg).toBeDefined();
    expect(result.msg.type).toBe('agent.revoked');
    expect(result.msg.agentId).toBe(reg.agent.id);
  });

  it('should terminate active connection when credentials are rotated', async () => {
    const reg = await agentsService.registerAgent(
      { workspaceId: 'ws_1', name: 'Rotation Device', platform: 'darwin', arch: 'arm64', version: '0.1.0' },
      'user_1',
    );

    const client = new WebSocket(`ws://127.0.0.1:${testPort}/v1/agent/socket`);

    await new Promise<void>((resolve) => {
      client.on('open', () => {
        client.send(
          JSON.stringify({
            type: 'agent.hello',
            version: '1.0',
            agentId: reg.agent.id,
            token: reg.token,
            agentVersion: '0.1.0',
            platform: 'darwin',
            arch: 'arm64',
            timestamp: Date.now(),
          }),
        );
      });
      client.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'agent.connected') resolve();
      });
    });

    const closedPromise = new Promise<number>((resolve) => {
      client.on('close', (code) => resolve(code));
    });

    // Rotate credentials
    await agentsService.rotateCredentials('ws_1', reg.agent.id, 'admin');

    const closeCode = await closedPromise;
    expect(closeCode).toBe(4401);
  });
});
