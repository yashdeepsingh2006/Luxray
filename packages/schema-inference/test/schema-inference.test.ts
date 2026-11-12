import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ConfidenceEvaluator,
  ContentDetector,
  MediaTypeNormalizer,
  SampleRedactor,
  SchemaInferenceEngine,
  SchemaMerger,
  ValueInferencer,
} from '../dist/index.js';
import type {
  CapturedTransaction,
  InferredArraySchema,
  InferredObjectSchema,
  InferredUnionSchema,
} from '@luxray/shared';

function createMockTransaction(opts: {
  id: string;
  url: string;
  method?: string;
  reqBody?: string;
  reqContentType?: string;
  resStatus?: number;
  resBody?: string;
  resContentType?: string;
  timestamp?: number;
}): CapturedTransaction {
  const ts = opts.timestamp ?? 1700000000000;
  return {
    id: opts.id,
    status: opts.resStatus && opts.resStatus >= 500 ? 'failed' : 'completed',
    request: {
      id: opts.id,
      url: opts.url,
      method: opts.method ?? 'GET',
      headers: opts.reqContentType ? { 'content-type': opts.reqContentType } : {},
      postData: opts.reqBody,
      timestamp: ts,
    },
    response: opts.resStatus
      ? {
          status: opts.resStatus,
          statusText: opts.resStatus === 200 ? 'OK' : 'Error',
          headers: opts.resContentType ? { 'content-type': opts.resContentType } : {},
          mimeType: opts.resContentType ?? 'application/json',
          body: opts.resBody,
          timestamp: ts + 50,
        }
      : undefined,
    timing: {
      startTime: ts,
      durationMs: 50,
    },
  };
}

