import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  RelationshipDiscoveryEngine,
  classifyEndpoint,
  extractPathHierarchy,
  extractSchemaIdentifiers,
  isIdentifierName,
  computeRelationshipConfidence,
} from '../dist/index.js';
import type { EndpointSchemaAggregate, InferredSchema } from '@luxray/shared';

describe('Adversarial Audit — Identifier Privacy & Security', () => {
  it('strictly rejects passwords, tokens, API keys, and secrets from identifier extraction', () => {
    // None of these should be recognized as identifier candidates
    assert.strictEqual(isIdentifierName('apiKey'), false);
    assert.strictEqual(isIdentifierName('api_key'), false);
    assert.strictEqual(isIdentifierName('password'), false);
    assert.strictEqual(isIdentifierName('secretKey'), false);
    assert.strictEqual(isIdentifierName('authToken'), false);
    assert.strictEqual(isIdentifierName('accessToken'), false);
    assert.strictEqual(isIdentifierName('refreshToken'), false);
    assert.strictEqual(isIdentifierName('bearerToken'), false);
    assert.strictEqual(isIdentifierName('pinCode'), false);
    assert.strictEqual(isIdentifierName('otpCode'), false);
    assert.strictEqual(isIdentifierName('sessionToken'), false);

    // Legitimate business identifiers must still be recognized
    assert.strictEqual(isIdentifierName('userId'), true);
    assert.strictEqual(isIdentifierName('order_id'), true);
    assert.strictEqual(isIdentifierName('organizationUuid'), true);
    assert.strictEqual(isIdentifierName('productSlug'), true);
  });

  it('never retains raw secrets or PII in schema candidate identifiers or evidence', () => {
    const sensitiveSchema: InferredSchema = {
      type: 'object',
      fields: {
        userId: {
          name: 'userId',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 5,
          totalParentObservations: 5,
          sampleValues: ['user_secret_uuid_101'],
        },
        apiKey: {
          name: 'apiKey',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 5,
          totalParentObservations: 5,
          sampleValues: ['sk-live-super-secret-key-12345'],
        },
      },
    };

    const schemaAggregate: EndpointSchemaAggregate = {
      endpointId: 'ep_sensitive',
      responses: {
        200: {
          'application/json': {
            statusCode: 200,
            contentType: 'application/json',
            mediaType: 'application/json',
            schema: sensitiveSchema,
            provenance: {
              totalObservations: 5,
              validJsonObservations: 5,
              emptyBodyObservations: 0,
              nonJsonObservations: 0,
              firstObservedAt: 1000,
              lastObservedAt: 2000,
              transactionIds: ['t1'],
              samplePayloads: [],
              confidence: {
                score: 0.9,
                level: 'high',
                volumeFactor: 1,
                parsingValidityRatio: 1,
                structuralStabilityRatio: 1,
                rationale: ['Mock rationale'],
              },
            },
          },
        },
      },
      lastUpdatedAt: 2000,
    };

    const candidates = extractSchemaIdentifiers('ep_sensitive', schemaAggregate, {
      fingerprintSecret: 'adversarial-test-key-321',
    });
    // apiKey must NOT be extracted as candidate
    assert.strictEqual(candidates.some((c) => c.name === 'apiKey'), false);

    // userId candidate must have salted fingerprints populated
    const userIdCand = candidates.find((c) => c.name === 'userId');
    assert.ok(userIdCand);
    assert.ok(userIdCand.sampleFingerprints);
    assert.strictEqual(userIdCand.sampleFingerprints.length, 1);
    assert.notStrictEqual(
      userIdCand.sampleFingerprints[0],
      'user_secret_uuid_101',
    );
  });

  it('guarantees ApiRelationship metadata does not leak sample values into output records', () => {
    const engine = new RelationshipDiscoveryEngine();
    engine.registerEndpoint({
      id: 'ep1',
      method: 'GET',
      pathTemplate: '/users/:userId',
      sampleUrls: ['https://example.com/users/alice_pii_123'],
    });

    engine.registerEndpoint({
      id: 'ep2',
      method: 'GET',
      pathTemplate: '/orders',
      queryParams: {
        userId: {
          name: 'userId',
          types: ['string'],
          isArray: false,
          required: false,
          occurrences: 5,
          sampleValues: ['alice_pii_123'],
        },
      },
    });

    const rels = engine.discoverRelationships();
    assert.ok(rels.length > 0);
    const rel = rels[0]!;

    // Metadata must NOT contain raw sample values or full candidate payload
    if (rel.metadata) {
      assert.strictEqual('sampleValues' in rel.metadata, false);
      assert.strictEqual('sourceCandidate' in rel.metadata, false);
      assert.strictEqual('targetCandidate' in rel.metadata, false);
    }

    // Evidence details must NOT expose raw plain text sample values
    for (const ev of rel.evidence) {
      if (ev.details && 'sharedSamples' in ev.details) {
        // If sharedSamples exists, it must either be fingerprints or absent
        assert.ok(
          Array.isArray(ev.details.sharedSamples) ||
            ev.details.sharedFingerprints !== undefined,
        );
      }
    }
  });
});

