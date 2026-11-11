import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  TransactionCorrelator,
  InMemoryTransactionStorage,
  ResponseBodyResolver,
} from '../../dist/index.js';

// Mock CDPSession for unit tests
function createMockCdpSession(bodyResult = { body: '{"ok":true}', base64Encoded: false }) {
  return {
    send: async (method: string, params?: any) => {
      if (method === 'Network.getResponseBody') {
        return bodyResult;
      }
      return {};
    },
    on: () => {},
    off: () => {},
    detach: async () => {},
  } as any;
}

describe('TransactionCorrelator — Unit Tests', () => {
  it('correlates a normal request-response lifecycle', async () => {
    const storage = new InMemoryTransactionStorage();
    const cdp = createMockCdpSession({ body: '{"user":"john"}', base64Encoded: false });
    const resolver = new ResponseBodyResolver();
    const correlator = new TransactionCorrelator(cdp, storage, resolver);

    // 1. requestWillBeSent
    correlator.handleRequestWillBeSent({
      requestId: 'req-1',
      request: {
        url: 'https://api.luxray.dev/profile',
        method: 'GET',
        headers: { Authorization: 'Bearer token-123' },
      },
      timestamp: 1000,
      wallTime: 1730000000,
    });

    assert.equal(storage.size(), 1);
    const pendingTx = storage.getAll()[0];
    assert.ok(pendingTx);
    assert.equal(pendingTx.status, 'pending');
    assert.equal(pendingTx.request.headers['authorization'], 'Bearer token-123');

    // 2. responseReceived
    correlator.handleResponseReceived({
      requestId: 'req-1',
      timestamp: 1000.1,
      response: {
        url: 'https://api.luxray.dev/profile',
        status: 200,
        statusText: 'OK',
        headers: { 'Content-Type': 'application/json' },
        mimeType: 'application/json',
      },
    });

    // 3. loadingFinished
    await correlator.handleLoadingFinished({
      requestId: 'req-1',
      timestamp: 1000.2,
      encodedDataLength: 15,
    });

    const completedTx = storage.getAll()[0];
    assert.ok(completedTx);
    assert.equal(completedTx.status, 'completed');
    assert.equal(completedTx.response?.status, 200);
    assert.equal(completedTx.response?.body, '{"user":"john"}');
    assert.equal(correlator.getInFlightCount(), 0);
  });

  it('handles loadingFailed and marks transaction as failed', () => {
    const storage = new InMemoryTransactionStorage();
    const cdp = createMockCdpSession();
    const resolver = new ResponseBodyResolver();
    const correlator = new TransactionCorrelator(cdp, storage, resolver);

    correlator.handleRequestWillBeSent({
      requestId: 'req-2',
      request: {
        url: 'https://api.luxray.dev/failing',
        method: 'POST',
        headers: {},
      },
      timestamp: 1000,
      wallTime: 1730000000,
    });

    correlator.handleLoadingFailed({
      requestId: 'req-2',
      timestamp: 1000.05,
      errorText: 'net::ERR_NAME_NOT_RESOLVED',
      canceled: false,
    });

    assert.equal(storage.size(), 1);
    const failedTx = storage.getAll()[0];
    assert.ok(failedTx);
    assert.equal(failedTx.status, 'failed');
    assert.equal(failedTx.error, 'net::ERR_NAME_NOT_RESOLVED');
    assert.equal(correlator.getInFlightCount(), 0);
  });

  it('handles redirect chains by creating distinct linked transactions', () => {
    const storage = new InMemoryTransactionStorage();
    const cdp = createMockCdpSession();
    const resolver = new ResponseBodyResolver();
    const correlator = new TransactionCorrelator(cdp, storage, resolver);

    // Initial hop
    correlator.handleRequestWillBeSent({
      requestId: 'req-redir',
      request: {
        url: 'http://example.com/start',
        method: 'GET',
        headers: {},
      },
      timestamp: 1000,
      wallTime: 1730000000,
    });

    // CDP fires requestWillBeSent again with redirectResponse
    correlator.handleRequestWillBeSent({
      requestId: 'req-redir',
      request: {
        url: 'https://example.com/dest',
        method: 'GET',
        headers: {},
      },
      redirectResponse: {
        url: 'http://example.com/start',
        status: 301,
        statusText: 'Moved Permanently',
        headers: { Location: 'https://example.com/dest' },
        mimeType: 'text/html',
      },
      timestamp: 1000.1,
      wallTime: 1730000000.1,
    });

    assert.equal(storage.size(), 2);
    const all = storage.getAll();
    const redirectHop = all[0];
    const followUpHop = all[1];

    assert.ok(redirectHop);
    assert.ok(followUpHop);
    assert.equal(redirectHop.status, 'completed');
    assert.equal(redirectHop.isRedirect, true);
    assert.equal(redirectHop.response?.status, 301);
    assert.equal(redirectHop.redirectUrl, 'https://example.com/dest');

    assert.equal(followUpHop.status, 'pending');
    assert.equal(followUpHop.request.url, 'https://example.com/dest');
    assert.equal(followUpHop.parentTransactionId, redirectHop.id);
  });
});

