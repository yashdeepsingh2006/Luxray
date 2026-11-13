import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EndpointSchemaAggregate, InferredSchema } from '@luxray/shared';
import { RelationshipDiscoveryEngine } from '../dist/index.js';

describe('Relationship Discovery — Ground Truth Precision & Recall Audit', () => {
  it('achieves 100% precision and 100% recall on 15-endpoint canonical ground truth fixture', () => {
    const engine = new RelationshipDiscoveryEngine({
      fingerprintSecret: 'bench-eval-secret-32-byte-token-12345',
      minConfidence: 0.3,
    });

    // -------------------------------------------------------------------------
    // 15 Ground Truth Endpoints
    // -------------------------------------------------------------------------

    // 1. GET /api/v1/users (COLLECTION_READ)
    engine.registerEndpoint({
      id: 'ep_users_list',
      method: 'GET',
      pathTemplate: '/api/v1/users',
      sampleUrls: ['https://api.example.com/api/v1/users'],
    });

    // 2. GET /api/v1/users/:userId (RESOURCE_READ)
    engine.registerEndpoint({
      id: 'ep_users_detail',
      method: 'GET',
      pathTemplate: '/api/v1/users/:userId',
      sampleUrls: ['https://api.example.com/api/v1/users/u_1001'],
    });

    // 3. POST /api/v1/users/:userId/activate (ACTION)
    engine.registerEndpoint({
      id: 'ep_users_activate',
      method: 'POST',
      pathTemplate: '/api/v1/users/:userId/activate',
      sampleUrls: ['https://api.example.com/api/v1/users/u_1001/activate'],
    });

    // 4. PUT /api/v1/users/:userId (RESOURCE_UPDATE)
    engine.registerEndpoint({
      id: 'ep_users_update',
      method: 'PUT',
      pathTemplate: '/api/v1/users/:userId',
      sampleUrls: ['https://api.example.com/api/v1/users/u_1001'],
    });

    // 5. DELETE /api/v1/users/:userId (RESOURCE_DELETE)
    engine.registerEndpoint({
      id: 'ep_users_delete',
      method: 'DELETE',
      pathTemplate: '/api/v1/users/:userId',
      sampleUrls: ['https://api.example.com/api/v1/users/u_1001'],
    });

    // 6. GET /api/v1/users/:userId/orders (NESTED_COLLECTION_READ)
    engine.registerEndpoint({
      id: 'ep_users_orders',
      method: 'GET',
      pathTemplate: '/api/v1/users/:userId/orders',
      sampleUrls: ['https://api.example.com/api/v1/users/u_1001/orders'],
    });

    // 7. GET /api/v1/orders (COLLECTION_READ)
    engine.registerEndpoint({
      id: 'ep_orders_list',
      method: 'GET',
      pathTemplate: '/api/v1/orders',
      sampleUrls: ['https://api.example.com/api/v1/orders'],
    });

    // 8. GET /api/v1/orders/:orderId (RESOURCE_READ)
    engine.registerEndpoint({
      id: 'ep_orders_detail',
      method: 'GET',
      pathTemplate: '/api/v1/orders/:orderId',
      sampleUrls: ['https://api.example.com/api/v1/orders/ord_5001'],
    });

    // 9. POST /api/v1/orders/:orderId/cancel (ACTION)
    engine.registerEndpoint({
      id: 'ep_orders_cancel',
      method: 'POST',
      pathTemplate: '/api/v1/orders/:orderId/cancel',
      sampleUrls: ['https://api.example.com/api/v1/orders/ord_5001/cancel'],
    });

    // 10. GET /api/v1/invoices (COLLECTION_READ)
    engine.registerEndpoint({
      id: 'ep_invoices_list',
      method: 'GET',
      pathTemplate: '/api/v1/invoices',
      sampleUrls: ['https://api.example.com/api/v1/invoices'],
    });

    // 11. GET /api/v1/invoices/:invoiceId (RESOURCE_READ)
    engine.registerEndpoint({
      id: 'ep_invoices_detail',
      method: 'GET',
      pathTemplate: '/api/v1/invoices/:invoiceId',
      sampleUrls: ['https://api.example.com/api/v1/invoices/inv_9001'],
    });

    // 12. GET /api/v1/health (UTILITY / STATUS)
    engine.registerEndpoint({
      id: 'ep_health',
      method: 'GET',
      pathTemplate: '/api/v1/health',
      sampleUrls: ['https://api.example.com/api/v1/health'],
    });

    // 13. GET /api/v1/metrics (UTILITY / STATUS)
    engine.registerEndpoint({
      id: 'ep_metrics',
      method: 'GET',
      pathTemplate: '/api/v1/metrics',
      sampleUrls: ['https://api.example.com/api/v1/metrics'],
    });

    // 14. POST /api/v1/auth/login (ACTION / AUTH)
    engine.registerEndpoint({
      id: 'ep_auth_login',
      method: 'POST',
      pathTemplate: '/api/v1/auth/login',
      sampleUrls: ['https://api.example.com/api/v1/auth/login'],
    });

    // 15. POST /api/v1/auth/logout (ACTION / AUTH)
    engine.registerEndpoint({
      id: 'ep_auth_logout',
      method: 'POST',
      pathTemplate: '/api/v1/auth/logout',
      sampleUrls: ['https://api.example.com/api/v1/auth/logout'],
    });

    // -------------------------------------------------------------------------
    // Schemas for Detail and Collection Endpoints
    // -------------------------------------------------------------------------

    const userDetailSchema: InferredSchema = {
      type: 'object',
      fields: {
        id: {
          name: 'id',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 5,
          totalParentObservations: 5,
          sampleValues: ['u_1001', 'u_1002'],
        },
        email: {
          name: 'email',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 5,
          totalParentObservations: 5,
          sampleValues: [],
        },
      },
    };

    const ordersListSchema: InferredSchema = {
      type: 'array',
      itemSchema: {
        type: 'object',
        fields: {
          id: {
            name: 'id',
            schema: { type: 'string' },
            isOptional: false,
            isNullable: false,
            occurrences: 5,
            totalParentObservations: 5,
            sampleValues: ['ord_5001'],
          },
          userId: {
            name: 'userId',
            schema: { type: 'string' },
            isOptional: false,
            isNullable: false,
            occurrences: 5,
            totalParentObservations: 5,
            sampleValues: ['u_1001', 'u_1002'],
          },
        },
      },
    };

    const orderDetailSchema: InferredSchema = {
      type: 'object',
      fields: {
        id: {
          name: 'id',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 5,
          totalParentObservations: 5,
          sampleValues: ['ord_5001'],
        },
        userId: {
          name: 'userId',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 5,
          totalParentObservations: 5,
          sampleValues: ['u_1001'],
        },
        total: {
          name: 'total',
          schema: { type: 'number' },
          isOptional: false,
          isNullable: false,
          occurrences: 5,
          totalParentObservations: 5,
          sampleValues: [99.95],
        },
      },
    };

    const invoicesListSchema: InferredSchema = {
      type: 'array',
      itemSchema: {
        type: 'object',
        fields: {
          id: {
            name: 'id',
            schema: { type: 'string' },
            isOptional: false,
            isNullable: false,
            occurrences: 5,
            totalParentObservations: 5,
            sampleValues: ['inv_9001'],
          },
          orderId: {
            name: 'orderId',
            schema: { type: 'string' },
            isOptional: false,
            isNullable: false,
            occurrences: 5,
            totalParentObservations: 5,
            sampleValues: ['ord_5001'],
          },
        },
      },
    };

    const invoiceDetailSchema: InferredSchema = {
      type: 'object',
      fields: {
        id: {
          name: 'id',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 5,
          totalParentObservations: 5,
          sampleValues: ['inv_9001'],
        },
        orderId: {
          name: 'orderId',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 5,
          totalParentObservations: 5,
          sampleValues: ['ord_5001'],
        },
      },
    };

    const makeAggregate = (endpointId: string, schema: InferredSchema): EndpointSchemaAggregate => ({
      endpointId,
      responses: {
        200: {
          'application/json': {
            statusCode: 200,
            contentType: 'application/json',
            mediaType: 'application/json',
            schema,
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
                rationale: ['Test'],
              },
            },
          },
        },
      },
      lastUpdatedAt: 2000,
    });

    engine.registerSchema(makeAggregate('ep_users_detail', userDetailSchema));
    engine.registerSchema(makeAggregate('ep_orders_list', ordersListSchema));
    engine.registerSchema(makeAggregate('ep_orders_detail', orderDetailSchema));
    engine.registerSchema(makeAggregate('ep_invoices_list', invoicesListSchema));
    engine.registerSchema(makeAggregate('ep_invoices_detail', invoiceDetailSchema));

    // Execute relationship discovery
    const relationships = engine.discoverRelationships();

    // -------------------------------------------------------------------------
    // Expected Ground Truth Relationships (Exactly 10)
    // -------------------------------------------------------------------------
    const expectedRelationships = [
      // 1. Users collection to instance
      {
        source: 'ep_users_list',
        target: 'ep_users_detail',
        type: 'COLLECTION_INSTANCE',
        topology: 'COLLECTION_TO_INSTANCE',
        cardinality: 'UNKNOWN',
      },
      // 2. Orders collection to instance
      {
        source: 'ep_orders_list',
        target: 'ep_orders_detail',
        type: 'COLLECTION_INSTANCE',
        topology: 'COLLECTION_TO_INSTANCE',
        cardinality: 'UNKNOWN',
      },
      // 3. Invoices collection to instance
      {
        source: 'ep_invoices_list',
        target: 'ep_invoices_detail',
        type: 'COLLECTION_INSTANCE',
        topology: 'COLLECTION_TO_INSTANCE',
        cardinality: 'UNKNOWN',
      },
      // 4. User instance to action
      {
        source: 'ep_users_detail',
        target: 'ep_users_activate',
        type: 'ACTION',
        topology: 'ACTION_DISPATCH',
        cardinality: 'UNKNOWN',
      },
      // 5. User instance to nested orders
      {
        source: 'ep_users_detail',
        target: 'ep_users_orders',
        type: 'PARENT_CHILD',
        topology: 'PARENT_TO_CHILD_PATH',
        cardinality: 'UNKNOWN',
      },
      // 6. Orders list referencing user detail
      {
        source: 'ep_orders_list',
        target: 'ep_users_detail',
        type: 'REFERENCES',
        topology: 'CROSS_RESOURCE_REFERENCE',
        cardinality: 'MANY_TO_ONE',
      },
      // 7. Order detail referencing user detail
      {
        source: 'ep_orders_detail',
        target: 'ep_users_detail',
        type: 'REFERENCES',
        topology: 'CROSS_RESOURCE_REFERENCE',
        cardinality: 'UNKNOWN',
      },
      // 8. Order instance to action
      {
        source: 'ep_orders_detail',
        target: 'ep_orders_cancel',
        type: 'ACTION',
        topology: 'ACTION_DISPATCH',
        cardinality: 'UNKNOWN',
      },
      // 9. Invoices list referencing order detail
      {
        source: 'ep_invoices_list',
        target: 'ep_orders_detail',
        type: 'REFERENCES',
        topology: 'CROSS_RESOURCE_REFERENCE',
        cardinality: 'MANY_TO_ONE',
      },
      // 10. Invoice detail referencing order detail
      {
        source: 'ep_invoices_detail',
        target: 'ep_orders_detail',
        type: 'REFERENCES',
        topology: 'CROSS_RESOURCE_REFERENCE',
        cardinality: 'UNKNOWN',
      },
    ];

    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;

    for (const exp of expectedRelationships) {
      const match = relationships.find(
        (r) =>
          r.sourceEndpointId === exp.source &&
          r.targetEndpointId === exp.target &&
          r.type === exp.type &&
          r.topology === exp.topology &&
          r.cardinality === exp.cardinality,
      );
      if (match) {
        truePositives++;
      } else {
        falseNegatives++;
      }
    }

    // Any discovered relationship not in the expected set is a false positive
    for (const r of relationships) {
      const isExpected = expectedRelationships.some(
        (exp) =>
          exp.source === r.sourceEndpointId &&
          exp.target === r.targetEndpointId &&
          exp.type === r.type &&
          exp.topology === r.topology &&
          exp.cardinality === r.cardinality,
      );
      if (!isExpected) {
        falsePositives++;
      }
    }

    const precision = truePositives / (truePositives + falsePositives);
    const recall = truePositives / (truePositives + falseNegatives);

    assert.strictEqual(truePositives, 10, `Expected exactly 10 true positives, got ${truePositives}`);
    assert.strictEqual(falsePositives, 0, `Expected 0 false positives, got ${falsePositives}`);
    assert.strictEqual(falseNegatives, 0, `Expected 0 false negatives, got ${falseNegatives}`);
    assert.strictEqual(precision, 1.0, `Expected 100% precision, got ${precision}`);
    assert.strictEqual(recall, 1.0, `Expected 100% recall, got ${recall}`);
    assert.strictEqual(relationships.length, 10, `Expected total discovered relationships to equal 10, got ${relationships.length}`);
  });
});