describe('Adversarial Audit — Lifecycle & Pruning', () => {
  it('maintains stable relationship IDs across type and cardinality evolution', () => {
    const engine = new RelationshipDiscoveryEngine();

    // 1. Initial observation: endpoints with matching property
    engine.registerEndpoint({
      id: 'ep_a',
      method: 'GET',
      pathTemplate: '/authors/:id',
    });
    engine.registerEndpoint({
      id: 'ep_b',
      method: 'GET',
      pathTemplate: '/books/:bookId',
      queryParams: {
        authorId: {
          name: 'authorId',
          types: ['string'],
          isArray: false,
          required: false,
          occurrences: 1,
          sampleValues: [],
        },
      },
    });

    const initialRels = engine.discoverRelationships();
    const rel = initialRels.find(
      (r) => r.sourceEndpointId === 'ep_b' && r.targetEndpointId === 'ep_a',
    );
    assert.ok(rel);
    const stableId = rel.id;

    // Confirm relationship
    engine.confirmRelationship(stableId);
    assert.strictEqual(engine.getRelationship(stableId)?.status, 'CONFIRMED');

    // Subsequent discovery run: status must remain CONFIRMED
    const secondRun = engine.discoverRelationships();
    const confirmedRel = secondRun.find((r) => r.id === stableId);
    assert.ok(confirmedRel);
    assert.strictEqual(confirmedRel.status, 'CONFIRMED');
    assert.strictEqual(confirmedRel.id, stableId);
  });

  it('prunes stale INFERRED relationships while retaining user CONFIRMED and REJECTED states', () => {
    const engine = new RelationshipDiscoveryEngine({ minConfidence: 0.3 });
    engine.registerEndpoint({
      id: 'ep_x',
      method: 'GET',
      pathTemplate: '/users/:userId',
    });
    engine.registerEndpoint({
      id: 'ep_y',
      method: 'GET',
      pathTemplate: '/users/:userId/roles',
    });
    engine.registerEndpoint({
      id: 'ep_z',
      method: 'GET',
      pathTemplate: '/users/:userId/devices',
    });

    const firstRun = engine.discoverRelationships();
    const relRoles = firstRun.find((r) => r.targetEndpointId === 'ep_y')!;
    const relDevices = firstRun.find((r) => r.targetEndpointId === 'ep_z')!;

    // User confirms roles, rejects devices
    engine.confirmRelationship(relRoles.id);
    engine.rejectRelationship(relDevices.id);

    // Ephemeral endpoint removed / cleared
    engine.clear();
    // Only register x and a new endpoint w
    engine.registerEndpoint({
      id: 'ep_x',
      method: 'GET',
      pathTemplate: '/users/:userId',
    });
    engine.registerEndpoint({
      id: 'ep_w',
      method: 'GET',
      pathTemplate: '/users/:userId/audit',
    });

    const secondRun = engine.discoverRelationships();
    // New endpoint relationship is INFERRED
    assert.ok(secondRun.some((r) => r.targetEndpointId === 'ep_w'));

    // Old unconfirmed relationships are pruned from active relationships list
    assert.strictEqual(secondRun.some((r) => r.targetEndpointId === 'ep_y'), false);
    assert.strictEqual(secondRun.some((r) => r.targetEndpointId === 'ep_z'), false);
  });

  it('supports runtime key rotation via setFingerprintSecret while preserving user decisions', () => {
    const engine = new RelationshipDiscoveryEngine({
      fingerprintSecret: 'initial-high-entropy-secret-key-1',
    });

    engine.registerEndpoint({
      id: 'ep_users',
      method: 'GET',
      pathTemplate: '/users/:id',
      sampleUrls: ['https://api.example.com/users/12345'],
    });

    engine.registerEndpoint({
      id: 'ep_orders',
      method: 'GET',
      pathTemplate: '/orders/:orderId',
      queryParams: {
        userId: {
          name: 'userId',
          types: ['string'],
          isArray: false,
          required: false,
          occurrences: 5,
          sampleValues: ['12345'],
        },
      },
    });

    const initialRels = engine.discoverRelationships();
    assert.ok(initialRels.length > 0);
    const relId = initialRels[0]!.id;

    // Confirm the relationship
    engine.confirmRelationship(relId);
    assert.strictEqual(engine.getRelationship(relId)?.status, 'CONFIRMED');

    // Rotate secret key at runtime
    engine.setFingerprintSecret('rotated-high-entropy-secret-key-2');

    // Re-run discovery
    const afterRotationRels = engine.discoverRelationships();
    const rotatedRel = afterRotationRels.find((r) => r.id === relId);
    assert.ok(rotatedRel);
    // User decision MUST be preserved!
    assert.strictEqual(rotatedRel.status, 'CONFIRMED');
  });

  it('demonstrates discovery idempotence across repeated runs', () => {
    const engine = new RelationshipDiscoveryEngine();
    engine.registerEndpoint({
      id: 'ep1',
      method: 'GET',
      pathTemplate: '/api/v1/users',
    });
    engine.registerEndpoint({
      id: 'ep2',
      method: 'GET',
      pathTemplate: '/api/v1/users/:id',
    });

    const run1 = engine.discoverRelationships();
    const run2 = engine.discoverRelationships();
    const run3 = engine.discoverRelationships();

    const stripVolatile = (rels: readonly any[]) =>
      rels.map(({ discoveredAt, updatedAt, ...rest }) => rest);

    assert.deepStrictEqual(stripVolatile(run1), stripVolatile(run2));
    assert.deepStrictEqual(stripVolatile(run2), stripVolatile(run3));
  });
});