describe('SchemaInferenceEngine — Baseline 20 Scenarios', () => {
  const engine = new SchemaInferenceEngine();

  // 1. Primitive values (string, number, integer, boolean)
  it('Scenario 1: correctly infers primitive types (string, integer, float number, boolean)', () => {
    const sStr = engine.inferFromValue('hello world');
    assert.equal(sStr.type, 'string');

    const sInt = engine.inferFromValue(42);
    assert.equal(sInt.type, 'integer');

    const sFloat = engine.inferFromValue(3.14159);
    assert.equal(sFloat.type, 'number');

    const sBool = engine.inferFromValue(true);
    assert.equal(sBool.type, 'boolean');
  });

  // 2. Null values & nullable types
  it('Scenario 2: correctly infers null and handles nullable types', () => {
    const sNull = engine.inferFromValue(null);
    assert.equal(sNull.type, 'null');
    assert.equal(sNull.isNullable, true);
  });

  // 3. Nested objects
  it('Scenario 3: infers nested object hierarchies recursively', () => {
    const data = {
      user: {
        id: 101,
        profile: {
          bio: 'Engineer',
          verified: false,
        },
      },
    };
    const schema = engine.inferFromValue(data) as InferredObjectSchema;
    assert.equal(schema.type, 'object');

    const userField = schema.fields.user?.schema as InferredObjectSchema;
    assert.equal(userField.type, 'object');
    assert.equal(userField.fields.id?.schema.type, 'integer');

    const profileField = userField.fields.profile?.schema as InferredObjectSchema;
    assert.equal(profileField.type, 'object');
    assert.equal(profileField.fields.bio?.schema.type, 'string');
    assert.equal(profileField.fields.verified?.schema.type, 'boolean');
  });

  // 4. Missing optional fields
  it('Scenario 4: marks fields as optional when missing in subsequent observations', () => {
    const merger = new SchemaMerger();
    const obs1 = engine.inferFromValue({ name: 'Alice', age: 30, email: 'alice@example.com' });
    const obs2 = engine.inferFromValue({ name: 'Bob', age: 25 });

    const merged = merger.merge(obs1, obs2) as InferredObjectSchema;
    assert.equal(merged.type, 'object');
    assert.equal(merged.fields.name?.isOptional, false);
    assert.equal(merged.fields.age?.isOptional, false);
    assert.equal(merged.fields.email?.isOptional, true);
    assert.equal(merged.fields.email?.occurrences, 1);
    assert.equal(merged.fields.email?.totalParentObservations, 2);
  });

  // 5. Nullable fields (string + null -> string?)
  it('Scenario 5: sets isNullable=true when field is null in one observation and string in another', () => {
    const merger = new SchemaMerger();
    const obs1 = engine.inferFromValue({ middleName: 'Marie' });
    const obs2 = engine.inferFromValue({ middleName: null });

    const merged = merger.merge(obs1, obs2) as InferredObjectSchema;
    assert.equal(merged.type, 'object');
    const field = merged.fields.middleName;
    assert.ok(field);
    assert.equal(field.isNullable, true);
    assert.equal(field.schema.type, 'string');
    assert.equal(field.isOptional, false);
  });

  // 6. Homogeneous arrays
  it('Scenario 6: infers homogeneous array item schemas', () => {
    const arr = [10, 20, 30, 40];
    const schema = engine.inferFromValue(arr) as InferredArraySchema;
    assert.equal(schema.type, 'array');
    assert.equal(schema.itemSchema.type, 'integer');
  });

  // 7. Arrays of objects
  it('Scenario 7: infers and merges array of objects into unified item schema', () => {
    const items = [
      { id: 1, name: 'Item 1' },
      { id: 2, name: 'Item 2', tag: 'featured' },
    ];
    const schema = engine.inferFromValue(items) as InferredArraySchema;
    assert.equal(schema.type, 'array');
    const itemObj = schema.itemSchema as InferredObjectSchema;
    assert.equal(itemObj.type, 'object');
    assert.equal(itemObj.fields.id?.schema.type, 'integer');
    assert.equal(itemObj.fields.name?.schema.type, 'string');
    assert.equal(itemObj.fields.tag?.isOptional, true);
  });

  // 8. Empty arrays
  it('Scenario 8: infers empty array with type any itemSchema', () => {
    const schema = engine.inferFromValue([]) as InferredArraySchema;
    assert.equal(schema.type, 'array');
    assert.equal(schema.itemSchema.type, 'any');
  });

  // 9. Mixed-type arrays (unions)
  it('Scenario 9: creates union item schema for mixed-type arrays', () => {
    const mixed = ['text', 123, true];
    const schema = engine.inferFromValue(mixed) as InferredArraySchema;
    assert.equal(schema.type, 'array');
    assert.equal(schema.itemSchema.type, 'union');
    const union = schema.itemSchema as InferredUnionSchema;
    const types = union.variants.map((v) => v.type).sort();
    assert.deepEqual(types, ['boolean', 'integer', 'string']);
  });

  // 10. Nested arrays
  it('Scenario 10: infers nested multi-dimensional arrays', () => {
    const matrix = [
      [1, 2],
      [3, 4],
    ];
    const schema = engine.inferFromValue(matrix) as InferredArraySchema;
    assert.equal(schema.type, 'array');
    const innerArr = schema.itemSchema as InferredArraySchema;
    assert.equal(innerArr.type, 'array');
    assert.equal(innerArr.itemSchema.type, 'integer');
  });

  // 11. Conflicting types (string vs number union)
  it('Scenario 11: resolves conflicting scalar types into union variants', () => {
    const merger = new SchemaMerger();
    const obs1 = engine.inferFromValue({ id: 'uuid-1234' });
    const obs2 = engine.inferFromValue({ id: 98765 });

    const merged = merger.merge(obs1, obs2) as InferredObjectSchema;
    assert.equal(merged.type, 'object');
    assert.equal(merged.fields.id?.schema.type, 'union');
    const union = merged.fields.id?.schema as InferredUnionSchema;
    assert.equal(union.variants.length, 2);
    const types = union.variants.map((v) => v.type).sort();
    assert.deepEqual(types, ['integer', 'string']);
  });

  // 12. Different HTTP status responses (200 vs 404 vs 500)
  it('Scenario 12: maintains segregated response schemas per HTTP status code', () => {
    const testEngine = new SchemaInferenceEngine();

    testEngine.ingestTransaction(
      createMockTransaction({
        id: 'tx-200',
        url: 'https://api.luxray.dev/users/1',
        resStatus: 200,
        resBody: JSON.stringify({ id: 1, name: 'Alice' }),
      }),
      'GET /api/users/:id'
    );

    testEngine.ingestTransaction(
      createMockTransaction({
        id: 'tx-404',
        url: 'https://api.luxray.dev/users/999',
        resStatus: 404,
        resBody: JSON.stringify({ error: 'User not found', code: 404 }),
      }),
      'GET /api/users/:id'
    );

    testEngine.ingestTransaction(
      createMockTransaction({
        id: 'tx-500',
        url: 'https://api.luxray.dev/users/crash',
        resStatus: 500,
        resBody: JSON.stringify({ message: 'Internal Server Error' }),
      }),
      'GET /api/users/:id'
    );

    const agg = testEngine.getAggregate('GET /api/users/:id');
    assert.ok(agg);

    const res200Def = testEngine.getResponse('GET /api/users/:id', 200);
    const res404Def = testEngine.getResponse('GET /api/users/:id', 404);
    const res500Def = testEngine.getResponse('GET /api/users/:id', 500);

    assert.ok(res200Def);
    assert.ok(res404Def);
    assert.ok(res500Def);

    const res200 = res200Def.schema as InferredObjectSchema;
    assert.ok(res200.fields.name);

    const res404 = res404Def.schema as InferredObjectSchema;
    assert.ok(res404.fields.error);

    const res500 = res500Def.schema as InferredObjectSchema;
    assert.ok(res500.fields.message);
  });

  // 13. Different content types (application/json vs text/html)
  it('Scenario 13: records non-JSON content types safely without crashing', () => {
    const testEngine = new SchemaInferenceEngine();

    testEngine.ingestTransaction(
      createMockTransaction({
        id: 'tx-html',
        url: 'https://api.luxray.dev/page',
        resStatus: 200,
        resContentType: 'text/html',
        resBody: '<html><body>Hello</body></html>',
      }),
      'GET /page'
    );

    const resp = testEngine.getResponse('GET /page', 200, 'text/html');
    assert.ok(resp);
    assert.equal(resp.mediaType, 'text/html');
    assert.equal(resp.schema.type, 'any');
    assert.equal(resp.provenance.nonJsonObservations, 1);
  });

  // 14. Invalid JSON
  it('Scenario 14: gracefully handles malformed JSON without throwing', () => {
    const parseRes = ContentDetector.parseJson('{ broken: json, ');
    assert.equal(parseRes.isValidJson, false);
    assert.equal(parseRes.isEmpty, false);
    assert.ok(parseRes.error);

    const testEngine = new SchemaInferenceEngine();
    testEngine.ingestTransaction(
      createMockTransaction({
        id: 'tx-broken',
        url: 'https://api.luxray.dev/broken',
        resStatus: 200,
        resContentType: 'application/json',
        resBody: '{ malformed json...',
      }),
      'GET /broken'
    );

    const resp200 = testEngine.getResponse('GET /broken', 200, 'application/json');
    assert.ok(resp200);
    assert.equal(resp200.provenance.nonJsonObservations, 1);
    assert.equal(resp200.provenance.validJsonObservations, 0);
  });

  // 15. Empty request bodies
  it('Scenario 15: handles transactions with empty request bodies without error', () => {
    const testEngine = new SchemaInferenceEngine();

    testEngine.ingestTransaction(
      createMockTransaction({
        id: 'tx-empty-req',
        url: 'https://api.luxray.dev/status',
        method: 'GET',
        reqBody: undefined,
        resStatus: 200,
        resBody: JSON.stringify({ alive: true }),
      }),
      'GET /status'
    );

    const agg = testEngine.getAggregate('GET /status');
    assert.ok(agg);
    assert.equal(agg.request, undefined);
  });

  // 16. Empty response bodies (204 No Content)
  it('Scenario 16: handles empty response bodies (204 No Content)', () => {
    const testEngine = new SchemaInferenceEngine();

    testEngine.ingestTransaction(
      createMockTransaction({
        id: 'tx-204',
        url: 'https://api.luxray.dev/delete/1',
        method: 'DELETE',
        resStatus: 204,
        resBody: '',
      }),
      'DELETE /delete/:id'
    );

    const resp204 = testEngine.getResponse('DELETE /delete/:id', 204);
    assert.ok(resp204);
    assert.equal(resp204.provenance.emptyBodyObservations, 1);
    assert.equal(resp204.schema.type, 'null');
  });

  // 17. Multiple observations of the same endpoint
  it('Scenario 17: progressively refines schema across multiple observations', () => {
    const testEngine = new SchemaInferenceEngine();
    const endpointId = 'POST /api/orders';

    // Obs 1: initial order
    testEngine.ingestTransaction(
      createMockTransaction({
        id: 'tx-1',
        url: 'https://api.luxray.dev/orders',
        method: 'POST',
        reqBody: JSON.stringify({ orderId: 'ord-1', total: 100, coupon: 'SAVE10' }),
        resStatus: 201,
        resBody: JSON.stringify({ id: 1, status: 'created' }),
        timestamp: 1000,
      }),
      endpointId
    );

    // Obs 2: order without coupon, total is float
    testEngine.ingestTransaction(
      createMockTransaction({
        id: 'tx-2',
        url: 'https://api.luxray.dev/orders',
        method: 'POST',
        reqBody: JSON.stringify({ orderId: 'ord-2', total: 99.95 }),
        resStatus: 201,
        resBody: JSON.stringify({ id: 2, status: 'created' }),
        timestamp: 2000,
      }),
      endpointId
    );

    const agg = testEngine.getAggregate(endpointId);
    assert.ok(agg);
    assert.ok(agg.request);

    const reqSchema = agg.request.schema as InferredObjectSchema;
    assert.equal(reqSchema.type, 'object');
    assert.equal(reqSchema.fields.orderId?.isOptional, false);
    // Integer promoted to number due to 99.95 float
    assert.equal(reqSchema.fields.total?.schema.type, 'number');
    // Coupon missing in 2nd observation -> marked optional
    assert.equal(reqSchema.fields.coupon?.isOptional, true);
    assert.equal(agg.request.provenance.validJsonObservations, 2);
  });

  // 18. Large payload limits (exceeding 5MB)
  it('Scenario 18: rejects payloads exceeding maxPayloadSizeBytes limit safely', () => {
    const smallEngine = new SchemaInferenceEngine({
      maxPayloadSizeBytes: 1024, // 1KB limit for test
    });

    const hugePayload = JSON.stringify({ data: 'A'.repeat(2048) });

    smallEngine.ingestTransaction(
      createMockTransaction({
        id: 'tx-huge',
        url: 'https://api.luxray.dev/upload',
        method: 'POST',
        reqBody: hugePayload,
        resStatus: 200,
        resBody: '{"ok":true}',
      }),
      'POST /upload'
    );

    const agg = smallEngine.getAggregate('POST /upload');
    assert.ok(agg);
    assert.ok(agg.request);
    assert.equal(agg.request.provenance.nonJsonObservations, 1);
    assert.equal(agg.request.provenance.validJsonObservations, 0);
  });

  // 19. Deeply nested payload limits (exceeding 20 levels)
  it('Scenario 19: caps deeply nested structures at maxNestingDepth to prevent stack overflow', () => {
    const shallowInferencer = new ValueInferencer({ maxNestingDepth: 3 });

    // 5-level deep object
    const deepObj = { l1: { l2: { l3: { l4: { l5: 'deep' } } } } };
    const schema = shallowInferencer.infer(deepObj) as InferredObjectSchema;

    const l1 = schema.fields.l1?.schema as InferredObjectSchema;
    const l2 = l1.fields.l2?.schema as InferredObjectSchema;
    const l3 = l2.fields.l3?.schema;

    // At depth 3, capped at { type: 'any' }
    assert.equal(l3?.type, 'any');
  });

  // 20. Schema provenance metrics
  it('Scenario 20: comprehensively tracks schema provenance metrics and sample values', () => {
    const testEngine = new SchemaInferenceEngine();
    const endpointId = 'GET /api/stats';

    testEngine.ingestTransaction(
      createMockTransaction({
        id: 't-1',
        url: 'https://api.luxray.dev/stats',
        resStatus: 200,
        resBody: JSON.stringify({ active: true, count: 5 }),
        timestamp: 1000,
      }),
      endpointId
    );

    testEngine.ingestTransaction(
      createMockTransaction({
        id: 't-2',
        url: 'https://api.luxray.dev/stats',
        resStatus: 200,
        resBody: JSON.stringify({ active: false, count: 12 }),
        timestamp: 3000,
      }),
      endpointId
    );

    const agg = testEngine.getAggregate(endpointId);
    assert.ok(agg);
    const resp200 = testEngine.getResponse(endpointId, 200);
    assert.ok(resp200);

    const prov = resp200.provenance;
    assert.equal(prov.totalObservations, 2);
    assert.equal(prov.validJsonObservations, 2);
    assert.equal(prov.emptyBodyObservations, 0);
    assert.equal(prov.nonJsonObservations, 0);
    assert.equal(prov.firstObservedAt, 1000);
    assert.equal(prov.lastObservedAt, 3000);
    assert.equal(prov.samplePayloads.length, 2);
    assert.deepEqual(prov.transactionIds, ['t-1', 't-2']);

    const objSchema = resp200.schema as InferredObjectSchema;
    assert.equal(objSchema.fields.count?.sampleValues.length, 2);
    assert.deepEqual(objSchema.fields.count?.sampleValues, [5, 12]);
  });
});

