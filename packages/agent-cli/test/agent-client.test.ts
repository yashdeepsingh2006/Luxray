import { test, describe, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import { WebSocketServer, WebSocket } from 'ws';
import { AgentClient } from '../dist/client/agent-client.js';
import type { AgentHeartbeatMessage, AgentRevokedMessage } from '@luxray/shared';

describe('AgentClient', () => {
  let wss: WebSocketServer;
  let serverPort: number;
  let receivedHello: any = null;
  let receivedHeartbeats: AgentHeartbeatMessage[] = [];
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

  after(() => {
    if (latestServerClient) {
      latestServerClient.close();
    }
    wss.close();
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
});