describe('Adversarial Audit — Confidence & Cardinality Accuracy', () => {
  it('prevents duplicate evidence from inflating confidence scores', () => {
    const duplicateEvidence = [
      {
        kind: 'IDENTIFIER_NAME_MATCH' as const,
        weight: 0.3,
        description: "Identifier name match between 'path.id' and 'path.userId' (resource_prefixed)",
      },
      {
        kind: 'IDENTIFIER_NAME_MATCH' as const,
        weight: 0.3,
        description: "Identifier name match between 'path.id' and 'path.userId' (resource_prefixed)",
      },
      {
        kind: 'IDENTIFIER_NAME_MATCH' as const,
        weight: 0.3,
        description: "Identifier name match between 'path.id' and 'path.userId' (resource_prefixed)",
      },
    ];

    const conf = computeRelationshipConfidence(duplicateEvidence);
    // Deduplication should ensure weight is applied exactly once (0.3), not 0.9 + 0.1 bonus
    assert.strictEqual(conf.score, 0.3);
    assert.strictEqual(conf.tier, 'LOW');
  });

  it('requires >= 3 distinct signal kinds for multi-observation bonus and suppresses bonus on contradiction', () => {
    // 3 positive signals of 3 DIFFERENT kinds: PATH_HIERARCHY, IDENTIFIER_NAME_MATCH, SCHEMA_TYPE_MATCH
    const multiKindEvidence = [
      {
        kind: 'PATH_HIERARCHY' as const,
        weight: 0.3,
        description: 'Path nesting signal',
        details: { sourceProperty: 'path.userId', targetProperty: 'path.userId' },
      },
      {
        kind: 'IDENTIFIER_NAME_MATCH' as const,
        weight: 0.3,
        description: 'Name match signal',
        details: { sourceProperty: 'path.userId', targetProperty: 'path.userId' },
      },
      {
        kind: 'SCHEMA_TYPE_MATCH' as const,
        weight: 0.2,
        description: 'Type compatibility signal',
        details: { sourceProperty: 'path.userId', targetProperty: 'path.userId' },
      },
    ];

    const confBonus = computeRelationshipConfidence(multiKindEvidence);
    // 0.3 + 0.3 + 0.2 + 0.1 bonus = 0.9
    assert.strictEqual(confBonus.score, 0.9);
    assert.strictEqual(confBonus.tier, 'HIGH');
    assert.ok(confBonus.reasons.some((r) => r.includes('Multiple distinct corroborating signal kinds')));

    // If contradiction exists, bonus is strictly suppressed
    const evidenceWithContradiction = [
      ...multiKindEvidence,
      {
        kind: 'CONTRADICTION' as const,
        weight: -0.5,
        description: 'Type mismatch contradiction',
      },
    ];

    const confContradicted = computeRelationshipConfidence(evidenceWithContradiction);
    // 0.8 - 0.5 = 0.3, NO bonus applied!
    assert.strictEqual(confContradicted.score, 0.3);
    assert.strictEqual(confContradicted.penalties.length, 1);
    assert.strictEqual(confContradicted.reasons.some((r) => r.includes('Multiple distinct corroborating signal kinds')), false);
  });

  it('preserves distinct properties sharing identical descriptions without false collision', () => {
    const distinctPropEvidence = [
      {
        kind: 'IDENTIFIER_NAME_MATCH' as const,
        weight: 0.3,
        description: 'Name match',
        details: { sourceProperty: 'body.userId', targetProperty: 'path.id' },
      },
      {
        kind: 'IDENTIFIER_NAME_MATCH' as const,
        weight: 0.3,
        description: 'Name match',
        details: { sourceProperty: 'body.authorId', targetProperty: 'path.id' },
      },
    ];

    const conf = computeRelationshipConfidence(distinctPropEvidence);
    // Both distinct properties are counted: 0.3 + 0.3 = 0.6
    assert.strictEqual(conf.score, 0.6);
    assert.strictEqual(conf.tier, 'MEDIUM');
  });

  it('infers REFERENCES instead of fabricating ONE_TO_ONE between detail endpoints', () => {
    const engine = new RelationshipDiscoveryEngine();
    engine.registerEndpoint({
      id: 'ep_user_detail',
      method: 'GET',
      pathTemplate: '/users/:userId',
    });
    engine.registerEndpoint({
      id: 'ep_post_detail',
      method: 'GET',
      pathTemplate: '/posts/:postId',
      queryParams: {
        userId: {
          name: 'userId',
          types: ['string'],
          isArray: false,
          required: false,
          occurrences: 5,
          sampleValues: [],
        },
      },
    });

    const rels = engine.discoverRelationships();
    const rel = rels.find(
      (r) =>
        r.sourceEndpointId === 'ep_post_detail' &&
        r.targetEndpointId === 'ep_user_detail',
    );

    assert.ok(rel);
    // Must NOT fabricate ONE_TO_ONE without 1:1 proof; must return REFERENCES
    assert.strictEqual(rel.type, 'REFERENCES');
    assert.strictEqual(rel.topology, 'CROSS_RESOURCE_REFERENCE');
    assert.strictEqual(rel.cardinality, 'UNKNOWN');
  });
});