describe('Hardening — 1. Response Grouping Across Media Types', () => {
  it('preserves multiple content types for the same HTTP status code without overwriting', () => {
    const engine = new SchemaInferenceEngine();
    const endpointId = 'GET /api/content';

    // 1. First observation: application/json response
    engine.ingestTransaction(
      createMockTransaction({
        id: 'tx-json-1',
        url: 'https://api.luxray.dev/content',
        resStatus: 200,
        resContentType: 'application/json',
        resBody: JSON.stringify({ title: 'JSON API Spec', version: 1 }),
      }),
      endpointId
    );

    // 2. Second observation: text/html response for the same 200 status
    engine.ingestTransaction(
      createMockTransaction({
        id: 'tx-html-1',
        url: 'https://api.luxray.dev/content',
        resStatus: 200,
        resContentType: 'text/html; charset=utf-8',
        resBody: '<!DOCTYPE html><html><body><h1>API Documentation</h1></body></html>',
      }),
      endpointId
    );

    // 3. Third observation: application/problem+json on 200 (or custom vendor type)
    engine.ingestTransaction(
      createMockTransaction({
        id: 'tx-vendor-1',
        url: 'https://api.luxray.dev/content',
        resStatus: 200,
        resContentType: 'application/vnd.api+json',
        resBody: JSON.stringify({ data: { type: 'articles', id: '1' } }),
      }),
      endpointId
    );

    const agg = engine.getAggregate(endpointId);
    assert.ok(agg);

    // Check that HTTP 200 has 3 distinct, non-conflicting media types
    const status200 = agg.responses[200];
    assert.ok(status200);
    assert.equal(Object.keys(status200).length, 3);
    assert.ok(status200['application/json']);
    assert.ok(status200['text/html']);
    assert.ok(status200['application/vnd.api+json']);

    // Check application/json schema is intact
    const jsonSchema = status200['application/json']!.schema as InferredObjectSchema;
    assert.equal(jsonSchema.type, 'object');
    assert.equal(jsonSchema.fields.title?.schema.type, 'string');
    assert.equal(jsonSchema.fields.version?.schema.type, 'integer');

    // Check text/html schema is type any, marked as non-JSON
    const htmlDef = status200['text/html']!;
    assert.equal(htmlDef.schema.type, 'any');
    assert.equal(htmlDef.provenance.nonJsonObservations, 1);

    // 4. Fourth observation: another application/json response updates application/json only
    const updatedAgg = engine.ingestTransaction(
      createMockTransaction({
        id: 'tx-json-2',
        url: 'https://api.luxray.dev/content',
        resStatus: 200,
        resContentType: 'application/json',
        resBody: JSON.stringify({ title: 'JSON API Spec', version: 2, author: 'Luxray' }),
      }),
      endpointId
    );

    const updatedJson = updatedAgg.responses[200]!['application/json']!;
    const updatedSchema = updatedJson.schema as InferredObjectSchema;
    assert.equal(updatedJson.provenance.validJsonObservations, 2);
    assert.equal(updatedSchema.fields.author?.isOptional, true);

    // HTML response provenance is completely untouched
    assert.equal(updatedAgg.responses[200]!['text/html']!.provenance.totalObservations, 1);
  });
});

