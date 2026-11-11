import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryTransactionStorage } from '../../dist/index.js';
import type { CapturedTransaction } from '@luxray/shared';

function createMockTransaction(id: string, url: string): CapturedTransaction {
  return {
    id,
    status: 'completed',
    request: {
      id,
      url,
      method: 'GET',
      headers: {},
      timestamp: Date.now(),
    },
    timing: {
      startTime: Date.now(),
      endTime: Date.now() + 10,
      durationMs: 10,
    },
  };
}

describe('InMemoryTransactionStorage — Unit Tests', () => {
  it('stores and retrieves transactions by ID', () => {
    const storage = new InMemoryTransactionStorage({ maxCapacity: 10 });
    const tx = createMockTransaction('tx-1', 'https://example.com/api/test');

    storage.save(tx);
    assert.equal(storage.size(), 1);
    assert.deepEqual(storage.get('tx-1'), tx);
  });

  it('enforces maxCapacity and evicts oldest transactions (FIFO/LRU)', () => {
    const storage = new InMemoryTransactionStorage({ maxCapacity: 3 });

    storage.save(createMockTransaction('tx-1', 'https://example.com/1'));
    storage.save(createMockTransaction('tx-2', 'https://example.com/2'));
    storage.save(createMockTransaction('tx-3', 'https://example.com/3'));
    assert.equal(storage.size(), 3);

    // Adding 4th should evict tx-1
    storage.save(createMockTransaction('tx-4', 'https://example.com/4'));
    assert.equal(storage.size(), 3);
    assert.equal(storage.get('tx-1'), undefined);
    assert.ok(storage.get('tx-2'));
    assert.ok(storage.get('tx-3'));
    assert.ok(storage.get('tx-4'));
  });

  it('filters and queries by URL substring', () => {
    const storage = new InMemoryTransactionStorage();
    storage.save(createMockTransaction('tx-1', 'https://api.luxray.dev/users'));
    storage.save(createMockTransaction('tx-2', 'https://api.luxray.dev/orders'));
    storage.save(createMockTransaction('tx-3', 'https://cdn.luxray.dev/asset.png'));

    const apiTxs = storage.getByUrl('api.luxray.dev');
    assert.equal(apiTxs.length, 2);

    const assetTxs = storage.filter((t) => t.request.url.includes('asset.png'));
    assert.equal(assetTxs.length, 1);
    assert.equal(assetTxs[0]?.id, 'tx-3');
  });

  it('notifies subscribers when transactions are saved', () => {
    const storage = new InMemoryTransactionStorage();
    const recorded: string[] = [];

    const unsubscribe = storage.onTransaction((tx) => {
      recorded.push(tx.id);
    });

    storage.save(createMockTransaction('tx-100', 'https://example.com'));
    storage.save(createMockTransaction('tx-101', 'https://example.com'));
    assert.deepEqual(recorded, ['tx-100', 'tx-101']);

    unsubscribe();
    storage.save(createMockTransaction('tx-102', 'https://example.com'));
    assert.deepEqual(recorded, ['tx-100', 'tx-101']);
  });

  it('clears all transactions', () => {
    const storage = new InMemoryTransactionStorage();
    storage.save(createMockTransaction('tx-1', 'https://example.com'));
    assert.equal(storage.size(), 1);
    storage.clear();
    assert.equal(storage.size(), 0);
  });
});

