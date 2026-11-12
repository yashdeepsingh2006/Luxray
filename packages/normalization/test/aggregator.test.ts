import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EndpointAggregator } from '../dist/index.js';
import type { CapturedTransaction } from '@luxray/shared';

function createMockTransaction(opts: {
  id: string;
  url: string;
  method?: string;
  status?: number;
  durationMs?: number;
  timestamp?: number;
}): CapturedTransaction {
  return {
    id: opts.id,
    status: opts.status && opts.status >= 500 ? 'failed' : 'completed',
    request: {
      id: opts.id,
      url: opts.url,
      method: opts.method ?? 'GET',
      headers: {},
      timestamp: opts.timestamp ?? Date.now(),
    },
    response: opts.status
      ? {
          status: opts.status,
          statusText: opts.status === 200 ? 'OK' : 'Error',
          headers: {},
          timestamp: (opts.timestamp ?? Date.now()) + (opts.durationMs ?? 10),
        }
      : undefined,
    timing: {
      startTime: opts.timestamp ?? Date.now(),
      durationMs: opts.durationMs ?? 20,
    },
  };
}

describe('EndpointAggregator — Unit Tests', () => {
  it('aggregates multiple requests to the same parameterized endpoint', () => {
    const aggregator = new EndpointAggregator();

    aggregator.ingest(
      createMockTransaction({
        id: 'tx-1',
        url: 'https://api.luxray.dev/users/123?page=1',
        status: 200,
        durationMs: 40,
        timestamp: 1000,
      })
    );

    aggregator.ingest(
      createMockTransaction({
        id: 'tx-2',
        url: 'https://api.luxray.dev/users/456?page=2',
        status: 200,
        durationMs: 60,
        timestamp: 2000,
      })
    );

    aggregator.ingest(
      createMockTransaction({
        id: 'tx-3',
        url: 'https://api.luxray.dev/users/789',
        status: 404,
        durationMs: 20,
        timestamp: 3000,
      })
    );

    assert.equal(aggregator.size(), 1);
    const agg = aggregator.get('GET https://api.luxray.dev/users/:id');
    assert.ok(agg);

    assert.equal(agg.observationCount, 3);
    assert.equal(agg.firstObservedAt, 1000);
    assert.equal(agg.lastObservedAt, 3000);

    // Status codes
    assert.equal(agg.statusCodes[200], 2);
    assert.equal(agg.statusCodes[404], 1);
    assert.equal(agg.successCount, 2);
    assert.equal(agg.failureCount, 1);

    // Latency statistics
    assert.ok(agg.latency);
    assert.equal(agg.latency.minMs, 20);
    assert.equal(agg.latency.maxMs, 60);
    assert.equal(agg.latency.avgMs, 40);

    // Query parameters: page was in tx-1 and tx-2, but missing in tx-3
    assert.ok(agg.queryParams['page']);
    assert.equal(agg.queryParams['page'].occurrences, 2);
    assert.equal(agg.queryParams['page'].required, false); // not in 100% of observations
    assert.deepEqual(agg.queryParams['page'].types, ['number']);

    // Sample URLs & original transaction retention
    assert.equal(agg.sampleUrls.length, 3);
    assert.equal(agg.transactionIds.length, 3);
    assert.deepEqual(agg.transactionIds, ['tx-1', 'tx-2', 'tx-3']);

    const originalTxs = aggregator.getTransactions(agg.identity.id);
    assert.equal(originalTxs.length, 3);
    assert.equal(originalTxs[0]?.id, 'tx-1');
  });

  it('keeps distinct HTTP methods and hosts separate in aggregates', () => {
    const aggregator = new EndpointAggregator();

    aggregator.ingest(
      createMockTransaction({
        id: 'tx-get',
        url: 'https://api.example.com/users/123',
        method: 'GET',
        status: 200,
      })
    );

    aggregator.ingest(
      createMockTransaction({
        id: 'tx-post',
        url: 'https://api.example.com/users/123',
        method: 'POST',
        status: 201,
      })
    );

    aggregator.ingest(
      createMockTransaction({
        id: 'tx-staging',
        url: 'https://staging.example.com/users/123',
        method: 'GET',
        status: 200,
      })
    );

    assert.equal(aggregator.size(), 3);
    assert.ok(aggregator.get('GET https://api.example.com/users/:id'));
    assert.ok(aggregator.get('POST https://api.example.com/users/:id'));
    assert.ok(aggregator.get('GET https://staging.example.com/users/:id'));
  });

  it('supports findByPath and filter queries', () => {
    const aggregator = new EndpointAggregator();
    aggregator.ingest(createMockTransaction({ id: '1', url: 'https://api.dev/users/1' }));
    aggregator.ingest(createMockTransaction({ id: '2', url: 'https://api.dev/orders/99' }));
    aggregator.ingest(createMockTransaction({ id: '3', url: 'https://api.dev/orders/100' }));

    const orders = aggregator.findByPath('/orders');
    assert.equal(orders.length, 1);
    assert.equal(orders[0]?.observationCount, 2);

    const filtered = aggregator.filter((a) => a.observationCount > 1);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0]?.identity.pathname, '/orders/:id');
  });
});