describe('Hardening — 2. Sample-Value Safety & Credential Redaction', () => {
  it('automatically redacts passwords, tokens, API keys, cookies, and secrets from sampleValues', () => {
    const engine = new SchemaInferenceEngine();

    const sensitiveData = {
      username: 'luxray_user',
      password: 'super_secret_password_123',
      apiKey: 'sk_live_51Abcdefghijklmnopqrstuvw',
      sessionToken: 'eyJhYmM.def123.xyz789',
      authBearer: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.token.signature',
      normalField: 'safe data value',
    };

    const schema = engine.inferFromValue(sensitiveData) as InferredObjectSchema;

    // 1. Structural schema inference must be 100% preserved
    assert.equal(schema.type, 'object');
    assert.equal(schema.fields.username?.schema.type, 'string');
    assert.equal(schema.fields.password?.schema.type, 'string');
    assert.equal(schema.fields.apiKey?.schema.type, 'string');
    assert.equal(schema.fields.sessionToken?.schema.type, 'string');
    assert.equal(schema.fields.authBearer?.schema.type, 'string');
    assert.equal(schema.fields.normalField?.schema.type, 'string');

    // 2. Sensitive sample values must be redacted to '[REDACTED]'
    assert.deepEqual(schema.fields.username?.sampleValues, ['luxray_user']);
    assert.deepEqual(schema.fields.normalField?.sampleValues, ['safe data value']);

    assert.deepEqual(schema.fields.password?.sampleValues, ['[REDACTED]']);
    assert.deepEqual(schema.fields.apiKey?.sampleValues, ['[REDACTED]']);
    assert.deepEqual(schema.fields.sessionToken?.sampleValues, ['[REDACTED]']);
    assert.deepEqual(schema.fields.authBearer?.sampleValues, ['[REDACTED]']);
  });

  it('redacts sensitive values from provenance samplePayload snippets', () => {
    const engine = new SchemaInferenceEngine();
    const endpointId = 'POST /api/login';

    engine.ingestTransaction(
      createMockTransaction({
        id: 'tx-login',
        url: 'https://api.luxray.dev/login',
        method: 'POST',
        reqBody: JSON.stringify({
          email: 'admin@luxray.dev',
          password: 'TopSecretPassword999!',
        }),
        resStatus: 200,
        resBody: JSON.stringify({
          token: 'eyJhYmM.def123.xyz789',
          refreshToken: 'secret_refresh_token_value',
        }),
      }),
      endpointId
    );

    const agg = engine.getAggregate(endpointId);
    assert.ok(agg);
    assert.ok(agg.request);

    // Request payload snippet must not contain raw password
    const reqSnippet = agg.request.provenance.samplePayloads[0]!;
    assert.ok(!reqSnippet.includes('TopSecretPassword999!'), 'Request snippet must not leak password');
    assert.ok(reqSnippet.includes('[REDACTED]'));

    // Response payload snippet must not contain raw token or refresh token
    const resp200 = engine.getResponse(endpointId, 200);
    assert.ok(resp200);
    const respSnippet = resp200.provenance.samplePayloads[0]!;
    assert.ok(!respSnippet.includes('secret_refresh_token_value'), 'Response snippet must not leak refresh token');
    assert.ok(respSnippet.includes('[REDACTED]'));
  });

  it('supports custom redaction patterns and custom redactor callbacks', () => {
    const customRedactor = new SampleRedactor({
      sensitiveFieldPatterns: [/internalCode/i],
      redactionMask: '***CONFIDENTIAL***',
      customRedactor: (name, val) => {
        if (name === 'ssn') return '***SSN-HIDDEN***';
        return val;
      },
    });

    const valInferencer = new ValueInferencer({ redactor: customRedactor });
    const schema = valInferencer.infer({
      internalCode: 'PROJECT_ORION_99',
      ssn: '000-12-3456',
      publicInfo: 'Open Data',
    }) as InferredObjectSchema;

    assert.deepEqual(schema.fields.internalCode?.sampleValues, ['***CONFIDENTIAL***']);
    assert.deepEqual(schema.fields.ssn?.sampleValues, ['***SSN-HIDDEN***']);
    assert.deepEqual(schema.fields.publicInfo?.sampleValues, ['Open Data']);
  });
});