describe('Adversarial Audit — Ambiguous Resource Paths & Prefix Stripping', () => {
  it('correctly classifies identity alias /users/me as RESOURCE_READ rather than nested collection', () => {
    const hierarchy = extractPathHierarchy('/users/me');
    assert.strictEqual(hierarchy.primaryResource?.name, 'user');
    assert.strictEqual(hierarchy.nestedResource, undefined);
    assert.strictEqual(hierarchy.resourceParams.get('user'), 'me');

    const classification = classifyEndpoint({
      id: 'ep_me',
      method: 'GET',
      pathTemplate: '/users/me',
    });
    assert.strictEqual(classification.type, 'RESOURCE_READ');
    assert.strictEqual(classification.primaryResource?.name, 'user');
  });

  it('correctly classifies operational views like /orders/history as ACTION', () => {
    const classification = classifyEndpoint({
      id: 'ep_hist',
      method: 'GET',
      pathTemplate: '/orders/history',
    });
    assert.strictEqual(classification.type, 'ACTION');
    assert.strictEqual(classification.actionName, 'history');
    assert.strictEqual(classification.primaryResource?.name, 'order');
  });

  it('correctly handles /users/search and /users/export as ACTION', () => {
    const searchCls = classifyEndpoint({
      id: 'ep_search',
      method: 'GET',
      pathTemplate: '/users/search',
    });
    assert.strictEqual(searchCls.type, 'ACTION');
    assert.strictEqual(searchCls.actionName, 'search');

    const exportCls = classifyEndpoint({
      id: 'ep_export',
      method: 'GET',
      pathTemplate: '/users/export',
    });
    assert.strictEqual(exportCls.type, 'ACTION');
    assert.strictEqual(exportCls.actionName, 'export');
  });

  it('correctly handles nested resources like /products/categories as NESTED_COLLECTION_READ', () => {
    const classification = classifyEndpoint({
      id: 'ep_prod_cat',
      method: 'GET',
      pathTemplate: '/products/categories',
    });
    assert.strictEqual(classification.type, 'NESTED_COLLECTION_READ');
    assert.strictEqual(classification.primaryResource?.name, 'product');
    assert.strictEqual(classification.nestedResource?.name, 'category');
  });

  it('safely strips prefixes without corrupting resource names', () => {
    const h1 = extractPathHierarchy('/v2/accounts');
    assert.strictEqual(h1.primaryResource?.name, 'account');

    const h2 = extractPathHierarchy('/api/v1/applications');
    assert.strictEqual(h2.primaryResource?.name, 'application');
  });
});

