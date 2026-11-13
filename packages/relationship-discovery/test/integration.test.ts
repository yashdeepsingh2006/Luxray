import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RelationshipDiscoveryEngine } from '../dist/index.js';
import type { EndpointSchemaAggregate, InferredSchema } from '@luxray/shared';

describe('API Relationship Discovery End-to-End Integration', () => {
  it('discovers complete relationship topology across a multi-entity API', () => {
    const engine = new RelationshipDiscoveryEngine({
      fingerprintSecret: 'integration-test-secret-key',
    });

    // 1. Users endpoints
    engine.registerEndpoint({
      id: 'ep_users_list',
      method: 'GET',
      pathTemplate: '/api/v1/users',
    });

    engine.registerEndpoint({
      id: 'ep_user_detail',
      method: 'GET',
      pathTemplate: '/api/v1/users/:userId',
      sampleUrls: ['https://api.example.com/api/v1/users/u_1001'],
    });

    // 2. User schema
    const userDetailSchema: InferredSchema = {
      type: 'object',
      fields: {
        id: {
          name: 'id',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 10,
          totalParentObservations: 10,
          sampleValues: ['u_1001', 'u_1002'],
        },
        email: {
          name: 'email',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 10,
          totalParentObservations: 10,
          sampleValues: ['user@example.com'],
        },
      },
    };

    engine.registerSchema({
      endpointId: 'ep_user_detail',
      responses: {
        200: {
          'application/json': {
            statusCode: 200,
            contentType: 'application/json',
            mediaType: 'application/json',
            schema: userDetailSchema,
            provenance: {
              totalObservations: 10,
              validJsonObservations: 10,
              emptyBodyObservations: 0,
              nonJsonObservations: 0,
              firstObservedAt: 1000,
              lastObservedAt: 2000,
              transactionIds: ['tx1'],
              samplePayloads: [],
              confidence: {
                score: 0.95,
                level: 'high',
                volumeFactor: 1,
                parsingValidityRatio: 1,
                structuralStabilityRatio: 1,
                rationale: ['Mock high confidence user'],
              },
            },
          },
        },
      },
      lastUpdatedAt: 2000,
    });

    // 3. User nested posts: GET /api/v1/users/:userId/posts
    engine.registerEndpoint({
      id: 'ep_user_posts',
      method: 'GET',
      pathTemplate: '/api/v1/users/:userId/posts',
      sampleUrls: ['https://api.example.com/api/v1/users/u_1001/posts'],
    });

    // 4. Standalone Posts detail: GET /api/v1/posts/:postId
    engine.registerEndpoint({
      id: 'ep_post_detail',
      method: 'GET',
      pathTemplate: '/api/v1/posts/:postId',
      sampleUrls: ['https://api.example.com/api/v1/posts/p_5001'],
    });

    // Post schema with author/user reference
    const postDetailSchema: InferredSchema = {
      type: 'object',
      fields: {
        id: {
          name: 'id',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 5,
          totalParentObservations: 5,
          sampleValues: ['p_5001'],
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
        title: {
          name: 'title',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 5,
          totalParentObservations: 5,
          sampleValues: ['My First Post'],
        },
      },
    };

    engine.registerSchema({
      endpointId: 'ep_post_detail',
      responses: {
        200: {
          'application/json': {
            statusCode: 200,
            contentType: 'application/json',
            mediaType: 'application/json',
            schema: postDetailSchema,
            provenance: {
              totalObservations: 5,
              validJsonObservations: 5,
              emptyBodyObservations: 0,
              nonJsonObservations: 0,
              firstObservedAt: 1000,
              lastObservedAt: 2000,
              transactionIds: ['tx2'],
              samplePayloads: [],
              confidence: {
                score: 0.9,
                level: 'high',
                volumeFactor: 1,
                parsingValidityRatio: 1,
                structuralStabilityRatio: 1,
                rationale: ['Mock high confidence post'],
              },
            },
          },
        },
      },
      lastUpdatedAt: 2000,
    });

    // 5. Nested comments: GET /api/v1/posts/:postId/comments
    engine.registerEndpoint({
      id: 'ep_post_comments',
      method: 'GET',
      pathTemplate: '/api/v1/posts/:postId/comments',
    });

    // 6. Utility endpoints (health check and auth action)
    engine.registerEndpoint({
      id: 'ep_health',
      method: 'GET',
      pathTemplate: '/api/v1/health',
    });

    engine.registerEndpoint({
      id: 'ep_login',
      method: 'POST',
      pathTemplate: '/api/v1/auth/login',
    });

    // Run discovery
    const relationships = engine.discoverRelationships();

    // Verify PARENT_CHILD between user and user posts
    const userToUserPosts = relationships.find(
      (r) =>
        r.sourceEndpointId === 'ep_user_detail' &&
        r.targetEndpointId === 'ep_user_posts' &&
        r.type === 'PARENT_CHILD',
    );
    assert.ok(userToUserPosts);
    assert.strictEqual(userToUserPosts.status, 'INFERRED');
    assert.ok(userToUserPosts.confidence.score >= 0.7);

    // Verify PARENT_CHILD between post and post comments
    const postToComments = relationships.find(
      (r) =>
        r.sourceEndpointId === 'ep_post_detail' &&
        r.targetEndpointId === 'ep_post_comments' &&
        r.type === 'PARENT_CHILD',
    );
    assert.ok(postToComments);
    assert.strictEqual(postToComments.status, 'INFERRED');

    // Verify collection COLLECTION_INSTANCE between users list and user detail
    const usersCollection = relationships.find(
      (r) =>
        r.sourceEndpointId === 'ep_users_list' &&
        r.targetEndpointId === 'ep_user_detail' &&
        r.type === 'COLLECTION_INSTANCE',
    );
    assert.ok(usersCollection);

    // Verify schema REFERENCES between post detail and user detail
    const postToUserReference = relationships.find(
      (r) =>
        r.sourceEndpointId === 'ep_post_detail' &&
        r.targetEndpointId === 'ep_user_detail' &&
        r.type === 'REFERENCES',
    );
    assert.ok(postToUserReference);
    assert.ok(
      postToUserReference.evidence.some(
        (e) => e.kind === 'SAMPLE_VALUE_OVERLAP',
      ),
    );

    // Verify endpoint filtering
    const userRelationships = engine.getRelationshipsForEndpoint('ep_user_detail');
    assert.ok(userRelationships.length >= 3);

    // Verify classifications
    assert.strictEqual(
      engine.getClassification('ep_health')?.type,
      'UNKNOWN',
    );
    assert.strictEqual(
      engine.getClassification('ep_login')?.type,
      'ACTION',
    );
  });
});