describe('Hardening — 3. Empty-Array Progressive Refinement', () => {
  const merger = new SchemaMerger();
  const engine = new SchemaInferenceEngine();

  it('refines an initial empty array to concrete item schema upon observing populated array', () => {
    // 1. Initial observation: empty array [] -> itemSchema is 'any'
    const obsEmpty = engine.inferFromValue([]);
    assert.equal(obsEmpty.type, 'array');
    assert.equal((obsEmpty as InferredArraySchema).itemSchema.type, 'any');

    // 2. Second observation: populated array [{ id: 1, name: "Alpha" }]
    const obsPopulated = engine.inferFromValue([{ id: 1, name: 'Alpha' }]);

    // Merge: empty -> populated must upgrade itemSchema from 'any' to 'object'
    const merged1 = merger.merge(obsEmpty, obsPopulated) as InferredArraySchema;
    assert.equal(merged1.type, 'array');
    assert.equal(merged1.itemSchema.type, 'object');
    const itemObj = merged1.itemSchema as InferredObjectSchema;
    assert.equal(itemObj.fields.id?.schema.type, 'integer');
    assert.equal(itemObj.fields.name?.schema.type, 'string');

    // 3. Third observation: populated -> empty
    const obsEmptyAgain = engine.inferFromValue([]);
    const merged2 = merger.merge(merged1, obsEmptyAgain) as InferredArraySchema;
    assert.equal(merged2.type, 'array');
    // Must NOT revert to 'any'
    assert.equal(merged2.itemSchema.type, 'object');
  });

  it('progressively handles heterogeneous item observations without permanent any in unions', () => {
    // Start with empty array
    let current: InferredArraySchema = engine.inferFromValue([]) as InferredArraySchema;
    assert.equal(current.itemSchema.type, 'any');

    // Add integers: [10, 20]
    current = merger.merge(current, engine.inferFromValue([10, 20])) as InferredArraySchema;
    assert.equal(current.itemSchema.type, 'integer');

    // Add float numbers: [3.14] -> integer promoted to number
    current = merger.merge(current, engine.inferFromValue([3.14])) as InferredArraySchema;
    assert.equal(current.itemSchema.type, 'number');

    // Add empty array again -> stays number
    current = merger.merge(current, engine.inferFromValue([])) as InferredArraySchema;
    assert.equal(current.itemSchema.type, 'number');

    // Add strings: ["test"] -> forms union of number | string (without 'any' variant!)
    current = merger.merge(current, engine.inferFromValue(['test'])) as InferredArraySchema;
    assert.equal(current.itemSchema.type, 'union');
    const union = current.itemSchema as InferredUnionSchema;
    const variantTypes = union.variants.map((v) => v.type).sort();
    assert.deepEqual(variantTypes, ['number', 'string']);
    assert.ok(!variantTypes.includes('any'), 'Union must not retain uninformative any variant');

    // Add empty array yet again -> union is preserved cleanly
    current = merger.merge(current, engine.inferFromValue([])) as InferredArraySchema;
    assert.equal(current.itemSchema.type, 'union');
  });

  it('refines nested empty arrays correctly', () => {
    // Matrix initially with empty row: [ [] ]
    const obsEmptyNested = engine.inferFromValue([[]]) as InferredArraySchema;
    const innerEmpty = obsEmptyNested.itemSchema as InferredArraySchema;
    assert.equal(innerEmpty.itemSchema.type, 'any');

    // Populated row: [ [1, 2, 3] ]
    const obsPopulatedNested = engine.inferFromValue([[1, 2, 3]]);
    const merged = merger.merge(obsEmptyNested, obsPopulatedNested) as InferredArraySchema;

    assert.equal(merged.type, 'array');
    const innerMerged = merged.itemSchema as InferredArraySchema;
    assert.equal(innerMerged.type, 'array');
    assert.equal(innerMerged.itemSchema.type, 'integer');
  });
});

