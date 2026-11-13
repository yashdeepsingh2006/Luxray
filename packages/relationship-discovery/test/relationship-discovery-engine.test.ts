import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  RelationshipDiscoveryEngine,
  computeRelationshipConfidence,
} from '../dist/index.js';
import type { EndpointSchemaAggregate, InferredSchema } from '@luxray/shared';

describe('RelationshipDiscoveryEngine', () => {
  it('handles empty endpoints gracefully', () => {
    const engine = new RelationshipDiscoveryEngine();
    const relationships = engine.discoverRelationships();
    assert.deepStrictEqual(relationships, []);
  });

  it('discovers structural PARENT_CHILD relationship from path nesting', () => {
    const engine = new RelationshipDiscoveryEngine();
    engine.registerEndpoint({
      id: 'ep_user_detail',
      method: 'GET',
      pathTemplate: '/api/v1/users/:userId',
    });
    engine.registerEndpoint({
      id: 'ep_user_orders',
      method: 'GET',
      pathTemplate: '/api/v1/users/:userId/orders',
    });

    const relationships = engine.discoverRelationships();
    const parentChildRel = relationships.find((r) => r.type === 'PARENT_CHILD');

    assert.ok(parentChildRel);
    assert.strictEqual(parentChildRel.sourceEndpointId, 'ep_user_detail');
    assert.strictEqual(parentChildRel.targetEndpointId, 'ep_user_orders');
    assert.strictEqual(parentChildRel.status, 'INFERRED');
    assert.ok(parentChildRel.confidence.score >= 0.5);
    assert.ok(
      parentChildRel.evidence.some((e) => e.kind === 'PATH_HIERARCHY'),
    );
  });

  it('discovers COLLECTION_READ to RESOURCE_READ COLLECTION_INSTANCE relationship', () => {
    const engine = new RelationshipDiscoveryEngine();
    engine.registerEndpoint({
      id: 'ep_users_list',
      method: 'GET',
      pathTemplate: '/api/v1/users',
    });
    engine.registerEndpoint({
      id: 'ep_user_detail',
      method: 'GET',
      pathTemplate: '/api/v1/users/:userId',
    });

    const relationships = engine.discoverRelationships();
    const collectionRel = relationships.find(
      (r) =>
        r.sourceEndpointId === 'ep_users_list' &&
        r.targetEndpointId === 'ep_user_detail' &&
        r.type === 'COLLECTION_INSTANCE',
    );

    assert.ok(collectionRel);
    assert.strictEqual(collectionRel.status, 'INFERRED');
    assert.strictEqual(collectionRel.topology, 'COLLECTION_TO_INSTANCE');
    assert.strictEqual(collectionRel.cardinality, 'UNKNOWN');
    assert.ok(collectionRel.confidence.score >= 0.4);
  });

  it('discovers schema REFERENCES relationship and infers cardinality', () => {
    const engine = new RelationshipDiscoveryEngine({
      fingerprintSecret: 'engine-test-secret-key-1',
    });

    // 1. User detail endpoint with id
    engine.registerEndpoint({
      id: 'ep_user_detail',
      method: 'GET',
      pathTemplate: '/users/:userId',
      sampleUrls: ['https://api.example.com/users/42'],
    });

    const userSchema: InferredSchema = {
      type: 'object',
      fields: {
        id: {
          name: 'id',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 5,
          totalParentObservations: 5,
          sampleValues: ['42', '43'],
        },
        name: {
          name: 'name',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 5,
          totalParentObservations: 5,
          sampleValues: ['Alice'],
        },
      },
    };

    const userSchemaAggregate: EndpointSchemaAggregate = {
      endpointId: 'ep_user_detail',
      responses: {
        200: {
          'application/json': {
            statusCode: 200,
            contentType: 'application/json',
            mediaType: 'application/json',
            schema: userSchema,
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
                rationale: ['Mock high confidence'],
              },
            },
          },
        },
      },
      lastUpdatedAt: 2000,
    };
    engine.registerSchema(userSchemaAggregate);

    // 2. Orders list endpoint referencing userId
    engine.registerEndpoint({
      id: 'ep_orders_list',
      method: 'GET',
      pathTemplate: '/orders',
      queryParams: {
        userId: {
          name: 'userId',
          types: ['string'],
          isArray: false,
          required: false,
          occurrences: 5,
          sampleValues: ['42'],
        },
      },
    });

    const orderSchema: InferredSchema = {
      type: 'array',
      itemSchema: {
        type: 'object',
        fields: {
          orderId: {
            name: 'orderId',
            schema: { type: 'string' },
            isOptional: false,
            isNullable: false,
            occurrences: 5,
            totalParentObservations: 5,
            sampleValues: ['ord_1'],
          },
          userId: {
            name: 'userId',
            schema: { type: 'string' },
            isOptional: false,
            isNullable: false,
            occurrences: 5,
            totalParentObservations: 5,
            sampleValues: ['42'],
          },
        },
      },
    };

    const orderSchemaAggregate: EndpointSchemaAggregate = {
      endpointId: 'ep_orders_list',
      responses: {
        200: {
          'application/json': {
            statusCode: 200,
            contentType: 'application/json',
            mediaType: 'application/json',
            schema: orderSchema,
            provenance: {
              totalObservations: 5,
              validJsonObservations: 5,
              emptyBodyObservations: 0,
              nonJsonObservations: 0,
              firstObservedAt: 1000,
              lastObservedAt: 2000,
              transactionIds: ['t2'],
              samplePayloads: [],
              confidence: {
                score: 0.9,
                level: 'high',
                volumeFactor: 1,
                parsingValidityRatio: 1,
                structuralStabilityRatio: 1,
                rationale: ['Mock high confidence'],
              },
            },
          },
        },
      },
      lastUpdatedAt: 2000,
    };
    engine.registerSchema(orderSchemaAggregate);

    const relationships = engine.discoverRelationships();
    const referenceRel = relationships.find(
      (r) =>
        r.sourceEndpointId === 'ep_orders_list' &&
        r.targetEndpointId === 'ep_user_detail',
    );

    assert.ok(referenceRel);
    assert.strictEqual(referenceRel.status, 'INFERRED');
    assert.strictEqual(referenceRel.type, 'REFERENCES');
    assert.strictEqual(referenceRel.topology, 'CROSS_RESOURCE_REFERENCE');
    assert.strictEqual(referenceRel.cardinality, 'MANY_TO_ONE');
    assert.ok(referenceRel.confidence.score >= 0.7);
    assert.ok(
      referenceRel.evidence.some((e) => e.kind === 'IDENTIFIER_NAME_MATCH'),
    );
    assert.ok(
      referenceRel.evidence.some((e) => e.kind === 'SAMPLE_VALUE_OVERLAP'),
    );
  });

  it('manages relationship lifecycle transitions (confirm, reject, persist)', () => {
    const engine = new RelationshipDiscoveryEngine();
    engine.registerEndpoint({
      id: 'ep1',
      method: 'GET',
      pathTemplate: '/users/:id',
    });
    engine.registerEndpoint({
      id: 'ep2',
      method: 'GET',
      pathTemplate: '/users/:id/posts',
    });

    const rels = engine.discoverRelationships();
    assert.ok(rels.length > 0);
    const targetRelId = rels[0]!.id;

    // Default status is INFERRED
    assert.strictEqual(rels[0]!.status, 'INFERRED');

    // Confirm relationship
    const confirmed = engine.confirmRelationship(targetRelId);
    assert.strictEqual(confirmed.status, 'CONFIRMED');

    // Re-running discovery must NOT revert CONFIRMED back to INFERRED
    const rediscovered = engine.discoverRelationships();
    const redisTarget = rediscovered.find((r) => r.id === targetRelId);
    assert.ok(redisTarget);
    assert.strictEqual(redisTarget.status, 'CONFIRMED');

    // Reject relationship
    const rejected = engine.rejectRelationship(targetRelId);
    assert.strictEqual(rejected.status, 'REJECTED');

    // Re-running discovery must NOT revert REJECTED back to INFERRED
    const rediscovered2 = engine.discoverRelationships();
    const redisTarget2 = rediscovered2.find((r) => r.id === targetRelId);
    assert.ok(redisTarget2);
    assert.strictEqual(redisTarget2.status, 'REJECTED');
  });

  it('throws when confirming or rejecting an unknown relationship', () => {
    const engine = new RelationshipDiscoveryEngine();
    assert.throws(
      () => engine.confirmRelationship('non-existent-id'),
      /Cannot confirm non-existent relationship/,
    );
    assert.throws(
      () => engine.rejectRelationship('non-existent-id'),
      /Cannot reject non-existent relationship/,
    );
  });

  it('filters relationships by minConfidence threshold and sorts deterministically', () => {
    const engine = new RelationshipDiscoveryEngine({ minConfidence: 0.6 });
    engine.registerEndpoint({
      id: 'ep1',
      method: 'GET',
      pathTemplate: '/users/:id',
    });
    engine.registerEndpoint({
      id: 'ep2',
      method: 'GET',
      pathTemplate: '/users/:id/settings',
    });

    const rels = engine.discoverRelationships({ minConfidence: 0.99 });
    // Setting threshold to 0.99 filters out relationships that are lower
    assert.strictEqual(rels.length, 0);

    const relsLower = engine.discoverRelationships({ minConfidence: 0.3 });
    assert.ok(relsLower.length > 0);
    // Verify sorting is strictly descending by score
    for (let i = 0; i < relsLower.length - 1; i++) {
      assert.ok(
        relsLower[i]!.confidence.score >= relsLower[i + 1]!.confidence.score,
      );
    }
  });

  it('penalizes conflicting evidence and reduces confidence when types clash', () => {
    const engine = new RelationshipDiscoveryEngine({ minConfidence: 0.1 });
    engine.registerEndpoint({
      id: 'ep1',
      method: 'GET',
      pathTemplate: '/users/:userId',
    });
    engine.registerEndpoint({
      id: 'ep2',
      method: 'POST',
      pathTemplate: '/settings',
    });

    // Incompatible schemas: ep1 expects userId as string, ep2 sends userId as boolean
    const ep1Schema: EndpointSchemaAggregate = {
      endpointId: 'ep1',
      responses: {
        200: {
          'application/json': {
            statusCode: 200,
            contentType: 'application/json',
            mediaType: 'application/json',
            schema: {
              type: 'object',
              fields: {
                userId: {
                  name: 'userId',
                  schema: { type: 'string' },
                  isOptional: false,
                  isNullable: false,
                  occurrences: 5,
                  totalParentObservations: 5,
                  sampleValues: ['usr_101'],
                },
              },
            },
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
                rationale: ['Mock high confidence'],
              },
            },
          },
        },
      },
      lastUpdatedAt: 2000,
    };

    const ep2Schema: EndpointSchemaAggregate = {
      endpointId: 'ep2',
      request: {
        contentType: 'application/json',
        mediaType: 'application/json',
        schema: {
          type: 'object',
          fields: {
            userId: {
              name: 'userId',
              schema: { type: 'boolean' },
              isOptional: false,
              isNullable: false,
              occurrences: 5,
              totalParentObservations: 5,
              sampleValues: [],
            },
          },
        },
        provenance: {
          totalObservations: 5,
          validJsonObservations: 5,
          emptyBodyObservations: 0,
          nonJsonObservations: 0,
          firstObservedAt: 1000,
          lastObservedAt: 2000,
          transactionIds: ['t2'],
          samplePayloads: [],
          confidence: {
            score: 0.9,
            level: 'high',
            volumeFactor: 1,
            parsingValidityRatio: 1,
            structuralStabilityRatio: 1,
            rationale: ['Mock high confidence'],
          },
        },
      },
      responses: {},
      lastUpdatedAt: 2000,
    };

    engine.registerSchema(ep1Schema);
    engine.registerSchema(ep2Schema);

    const rels = engine.discoverRelationships();
    // Conflicting types prevent valid match, so no high-confidence false relationship is emitted
    const clashingRel = rels.find(
      (r) => r.sourceEndpointId === 'ep1' && r.targetEndpointId === 'ep2',
    );
    assert.strictEqual(clashingRel, undefined);
  });

  it('prevents self-referential relationships between identical endpoints', () => {
    const engine = new RelationshipDiscoveryEngine();
    engine.registerEndpoint({
      id: 'ep1',
      method: 'GET',
      pathTemplate: '/users/:userId',
    });

    const rels = engine.discoverRelationships();
    assert.strictEqual(
      rels.some((r) => r.sourceEndpointId === r.targetEndpointId),
      false,
    );
  });
});
