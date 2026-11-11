import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createLocalTestServer, type LocalTestServer } from './fixtures/test-server.ts';
import {
  CaptureEngine,
  InMemoryTransactionStorage,
  type CaptureSession,
} from '../dist/index.js';
import type { CapturedTransaction } from '@luxray/shared';

// Helper to poll for asynchronous transaction completion
async function waitForTransaction(
  storage: InMemoryTransactionStorage,
  predicate: (tx: CapturedTransaction) => boolean,
  timeoutMs = 5000
): Promise<CapturedTransaction> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = storage.getAll().find(predicate);
    if (found && (found.status === 'completed' || found.status === 'failed')) {
      return found;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timeout (${timeoutMs}ms) waiting for transaction matching predicate.`);
}

describe('Browser Traffic Capture Engine — Integration Test Suite', () => {
  let server: LocalTestServer;
  let engine: CaptureEngine;
  let storage: InMemoryTransactionStorage;
  let session: CaptureSession;

  before(async () => {
    server = await createLocalTestServer();
    storage = new InMemoryTransactionStorage({ maxCapacity: 200 });
    engine = new CaptureEngine({
      headless: true,
      storage,
      maxBodySizeBytes: 2 * 1024 * 1024,
    });

    await engine.start();
    session = await engine.createCaptureSession(server.origin);
  });

  after(async () => {
    if (session) {
      await session.close().catch(() => {});
    }
    if (engine) {
      await engine.stop().catch(() => {});
    }
    if (server) {
      await server.close().catch(() => {});
    }
  });

  it('Scenario 1: Captures standard JSON HTTP response', async () => {
    await session.page.evaluate(() => (window as any).triggerJson());

    const tx = await waitForTransaction(
      storage,
      (t) => t.request.url.includes('/api/json') && !t.isRedirect
    );

    assert.equal(tx.status, 'completed');
    assert.equal(tx.request.method, 'GET');
    assert.equal(tx.response?.status, 200);
    assert.match(tx.response?.headers['content-type'] ?? '', /application\/json/i);
    assert.ok(tx.response?.body, 'Response body should be captured');

    const parsed = JSON.parse(tx.response.body!);
    assert.equal(parsed.status, 'ok');
    assert.equal(parsed.count, 42);
    assert.ok(tx.timing.durationMs !== undefined && tx.timing.durationMs >= 0);
  });

  it('Scenario 2: Captures HTML response with text body', async () => {
    await session.page.evaluate(() => (window as any).triggerHtml());

    const tx = await waitForTransaction(storage, (t) => t.request.url.includes('/api/html'));

    assert.equal(tx.status, 'completed');
    assert.equal(tx.response?.status, 200);
    assert.match(tx.response?.headers['content-type'] ?? '', /text\/html/i);
    assert.match(tx.response?.body ?? '', /API Documentation Snapshot/);
  });

  it('Scenario 3: Captures POST request with JSON payload and 201 response', async () => {
    const postPayload = { platform: 'Luxray', version: '1.0.0', active: true };
    await session.page.evaluate((data) => (window as any).triggerPost(data), postPayload);

    const tx = await waitForTransaction(storage, (t) => t.request.url.includes('/api/post'));

    assert.equal(tx.status, 'completed');
    assert.equal(tx.request.method, 'POST');
    assert.ok(tx.request.postData, 'Request postData should be captured');

    const sentData = JSON.parse(tx.request.postData!);
    assert.deepEqual(sentData, postPayload);

    assert.equal(tx.response?.status, 201);
    assert.ok(tx.response?.body);
    const responseData = JSON.parse(tx.response.body!);
    assert.equal(responseData.created, true);
    assert.deepEqual(responseData.received, postPayload);
  });

  it('Scenario 4: Captures HTTP 404 Not Found response', async () => {
    await session.page.evaluate(() => (window as any).triggerNotFound());

    const tx = await waitForTransaction(storage, (t) => t.request.url.includes('/api/not-found'));

    assert.equal(tx.status, 'completed');
    assert.equal(tx.response?.status, 404);
    assert.ok(tx.response?.body);
    const body = JSON.parse(tx.response.body!);
    assert.equal(body.code, 404);
  });

  it('Scenario 5: Captures delayed response with accurate duration tracking', async () => {
    await session.page.evaluate(() => (window as any).triggerDelayed());

    const tx = await waitForTransaction(storage, (t) => t.request.url.includes('/api/delayed'));

    assert.equal(tx.status, 'completed');
    assert.equal(tx.response?.status, 200);
    assert.ok(
      tx.timing.durationMs !== undefined && tx.timing.durationMs >= 70,
      `Duration (${tx.timing.durationMs}ms) should reflect server delay (>= 70ms)`
    );
  });

  it('Scenario 6: Accurately captures HTTP redirect chain (302 -> 200)', async () => {
    await session.page.evaluate(() => (window as any).triggerRedirect());

    // 1. Redirect hop transaction
    const redirectTx = await waitForTransaction(
      storage,
      (t) => t.request.url.includes('/api/redirect') && t.isRedirect === true
    );

    assert.equal(redirectTx.status, 'completed');
    assert.equal(redirectTx.isRedirect, true);
    assert.equal(redirectTx.response?.status, 302);
    assert.ok(redirectTx.redirectUrl?.includes('/api/json'), 'Redirect URL should point to /api/json');

    // 2. Follow-up target transaction
    const targetTx = await waitForTransaction(
      storage,
      (t) => t.request.url.includes('/api/json') && t.status === 'completed'
    );
    assert.equal(targetTx.response?.status, 200);
  });

  it('Scenario 7: Captures failed / network aborted requests with failure reason', async () => {
    await session.page.evaluate(() => (window as any).triggerFailed());

    const failedTx = await waitForTransaction(storage, (t) => t.request.url.includes('/api/abort'));

    assert.equal(failedTx.status, 'failed');
    assert.ok(failedTx.error, 'Failed transaction should specify error reason');
    assert.ok(
      failedTx.error.includes('net::ERR') || failedTx.error.includes('failed'),
      `Error should be a network error: ${failedTx.error}`
    );
  });

  it('Scenario 8: Disentangles multiple concurrent requests without data cross-contamination', async () => {
    const concurrentCount = 5;
    await session.page.evaluate((count) => (window as any).triggerConcurrent(count), concurrentCount);

    const start = Date.now();
    let concurrentTxs: CapturedTransaction[] = [];
    while (Date.now() - start < 5000) {
      concurrentTxs = storage.filter(
        (t) => t.request.url.includes('/api/concurrent') && t.status === 'completed'
      );
      if (concurrentTxs.length >= concurrentCount) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.equal(concurrentTxs.length, concurrentCount);

    // Verify each transaction has unique ID and correct matched response body
    const seenIds = new Set<string>();
    const seenIndices = new Set<string>();

    for (const tx of concurrentTxs) {
      assert.ok(!seenIds.has(tx.id), `Transaction ID ${tx.id} must be unique`);
      seenIds.add(tx.id);

      assert.equal(tx.response?.status, 200);
      assert.ok(tx.response?.body);
      const parsed = JSON.parse(tx.response.body!);

      assert.ok(parsed.concurrentId !== undefined);
      seenIndices.add(String(parsed.concurrentId));

      const urlObj = new URL(tx.request.url);
      const queryId = urlObj.searchParams.get('id');
      assert.equal(
        String(parsed.concurrentId),
        queryId,
        'Response concurrentId must correlate exactly with request URL query parameter'
      );
    }

    assert.equal(seenIndices.size, concurrentCount, 'All concurrent request IDs must be represented');
  });

  it('Scenario 9: Handles empty response body (204 No Content) gracefully', async () => {
    await session.page.evaluate(() => (window as any).triggerEmpty());

    const tx = await waitForTransaction(storage, (t) => t.request.url.includes('/api/empty'));

    assert.equal(tx.status, 'completed');
    assert.equal(tx.response?.status, 204);
    assert.ok(!tx.response?.body, '204 response body should be null or empty');
  });

  it('Scenario 10: Captures large response payloads correctly without corruption', async () => {
    await session.page.evaluate(() => (window as any).triggerLarge());

    const tx = await waitForTransaction(storage, (t) => t.request.url.includes('/api/large'));

    assert.equal(tx.status, 'completed');
    assert.equal(tx.response?.status, 200);
    assert.ok(tx.response?.body);

    const parsedArray = JSON.parse(tx.response.body!);
    assert.ok(Array.isArray(parsedArray));
    assert.equal(parsedArray.length, 1200);
    assert.equal(parsedArray[0].id, 0);
    assert.equal(parsedArray[1199].id, 1199);
  });

  it('Enforces in-memory storage capacity and query methods', () => {
    const total = storage.size();
    assert.ok(total >= 10, `Expected at least 10 stored transactions, got ${total}`);

    const jsonTxs = storage.getByUrl('/api/json');
    assert.ok(jsonTxs.length >= 1);

    const filtered = storage.filter((t) => t.response?.status === 404);
    assert.ok(filtered.length >= 1);
  });
});