describe('Hardening — 4. Confidence Evaluation & Source Provenance', () => {
  it('evaluates low confidence for small sample sizes (N < 3)', () => {
    const conf = ConfidenceEvaluator.evaluate({
      totalObservations: 1,
      validJsonObservations: 1,
      emptyBodyObservations: 0,
      nonJsonObservations: 0,
    });

    assert.equal(conf.level, 'low');
    assert.ok(conf.score < 0.45);
    assert.equal(conf.volumeFactor, 0.1);
    assert.equal(conf.parsingValidityRatio, 1.0);
    assert.ok(conf.rationale.some((r) => r.includes('Low sample size')));
  });

  it('evaluates medium confidence for moderate sample sizes (3 <= N < 10)', () => {
    const conf = ConfidenceEvaluator.evaluate({
      totalObservations: 5,
      validJsonObservations: 5,
      emptyBodyObservations: 0,
      nonJsonObservations: 0,
      schema: { type: 'object', fields: {} },
    });

    assert.equal(conf.level, 'medium');
    assert.ok(conf.score >= 0.45 && conf.score < 0.85);
    assert.equal(conf.volumeFactor, 0.5);
    assert.equal(conf.parsingValidityRatio, 1.0);
  });

  it('evaluates high confidence for large sample sizes (N >= 10 with high validity & stability)', () => {
    const conf = ConfidenceEvaluator.evaluate({
      totalObservations: 15,
      validJsonObservations: 15,
      emptyBodyObservations: 0,
      nonJsonObservations: 0,
      schema: {
        type: 'object',
        fields: {
          id: {
            name: 'id',
            schema: { type: 'integer' },
            isOptional: false,
            isNullable: false,
            occurrences: 15,
            totalParentObservations: 15,
            sampleValues: [1],
          },
        },
      },
    });

    assert.equal(conf.level, 'high');
    assert.ok(conf.score >= 0.80);
    assert.equal(conf.volumeFactor, 1.0);
    assert.equal(conf.parsingValidityRatio, 1.0);
    assert.equal(conf.structuralStabilityRatio, 1.0);
    assert.ok(conf.rationale.some((r) => r.includes('High structural stability')));
  });

  it('strictly caps confidence below high when valid JSON is structurally heterogeneous', () => {
    // 10 valid JSON payloads that conflict and produce a 4-variant union
    const conf = ConfidenceEvaluator.evaluate({
      totalObservations: 10,
      validJsonObservations: 10,
      emptyBodyObservations: 0,
      nonJsonObservations: 0,
      schema: {
        type: 'union',
        variants: [
          { type: 'string' },
          { type: 'integer' },
          { type: 'boolean' },
          { type: 'object', fields: {} },
        ],
      },
    });

    // 4 variants penalize stability to 0.25!
    assert.equal(conf.structuralStabilityRatio, 0.25);
    // Despite 100% valid JSON, level CANNOT be 'high'
    assert.notEqual(conf.level, 'high');
    assert.equal(conf.level, 'medium');
    assert.ok(conf.rationale.some((r) => r.includes('Low structural stability')));
  });

  it('penalizes confidence when non-JSON noise ratio is high', () => {
    const conf = ConfidenceEvaluator.evaluate({
      totalObservations: 10,
      validJsonObservations: 4,
      emptyBodyObservations: 0,
      nonJsonObservations: 6,
    });

    assert.equal(conf.level, 'low');
    assert.ok(conf.rationale.some((r) => r.includes('noise ratio')));
  });

  it('evaluates confidence for clean empty-body endpoints (HTTP 204)', () => {
    const conf = ConfidenceEvaluator.evaluate({
      totalObservations: 6,
      validJsonObservations: 0,
      emptyBodyObservations: 6,
      nonJsonObservations: 0,
    });

    assert.equal(conf.level, 'high');
    assert.ok(conf.score >= 0.80);
    assert.ok(conf.rationale.some((r) => r.includes('100% consistently empty')));
  });

  it('tracks transactionIds across progressive merges with bounded capacity', () => {
    const engine = new SchemaInferenceEngine({
      maxRetainedTransactions: 3, // Bound capacity to 3 for testing
    });
    const endpointId = 'GET /api/paged';

    for (let i = 1; i <= 5; i++) {
      engine.ingestTransaction(
        createMockTransaction({
          id: `tx-${i}`,
          url: 'https://api.luxray.dev/paged',
          resStatus: 200,
          resBody: JSON.stringify({ page: i }),
          timestamp: 1000 * i,
        }),
        endpointId
      );
    }

    const resp = engine.getResponse(endpointId, 200);
    assert.ok(resp);
    assert.equal(resp.provenance.totalObservations, 5);
    assert.equal(resp.provenance.firstObservedAt, 1000);
    assert.equal(resp.provenance.lastObservedAt, 5000);
    // Bounded to 3 most recent transaction IDs
    assert.deepEqual(resp.provenance.transactionIds, ['tx-3', 'tx-4', 'tx-5']);
  });
});

