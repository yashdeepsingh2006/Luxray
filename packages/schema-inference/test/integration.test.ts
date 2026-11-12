import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  createLocalTestServer,
  type LocalTestServer,
} from '../../../apps/capture-worker/test/fixtures/test-server.ts';
import {
  CaptureEngine,
  type CaptureSession,
} from '../../../apps/capture-worker/dist/index.js';
import { EndpointNormalizer } from '@luxray/normalization';
import { SchemaInferenceEngine } from '../dist/index.js';
import type { InferredObjectSchema } from '@luxray/shared';

describe('SchemaInferenceEngine — Real Browser Traffic Integration', () => {
  let server: LocalTestServer;
  let captureEngine: CaptureEngine;
  let session: CaptureSession;
  let schemaEngine: SchemaInferenceEngine;

  before(async () => {
    server = await createLocalTestServer();
    captureEngine = new CaptureEngine({ headless: true });
    await captureEngine.start();
    session = await captureEngine.createCaptureSession(server.origin);

    const normalizer = new EndpointNormalizer();
    schemaEngine = new SchemaInferenceEngine({ normalizer });
  });

  after(async () => {
    if (session) {
      await session.close().catch(() => {});
    }
    if (captureEngine) {
      await captureEngine.stop().catch(() => {});
    }
    if (server) {
      await server.close().catch(() => {});
    }
  });

  it('captures live browser traffic and builds verified request & response schemas', async () => {
    // 1. Trigger live HTTP operations through the browser via Playwright
    await session.page.evaluate(() => (window as any).triggerJson());
    await session.page.evaluate(() => (window as any).triggerHtml());
    await session.page.evaluate(() =>
      (window as any).triggerPost({
        model: 'luxray',
        test: true,
        version: 1,
      })
    );
    await session.page.evaluate(() => (window as any).triggerNotFound());

    // 2. Wait for transactions to reach completed/failed terminal state
    const storage = captureEngine.getStorage();
    const startTime = Date.now();
    while (Date.now() - startTime < 5000) {
      const all = storage.getAll();
      if (
        all.length >= 4 &&
        all.every((t) => t.status === 'completed' || t.status === 'failed')
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }

    const captured = storage.getAll();
    assert.ok(captured.length >= 4, `Expected at least 4 transactions, got ${captured.length}`);

    // 3. Feed live transactions into SchemaInferenceEngine
    for (const tx of captured) {
      schemaEngine.ingestTransaction(tx);
    }

    const aggregates = schemaEngine.getAllAggregates();
    assert.ok(aggregates.length >= 4, `Expected at least 4 endpoint aggregates, got ${aggregates.length}`);
  });

  it('correctly infers both request and response schemas for POST /api/post', () => {
    const endpointId = `POST ${server.origin}/api/post`;
    const agg = schemaEngine.getAggregate(endpointId);
    assert.ok(agg, `Aggregate for ${endpointId} must exist`);

    // Verify Request Schema
    assert.ok(agg.request, 'POST endpoint must have an inferred request schema');
    assert.equal(agg.request.schema.type, 'object');
    const reqObj = agg.request.schema as InferredObjectSchema;
    assert.equal(reqObj.fields.model?.schema.type, 'string');
    assert.equal(reqObj.fields.test?.schema.type, 'boolean');
    assert.equal(reqObj.fields.version?.schema.type, 'integer');
    assert.equal(agg.request.provenance.validJsonObservations, 1);
    assert.ok(agg.request.provenance.transactionIds.length >= 1);
    assert.ok(agg.request.provenance.confidence);

    // Verify Response Schema (HTTP 201 Created) under application/json
    const resp201 = agg.responses[201]?.['application/json'];
    assert.ok(resp201, 'POST endpoint must have a 201 application/json response definition');
    assert.equal(resp201.schema.type, 'object');
    const resObj = resp201.schema as InferredObjectSchema;
    assert.equal(resObj.fields.created?.schema.type, 'boolean');
    assert.equal(resObj.fields.received?.schema.type, 'object');
    assert.equal(resp201.provenance.validJsonObservations, 1);
    assert.ok(resp201.provenance.transactionIds.length >= 1);
    assert.equal(resp201.mediaType, 'application/json');
  });

  it('correctly infers 200 response schema and identifies empty request for GET /api/json', () => {
    const endpointId = `GET ${server.origin}/api/json`;
    const agg = schemaEngine.getAggregate(endpointId);
    assert.ok(agg, `Aggregate for ${endpointId} must exist`);

    // GET request has no body
    assert.equal(agg.request, undefined);

    // Response 200 application/json
    const resp200 = schemaEngine.getResponse(endpointId, 200, 'application/json');
    assert.ok(resp200);
    assert.equal(resp200.schema.type, 'object');
    const resObj = resp200.schema as InferredObjectSchema;
    assert.equal(resObj.fields.status?.schema.type, 'string');
    assert.equal(resObj.fields.message?.schema.type, 'string');
    assert.equal(resObj.fields.count?.schema.type, 'integer');
    assert.equal(resp200.provenance.validJsonObservations, 1);
    assert.ok(resp200.provenance.transactionIds.length >= 1);
  });

  it('correctly records 200 response for GET /api/html without overwriting JSON', () => {
    const endpointId = `GET ${server.origin}/api/html`;
    const agg = schemaEngine.getAggregate(endpointId);
    assert.ok(agg, `Aggregate for ${endpointId} must exist`);

    const respHtml = agg.responses[200]?.['text/html'];
    assert.ok(respHtml, 'Must have text/html response definition for 200');
    assert.equal(respHtml.mediaType, 'text/html');
    assert.equal(respHtml.schema.type, 'any');
    assert.equal(respHtml.provenance.nonJsonObservations, 1);
  });

  it('correctly infers 404 response schema for GET /api/not-found', () => {
    const endpointId = `GET ${server.origin}/api/not-found`;
    const agg = schemaEngine.getAggregate(endpointId);
    assert.ok(agg, `Aggregate for ${endpointId} must exist`);

    const resp404 = agg.responses[404]?.['application/json'];
    assert.ok(resp404, 'Must have a 404 application/json response definition');
    assert.equal(resp404.statusCode, 404);
    assert.equal(resp404.schema.type, 'object');
    const resObj = resp404.schema as InferredObjectSchema;
    assert.equal(resObj.fields.error?.schema.type, 'string');
    assert.equal(resObj.fields.code?.schema.type, 'integer');
    assert.equal(resp404.provenance.validJsonObservations, 1);
  });

  it('safely handles truncated response bodies from capture worker without corrupting schemas', async () => {
    // 1. Create a dedicated capture engine with tight body size bound (1KB)
    const boundedCaptureEngine = new CaptureEngine({
      headless: true,
      maxBodySizeBytes: 1024,
    });
    await boundedCaptureEngine.start();
    const boundedSession = await boundedCaptureEngine.createCaptureSession(server.origin);

    try {
      // 2. Trigger /api/large which returns > 300KB JSON payload
      await boundedSession.page.evaluate(() => (window as any).triggerLarge());

      const storage = boundedCaptureEngine.getStorage();
      const startTime = Date.now();
      while (Date.now() - startTime < 4000) {
        const found = storage.filter((tx) => tx.request.url.includes('/api/large'));
        if (found.length > 0 && found[0]?.status === 'completed') {
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }

      const txs = storage.filter((tx) => tx.request.url.includes('/api/large'));
      assert.ok(txs.length >= 1, 'Should have captured /api/large transaction');
      const largeTx = txs[0]!;

      // Verify that capture worker flagged it as truncated
      assert.equal(largeTx.response?.bodyTruncated, true, 'Capture worker must flag truncated body');

      // 3. Feed the truncated transaction into SchemaInferenceEngine
      const agg = schemaEngine.ingestTransaction(largeTx);
      const endpointId = `GET ${server.origin}/api/large`;
      const resp200 = schemaEngine.getResponse(endpointId, 200, 'application/json');

      assert.ok(resp200, 'Must have response definition for /api/large');
      // Must NOT be treated as a valid complete JSON observation
      assert.equal(resp200.provenance.validJsonObservations, 0);
      assert.equal(resp200.provenance.truncatedObservations, 1);
      assert.equal(resp200.schema.type, 'any');
    } finally {
      await boundedSession.close().catch(() => {});
      await boundedCaptureEngine.stop().catch(() => {});
    }
  });
});
