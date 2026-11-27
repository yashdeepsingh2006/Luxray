import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type {
  AgentTaskClientMessage,
  AgentTaskOfferMessage,
  AgentTaskServerMessage,
  CrawlPageResult,
} from '@luxray/shared';
import type { AgentClient } from '../dist/client/agent-client.js';
import { SocketTaskStream } from '../dist/client/socket-task-stream.js';

/**
 * The socket transport is the zero-configuration path: the device's existing
 * agent WebSocket carries commands and reports, so no broker credential ever
 * reaches the machine. These tests replace the socket with a recorder.
 */

class FakeAgentClient {
  public connected = true;
  public failSends = false;
  public flushCalls = 0;
  public readonly sent: Array<{ kind: 'report' | 'page'; value: unknown }> = [];
  public handler: ((message: AgentTaskServerMessage) => void) | null = null;

  public isConnected(): boolean {
    return this.connected;
  }

  public async flushOutput(): Promise<void> {
    this.flushCalls += 1;
  }

  public setTaskMessageHandler(
    handler: ((message: AgentTaskServerMessage) => void) | null,
  ): void {
    this.handler = handler;
  }

  public sendTaskMessage(message: AgentTaskClientMessage): boolean {
    if (!this.connected || this.failSends) return false;
    this.sent.push({ kind: 'report', value: message });
    return true;
  }

  public sendTaskPage(page: CrawlPageResult): boolean {
    if (!this.connected || this.failSends) return false;
    this.sent.push({ kind: 'page', value: page });
    return true;
  }

  public emit(message: AgentTaskServerMessage): void {
    this.handler?.(message);
  }
}

function page(): CrawlPageResult {
  return {
    taskId: 'task_1',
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
}

function progress(): AgentTaskClientMessage {
  return {
    type: 'task.progress',
    version: '1.0',
    agentId: 'agent_1',
    taskId: 'task_1',
    leaseId: 'lease_1',
    percent: 25,
    timestamp: Date.now(),
  };
}

describe('SocketTaskStream', () => {
  it('requires an authenticated socket before accepting work', async () => {
    const fake = new FakeAgentClient();
    fake.connected = false;
    const transport = new SocketTaskStream({
      client: fake as unknown as AgentClient,
      handlers: {
        onOffer: () => {},
        onCancel: () => {},
        onPause: () => {},
        onRenewed: () => {},
        onNack: () => {},
      },
    });

    await assert.rejects(transport.connect(), /not connected/);
    assert.equal(fake.handler, null);
    assert.equal(transport.report(progress()), false);
  });

  it('sends reports and pages over the socket and counts accepted frames', async () => {
    const fake = new FakeAgentClient();
    const transport = new SocketTaskStream({
      client: fake as unknown as AgentClient,
      handlers: {
        onOffer: () => {},
        onCancel: () => {},
        onPause: () => {},
        onRenewed: () => {},
        onNack: () => {},
      },
    });

    assert.equal(transport.report(progress()), false);
    await transport.connect();
    assert.equal(transport.isConnected, true);

    assert.equal(transport.report(progress()), true);
    assert.equal(transport.publishPage(page()), true);
    assert.equal(transport.publishedCount, 2);
    assert.deepEqual(
      fake.sent.map((entry) => entry.kind),
      ['report', 'page'],
    );

    // A closed socket must look like a transient gap, not a successful send.
    fake.failSends = true;
    assert.equal(transport.report(progress()), false);
    assert.equal(transport.publishPage(page()), false);
    assert.equal(transport.publishedCount, 2);
  });

  it('routes commands to the executor handlers and ignores unknown types', async () => {
    const fake = new FakeAgentClient();
    const warnings: string[] = [];
    const received: string[] = [];
    const offer = {
      type: 'task.offer',
      version: '1.0',
      agentId: 'agent_1',
      task: { id: 'task_1' },
      leaseId: 'lease_1',
      leaseExpiresAt: Date.now() + 60_000,
      attempt: 1,
      timestamp: Date.now(),
    } as unknown as AgentTaskOfferMessage;

    const transport = new SocketTaskStream({
      client: fake as unknown as AgentClient,
      handlers: {
        onOffer: (message) => received.push(`${message.type}:${message.task.id}`),
        onCancel: (message) => received.push(message.type),
        onPause: (message) => received.push(message.type),
        onRenewed: (message) => received.push(message.type),
        onNack: (message) => received.push(message.type),
      },
      logger: {
        info: () => {},
        warn: (...args: unknown[]) => warnings.push(args.join(' ')),
        error: () => {},
        debug: () => {},
      },
    });

    await transport.connect();
    fake.emit(offer);
    fake.emit({
      type: 'task.cancel',
      version: '1.0',
      taskId: 'task_1',
      leaseId: 'lease_1',
      reason: 'cancelled',
      timestamp: Date.now(),
    });
    fake.emit({
      type: 'task.pause',
      version: '1.0',
      taskId: 'task_1',
      reason: 'paused',
      timestamp: Date.now(),
    });
    fake.emit({
      type: 'task.renewed',
      version: '1.0',
      taskId: 'task_1',
      leaseId: 'lease_1',
      leaseExpiresAt: Date.now() + 60_000,
      timestamp: Date.now(),
    });
    fake.emit({
      type: 'task.nack',
      version: '1.0',
      taskId: 'task_1',
      leaseId: 'lease_1',
      code: 'LEASE_CONFLICT',
      message: 'fenced',
      retryable: false,
      timestamp: Date.now(),
    });
    fake.emit({ type: 'task.from-the-future', version: '1.0' } as unknown as AgentTaskServerMessage);

    assert.deepEqual(received, [
      'task.offer:task_1',
      'task.cancel',
      'task.pause',
      'task.renewed',
      'task.nack',
    ]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? '', /task\.from-the-future/);
  });

  it('detaches on close so an abandoned run receives nothing', async () => {
    const fake = new FakeAgentClient();
    let received = 0;
    const transport = new SocketTaskStream({
      client: fake as unknown as AgentClient,
      handlers: {
        onOffer: () => {
          received += 1;
        },
        onCancel: () => {},
        onPause: () => {},
        onRenewed: () => {},
        onNack: () => {},
      },
    });

    await transport.connect();
    await transport.close();

    // The terminal frame is flushed before the handler is detached, so a
    // report written just before shutdown cannot be lost behind the close.
    assert.equal(fake.flushCalls, 1);
    assert.equal(fake.handler, null);
    assert.equal(transport.isConnected, false);
    assert.equal(transport.report(progress()), false);

    fake.emit({
      type: 'task.offer',
      version: '1.0',
      agentId: 'agent_1',
      task: { id: 'task_1' },
      leaseId: 'lease_1',
      leaseExpiresAt: Date.now() + 60_000,
      attempt: 1,
      timestamp: Date.now(),
    } as unknown as AgentTaskOfferMessage);

    assert.equal(received, 0);
  });
});