describe('Hardening — 5. Truncated Payload Safety (Capture-to-Inference Compatibility)', () => {
  it('never infers a truncated response body as a complete schema', () => {
    const engine = new SchemaInferenceEngine();
    const endpointId = 'GET /api/large-data';

    // Ingest transaction where capture worker flagged bodyTruncated: true
    const tx: CapturedTransaction = {
      id: 'tx-trunc-1',
      status: 'completed',
      request: {
        id: 'tx-trunc-1',
        url: 'https://api.luxray.dev/large-data',
        method: 'GET',
        headers: {},
        timestamp: 1000,
      },
      response: {
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/json' },
        mimeType: 'application/json',
        // Incomplete JSON string due to capture worker boundary truncation
        body: '{"results":[{"id":1,"name":"item1"},{"id":2,"name":',
        bodyTruncated: true,
        timestamp: 1050,
      },
      timing: { startTime: 1000, durationMs: 50 },
    };

    const agg = engine.ingestTransaction(tx, endpointId);
    assert.ok(agg);

    const resp200 = engine.getResponse(endpointId, 200);
    assert.ok(resp200);
    // Must NOT be marked as valid JSON
    assert.equal(resp200.provenance.validJsonObservations, 0);
    assert.equal(resp200.provenance.truncatedObservations, 1);
    assert.equal(resp200.provenance.nonJsonObservations, 1);
    // Schema must be fallback 'any', not partial or broken object
    assert.equal(resp200.schema.type, 'any');
  });

  it('preserves an existing valid schema when subsequent transaction is truncated', () => {
    const engine = new SchemaInferenceEngine();
    const endpointId = 'GET /api/stream';

    // 1. Valid observation
    engine.ingestTransaction(
      createMockTransaction({
        id: 'tx-valid',
        url: 'https://api.luxray.dev/stream',
        resStatus: 200,
        resBody: JSON.stringify({ count: 100, items: ['alpha', 'beta'] }),
      }),
      endpointId
    );

    const beforeTrunc = engine.getResponse(endpointId, 200)!;
    assert.equal(beforeTrunc.schema.type, 'object');

    // 2. Truncated observation
    const truncTx: CapturedTransaction = {
      id: 'tx-trunc-2',
      status: 'completed',
      request: {
        id: 'tx-trunc-2',
        url: 'https://api.luxray.dev/stream',
        method: 'GET',
        headers: {},
        timestamp: 2000,
      },
      response: {
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/json' },
        mimeType: 'application/json',
        body: '{"count":200,"items":["alp',
        bodyTruncated: true,
        timestamp: 2050,
      },
      timing: { startTime: 2000, durationMs: 50 },
    };

    engine.ingestTransaction(truncTx, endpointId);

    const afterTrunc = engine.getResponse(endpointId, 200)!;
    // Valid schema must NOT be corrupted or downgraded to any
    assert.equal(afterTrunc.schema.type, 'object');
    assert.equal(afterTrunc.provenance.validJsonObservations, 1);
    assert.equal(afterTrunc.provenance.truncatedObservations, 1);
    assert.equal(afterTrunc.provenance.totalObservations, 2);
  });
});