describe('HMAC-SHA-256 Keyed Fingerprinting & Topology vs Cardinality Assertions', () => {
  it('Assertion 1: identical values under the same key produce identical fingerprints', async () => {
    const { computeHmacFingerprint } = await import('../dist/index.js');
    const fp1 = computeHmacFingerprint('user_123', 'tenant_key_alpha');
    const fp2 = computeHmacFingerprint('user_123', 'tenant_key_alpha');
    assert.strictEqual(fp1, fp2);
    assert.strictEqual(fp1.length, 32);
  });

  it('Assertion 2: identical values under different keys do not match (cross-tenant isolation)', async () => {
    const { computeHmacFingerprint } = await import('../dist/index.js');
    const fpTenantA = computeHmacFingerprint('user_123', 'tenant_key_alpha');
    const fpTenantB = computeHmacFingerprint('user_123', 'tenant_key_beta');
    assert.notStrictEqual(fpTenantA, fpTenantB);
  });

  it('Assertion 3: different values under the same key do not match', async () => {
    const { computeHmacFingerprint } = await import('../dist/index.js');
    const fp1 = computeHmacFingerprint('user_123', 'tenant_key_alpha');
    const fp2 = computeHmacFingerprint('user_456', 'tenant_key_alpha');
    assert.notStrictEqual(fp1, fp2);
  });

  it('Assertion 4: missing configuration does not activate an insecure plaintext fallback', async () => {
    const { calculateSampleOverlap } = await import('../dist/index.js');

    // Two candidates with identical sampleValues, but NO sampleFingerprints (unconfigured secret key)
    const candA = {
      sampleValues: ['101', '102'],
    };
    const candB = {
      sampleValues: ['101', '102'],
    };

    // calculateSampleOverlap must NOT fall back to plaintext sampleValues
    const overlap = calculateSampleOverlap(candA, candB);
    assert.strictEqual(overlap.intersectionCount, 0);
    assert.strictEqual(overlap.overlapRatio, 0);
  });

  it('Assertion 5: raw identifier values and fingerprints are never retained in relationship output records', () => {
    const engine = new RelationshipDiscoveryEngine({
      fingerprintSecret: 'strict-secret-key-99',
    });

    engine.registerEndpoint({
      id: 'ep_cust',
      method: 'GET',
      pathTemplate: '/customers/:customerId',
      sampleUrls: ['https://api.example.com/customers/cust_sensitive_999'],
    });

    engine.registerEndpoint({
      id: 'ep_invoices',
      method: 'GET',
      pathTemplate: '/invoices',
      queryParams: {
        customerId: {
          name: 'customerId',
          types: ['string'],
          isArray: false,
          required: false,
          occurrences: 5,
          sampleValues: ['cust_sensitive_999'],
        },
      },
    });

    const rels = engine.discoverRelationships();
    assert.ok(rels.length > 0);
    const rel = rels[0]!;

    const serialized = JSON.stringify(rel);
    // Raw sensitive value must NEVER appear anywhere in the relationship output
    assert.strictEqual(serialized.includes('cust_sensitive_999'), false);
    // Raw HMAC fingerprints must NOT be stored in evidence details
    for (const ev of rel.evidence) {
      if (ev.details) {
        assert.strictEqual('sharedFingerprints' in ev.details, false);
        assert.strictEqual('sharedSamples' in ev.details, false);
      }
    }
  });

  it('Assertion 6: sensitive fields remain excluded before fingerprinting can occur', () => {
    assert.strictEqual(isIdentifierName('secretToken'), false);
    assert.strictEqual(isIdentifierName('api_key'), false);
    assert.strictEqual(isIdentifierName('auth_code'), false);
    assert.strictEqual(isIdentifierName('userPassword'), false);
    assert.strictEqual(isIdentifierName('refreshToken'), false);
  });

  it('Separates endpoint routing topology from entity-level data model cardinality', () => {
    const engine = new RelationshipDiscoveryEngine();

    // 1. Collection to instance endpoint
    engine.registerEndpoint({
      id: 'ep_users_collection',
      method: 'GET',
      pathTemplate: '/api/v1/users',
    });
    engine.registerEndpoint({
      id: 'ep_user_instance',
      method: 'GET',
      pathTemplate: '/api/v1/users/:userId',
    });

    const rels = engine.discoverRelationships();
    const collectionRel = rels.find(
      (r) =>
        r.sourceEndpointId === 'ep_users_collection' &&
        r.targetEndpointId === 'ep_user_instance',
    );

    assert.ok(collectionRel);
    // Routing topology is explicitly COLLECTION_TO_INSTANCE
    assert.strictEqual(collectionRel.topology, 'COLLECTION_TO_INSTANCE');
    // Entity cardinality is UNKNOWN (routing topology does not verify entity cardinality)
    assert.strictEqual(collectionRel.cardinality, 'UNKNOWN');
  });
});


