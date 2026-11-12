import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createLocalTestServer, type LocalTestServer } from '../../../apps/capture-worker/test/fixtures/test-server.ts';
import { CaptureEngine, type CaptureSession } from '../../../apps/capture-worker/dist/index.js';
import { EndpointAggregator } from '../dist/index.js';

describe('Endpoint Normalization & Aggregation Engine — Real Browser Traffic Integration', () => {
  let server: LocalTestServer;
  let engine: CaptureEngine;
  let session: CaptureSession;
  const aggregator = new EndpointAggregator();

  before(async () => {
    server = await createLocalTestServer();
    engine = new CaptureEngine({ headless: true });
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

  it('captures live browser traffic and feeds it into the Endpoint Aggregator', async () => {
    // 1. Trigger multiple calls with different query parameters to verify endpoint grouping
    await session.page.evaluate(() => (window as any).triggerConcurrent(3));

    // 2. Trigger distinct endpoints (GET, POST, 404, delayed)
    await session.page.evaluate(() => (window as any).triggerJson());
    await session.page.evaluate(() => (window as any).triggerPost({ model: 'luxray', test: true }));
    await session.page.evaluate(() => (window as any).triggerNotFound());
    await session.page.evaluate(() => (window as any).triggerDelayed());

    // Wait for all 7 requests to fully finish (completed or failed)
    const storage = engine.getStorage();
    const start = Date.now();
    while (Date.now() - start < 5000) {
      const all = storage.getAll();
      if (
        all.length >= 7 &&
        all.every((t) => t.status === 'completed' || t.status === 'failed')
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }

    const rawTransactions = storage.getAll();
    assert.ok(rawTransactions.length >= 7, `Expected >= 7 captured transactions, got ${rawTransactions.length}`);

    // Ingest all real captured transactions into the normalization engine
    aggregator.ingestBatch(rawTransactions);

    assert.ok(aggregator.size() >= 5, `Expected >= 5 unique endpoints, got ${aggregator.size()}`);
  });

  it('groups multiple requests with different query parameters into a single endpoint identity', () => {
    const concurrentAgg = aggregator.findByPath('/api/concurrent')[0];
    assert.ok(concurrentAgg, 'Should find /api/concurrent aggregate');

    assert.equal(concurrentAgg.identity.origin, server.origin);
    assert.equal(concurrentAgg.identity.method, 'GET');
    assert.equal(concurrentAgg.identity.pathname, '/api/concurrent');
    assert.equal(concurrentAgg.identity.id, `GET ${server.origin}/api/concurrent`);

    // The 3 concurrent calls must be grouped under this single endpoint
    assert.equal(concurrentAgg.observationCount, 3);
    assert.equal(concurrentAgg.statusCodes[200], 3);
    assert.equal(concurrentAgg.successCount, 3);
    assert.equal(concurrentAgg.failureCount, 0);

    // Query parameters: "id" was sent with values 0, 1, 2
    assert.ok(concurrentAgg.queryParams['id']);
    assert.equal(concurrentAgg.queryParams['id'].occurrences, 3);
    assert.equal(concurrentAgg.queryParams['id'].required, true);
    assert.deepEqual(concurrentAgg.queryParams['id'].types, ['number']);
  });

  it('keeps distinct endpoints separate in identity and metrics', () => {
    const jsonAgg = aggregator.findByPath('/api/json')[0];
    const postAgg = aggregator.findByPath('/api/post')[0];
    const notFoundAgg = aggregator.findByPath('/api/not-found')[0];
    const delayedAgg = aggregator.findByPath('/api/delayed')[0];

    assert.ok(jsonAgg);
    assert.ok(postAgg);
    assert.ok(notFoundAgg);
    assert.ok(delayedAgg);

    // Methods
    assert.equal(jsonAgg.identity.method, 'GET');
    assert.equal(postAgg.identity.method, 'POST');

    // Status code verification
    assert.equal(jsonAgg.statusCodes[200], 1);
    assert.equal(postAgg.statusCodes[201], 1);
    assert.equal(notFoundAgg.statusCodes[404], 1);
    assert.equal(notFoundAgg.failureCount, 1);
    assert.equal(notFoundAgg.successCount, 0);

    // Latency metrics on real network delayed call
    assert.ok(delayedAgg.latency);
    assert.ok(delayedAgg.latency.avgMs >= 70, `Expected avgMs >= 70, got ${delayedAgg.latency.avgMs}`);
  });

  it('retains access to all underlying raw captured transactions', () => {
    const allAggregates = aggregator.getAll();
    for (const agg of allAggregates) {
      const rawTxs = aggregator.getTransactions(agg.identity.id);
      assert.equal(rawTxs.length, agg.observationCount);
      for (const tx of rawTxs) {
        assert.ok(tx.id, 'Transaction must retain its unique ID');
        assert.ok(tx.request.url, 'Transaction must retain original URL');
      }
    }
  });
});
