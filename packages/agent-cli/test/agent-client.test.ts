import { test, describe, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import { WebSocketServer, WebSocket } from 'ws';
import { AgentClient } from '../dist/client/agent-client.js';
import type {
  AgentHeartbeatMessage,
  AgentRevokedMessage,
  AgentTaskOfferMessage,
  AgentTaskServerMessage,
  CrawlPageResult,
} from '@luxray/shared';

describe('AgentClient', () => {
  let wss: WebSocketServer;
  let serverPort: number;
  let receivedHello: any = null;
  let receivedHeartbeats: AgentHeartbeatMessage[] = [];
  let receivedFrames: any[] = [];
  let latestServerClient: WebSocket | null = null;

  before(async () => {
    await new Promise<void>((resolve) => {
      wss = new WebSocketServer({ port: 0, host: '127.0.0.1' }, () => {
        const addr = wss.address();
        serverPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });

      wss.on('connection', (ws) => {
        latestServerClient = ws;
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString());
          receivedFrames.push(msg);
          if (msg.type === 'agent.hello') {
            receivedHello = msg;
            // Send agent.connected
            ws.send(
              JSON.stringify({
                type: 'agent.connected',
                version: '1.0',
                agentId: msg.agentId,
                connectionId: 'conn_test_999',
                heartbeatIntervalMs: 50, // fast heartbeats for unit testing
                timestamp: Date.now(),
              }),
            );
          } else if (msg.type === 'agent.heartbeat') {
            receivedHeartbeats.push(msg);
            // Send heartbeat ack
            ws.send(
              JSON.stringify({
                type: 'agent.heartbeat.ack',
                version: '1.0',
                agentId: msg.agentId,
                receivedAt: Date.now(),
                timestamp: Date.now(),
              }),
            );
          }
        });
      });
    });
  });

  after(async () => {
    for (const client of wss.clients) {
      client.terminate();
    }
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  });

  test('connects and performs hello handshake successfully', async () => {
    const client = new AgentClient({
      wsUrl: `ws://127.0.0.1:${serverPort}`,
      agentId: 'agt_dev_001',
      token: 'lux_agt_mock_token',
      heartbeatIntervalMs: 50,
      autoReconnect: false,
    });

    const connected = await client.connect();
    assert.equal(connected.type, 'agent.connected');
    assert.equal(connected.connectionId, 'conn_test_999');
    assert.equal(client.getState(), 'connected');
    assert.ok(receivedHello);
    assert.equal(receivedHello.agentId, 'agt_dev_001');
    assert.equal(receivedHello.token, 'lux_agt_mock_token');

    // Wait for at least one heartbeat
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(receivedHeartbeats.length >= 1);
    assert.equal(receivedHeartbeats[0]?.agentId, 'agt_dev_001');

    client.disconnect();
    assert.equal(client.getState(), 'stopped');
  });

  test('halts reconnecting when agent is revoked', async () => {
    let revocationReceived = false;

    const client = new AgentClient({
      wsUrl: `ws://127.0.0.1:${serverPort}`,
      agentId: 'agt_revoked_002',
      token: 'lux_agt_revoked_token',
      heartbeatIntervalMs: 100,
      autoReconnect: true,
      onRevoked: (msg) => {
        revocationReceived = true;
      },
    });

    await client.connect();
    assert.equal(client.getState(), 'connected');

    // Push revocation from server
    if (latestServerClient) {
      const revokedMsg: AgentRevokedMessage = {
        type: 'agent.revoked',
        version: '1.0',
        agentId: 'agt_revoked_002',
        reason: 'Revoked by workspace administrator',
        timestamp: Date.now(),
      };
      latestServerClient.send(JSON.stringify(revokedMsg));
    }

    // Wait for event loop to process
    await new Promise((r) => setTimeout(r, 100));

    assert.equal(revocationReceived, true);
    assert.equal(client.getState(), 'revoked');

    client.disconnect();
  });

  test('sends task reports and pages over the authenticated socket', async () => {
    const client = new AgentClient({
      wsUrl: `ws://127.0.0.1:${serverPort}`,
      agentId: 'agt_tasks_003',
      token: 'lux_agt_mock_token',
      heartbeatIntervalMs: 60_000,
      autoReconnect: false,
    });

    await client.connect();
    receivedFrames = [];

    const page: CrawlPageResult = {
      taskId: 'task_socket_1',
      attempt: 1,
      sequence: 1,
      url: 'https://example.test/',
      depth: 0,
      httpStatus: 200,
      title: 'Example',
      fingerprint: 'fp_1',
      duplicateOf: null,
      linksFound: 0,
      transactions: 0,
      durationMs: 12,
      observedAt: 1_700_000_000_000,
      error: null,
      authRequired: false,
    };

    assert.equal(
      client.sendTaskMessage({
        type: 'task.progress',
        version: '1.0',
        agentId: 'agt_tasks_003',
        taskId: 'task_socket_1',
        leaseId: 'lease_1',
        percent: 50,
        timestamp: Date.now(),
      }),
      true,
    );
    assert.equal(client.sendTaskPage(page), true);

    await new Promise((r) => setTimeout(r, 100));

    assert.deepEqual(
      receivedFrames
        .filter((frame) => frame.type.startsWith('task.'))
        .map((frame) => frame.type),
      ['task.progress', 'task.page'],
    );
    assert.equal(receivedFrames[1]?.agentId, 'agt_tasks_003');
    assert.equal(receivedFrames[1]?.page?.taskId, 'task_socket_1');

    await client.disconnect();
    assert.equal(
      client.sendTaskMessage({
        type: 'task.ack',
        version: '1.0',
        agentId: 'agt_tasks_003',
        taskId: 'task_socket_1',
        leaseId: 'lease_1',
        timestamp: Date.now(),
      }),
      false,
    );
  });

  test('dispatches task commands to the registered handler', async () => {
    const client = new AgentClient({
      wsUrl: `ws://127.0.0.1:${serverPort}`,
      agentId: 'agt_tasks_004',
      token: 'lux_agt_mock_token',
      heartbeatIntervalMs: 60_000,
      autoReconnect: false,
    });

    const received: AgentTaskServerMessage[] = [];
    let resolveOffer: (message: AgentTaskOfferMessage) => void = () => {};
    const offerReceived = new Promise<AgentTaskOfferMessage>((resolve) => {
      resolveOffer = resolve;
    });

    client.setTaskMessageHandler((message) => {
      received.push(message);
      if (message.type === 'task.offer') resolveOffer(message);
    });

    await client.connect();

    const offer: AgentTaskOfferMessage = {
      type: 'task.offer',
      version: '1.0',
      agentId: 'agt_tasks_004',
      task: {
        id: 'task_socket_2',
        workspaceId: 'ws_1',
        createdBy: 'user_1',
        jobType: 'TEST',
        startUrl: 'https://example.test/',
        name: null,
        explorationStatus: 'INITIALIZING',
        assignedAgentId: 'agt_tasks_004',
        leaseId: 'lease_2',
        leaseExpiresAt: Date.now() + 60_000,
        attempts: 1,
        acknowledgedAt: null,
        startedAt: null,
        completedAt: null,
        error: null,
        summary: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      } as unknown as AgentTaskOfferMessage['task'],
      leaseId: 'lease_2',
      leaseExpiresAt: Date.now() + 60_000,
      attempt: 1,
      timestamp: Date.now(),
    };

    latestServerClient?.send(JSON.stringify(offer));
    latestServerClient?.send(
      JSON.stringify({
        type: 'task.cancel',
        version: '1.0',
        taskId: 'task_socket_2',
        leaseId: 'lease_2',
        reason: 'test cancel',
        timestamp: Date.now(),
      }),
    );

    await offerReceived;
    await new Promise((r) => setTimeout(r, 50));

    assert.deepEqual(
      received.map((message) => message.type),
      ['task.offer', 'task.cancel'],
    );

    client.setTaskMessageHandler(null);
    await client.disconnect();
  });
});