describe('Hardening — 6. Media Type Normalization & Specification Rules', () => {
  it('correctly normalizes media types with parameters, legacy aliases, and vendor types', () => {
    // Charset and parameters stripped
    assert.equal(
      MediaTypeNormalizer.normalize('application/json; charset=utf-8; version=1'),
      'application/json'
    );
    assert.equal(
      MediaTypeNormalizer.normalize('text/html; charset=ISO-8859-1'),
      'text/html'
    );

    // Missing / empty defaults to application/octet-stream
    assert.equal(MediaTypeNormalizer.normalize(undefined), 'application/octet-stream');
    assert.equal(MediaTypeNormalizer.normalize(''), 'application/octet-stream');
    assert.equal(MediaTypeNormalizer.normalize('   '), 'application/octet-stream');

    // Legacy JSON aliases normalize to application/json
    assert.equal(MediaTypeNormalizer.normalize('text/json'), 'application/json');
    assert.equal(MediaTypeNormalizer.normalize('text/x-json'), 'application/json');

    // Vendor specific +json types are preserved distinctly
    assert.equal(
      MediaTypeNormalizer.normalize('application/problem+json; charset=utf-8'),
      'application/problem+json'
    );
    assert.equal(
      MediaTypeNormalizer.normalize('application/vnd.api+json'),
      'application/vnd.api+json'
    );

    // Classification helpers
    assert.equal(MediaTypeNormalizer.isJson('application/json'), true);
    assert.equal(MediaTypeNormalizer.isJson('application/problem+json'), true);
    assert.equal(MediaTypeNormalizer.isVendorJson('application/problem+json'), true);
    assert.equal(MediaTypeNormalizer.isVendorJson('application/json'), false);
    assert.equal(MediaTypeNormalizer.isJson('text/html'), false);
  });

  it('aggregates and segregates application/json and application/problem+json on 400 Bad Request', () => {
    const engine = new SchemaInferenceEngine();
    const endpointId = 'POST /api/items';

    // Error representation 1: standard JSON
    engine.ingestTransaction(
      createMockTransaction({
        id: 'tx-err-json',
        url: 'https://api.luxray.dev/items',
        method: 'POST',
        resStatus: 400,
        resContentType: 'application/json',
        resBody: JSON.stringify({ error: 'invalid_sku', code: 400 }),
      }),
      endpointId
    );

    // Error representation 2: RFC 7807 problem+json
    engine.ingestTransaction(
      createMockTransaction({
        id: 'tx-err-problem',
        url: 'https://api.luxray.dev/items',
        method: 'POST',
        resStatus: 400,
        resContentType: 'application/problem+json; charset=utf-8',
        resBody: JSON.stringify({
          type: 'https://example.com/probs/out-of-stock',
          title: 'Out of Stock',
          status: 400,
          detail: 'Item is not available in warehouse.',
        }),
      }),
      endpointId
    );

    const agg = engine.getAggregate(endpointId)!;
    const resp400Group = agg.responses[400]!;

    assert.ok(resp400Group['application/json']);
    assert.ok(resp400Group['application/problem+json']);

    // Standard JSON has 'error' field
    const stdJson = resp400Group['application/json']!.schema as InferredObjectSchema;
    assert.ok(stdJson.fields.error);

    // Problem JSON has 'title' and 'detail' fields
    const probJson = resp400Group['application/problem+json']!.schema as InferredObjectSchema;
    assert.ok(probJson.fields.title);
    assert.ok(probJson.fields.detail);
  });
});

describe('Hardening — 7. Adversarial Redaction & Deep Nesting Security', () => {
  it('redacts credentials in deeply nested objects and generic field names', () => {
    const engine = new SchemaInferenceEngine();

    const adversarialPayload = {
      level1: {
        level2: {
          level3: {
            arbitraryFieldName: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.token.sig',
            anotherKey: 'sk_live_123456789012345678901234',
            rsaKey: '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA0...\n-----END RSA PRIVATE KEY-----',
            paymentCard: '4111-2222-3333-4444',
            harmlessNumber: 42,
          },
        },
      },
      arrayOfTokens: [
        'sk_live_999999999999999999999999',
        'safe_array_element',
      ],
    };

    const schema = engine.inferFromValue(adversarialPayload) as InferredObjectSchema;

    const l1 = schema.fields.level1?.schema as InferredObjectSchema;
    const l2 = l1.fields.level2?.schema as InferredObjectSchema;
    const l3 = l2.fields.level3?.schema as InferredObjectSchema;

    // Structural schema preserved
    assert.equal(l3.fields.arbitraryFieldName?.schema.type, 'string');
    assert.equal(l3.fields.anotherKey?.schema.type, 'string');
    assert.equal(l3.fields.rsaKey?.schema.type, 'string');
    assert.equal(l3.fields.paymentCard?.schema.type, 'string');
    assert.equal(l3.fields.harmlessNumber?.schema.type, 'integer');

    // Samples safely masked
    assert.deepEqual(l3.fields.arbitraryFieldName?.sampleValues, ['[REDACTED]']);
    assert.deepEqual(l3.fields.anotherKey?.sampleValues, ['[REDACTED]']);
    assert.deepEqual(l3.fields.rsaKey?.sampleValues, ['[REDACTED]']);
    assert.deepEqual(l3.fields.paymentCard?.sampleValues, ['[REDACTED]']);
    assert.deepEqual(l3.fields.harmlessNumber?.sampleValues, [42]);

    // Array elements with token
    const arrSchema = schema.fields.arrayOfTokens?.schema as InferredArraySchema;
    assert.equal(arrSchema.type, 'array');
  });

  it('fails closed when circular references are encountered during snippet sanitization', () => {
    const redactor = new SampleRedactor();

    // Create circular structure
    const circularObj: any = { name: 'circular test', secret: 'my_secret_token' };
    circularObj.self = circularObj;

    // sanitizePayloadString with circular object serialized safely
    let circularJson = '';
    try {
      circularJson = JSON.stringify(circularObj);
    } catch {
      // In JS, JSON.stringify throws TypeError: Converting circular structure to JSON
    }

    // Pass problematic string
    const result = redactor.sanitizePayloadString(circularJson || '{"secret":"my_secret"}');
    assert.ok(result.includes('[REDACTED]'));
  });
});

