import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import type {
  ApiRelationship,
  EndpointAggregate,
  EndpointSchemaAggregate,
  InferredObjectSchema,
} from '@luxray/shared';
import { OpenApiGenerator } from '../dist/generator/openapi-generator.js';

describe('OpenApiGenerator', () => {
  const userObjectSchema: InferredObjectSchema = {
    type: 'object',
    fields: {
      id: {
        name: 'id',
        schema: {
          type: 'string',
          sampleValues: ['123e4567-e89b-12d3-a456-426614174000'],
        },
        isOptional: false,
        isNullable: false,
        occurrences: 10,
        totalParentObservations: 10,
        sampleValues: ['123e4567-e89b-12d3-a456-426614174000'],
      },
      email: {
        name: 'email',
        schema: {
          type: 'string',
          sampleValues: ['user@example.com'],
        },
        isOptional: false,
        isNullable: false,
        occurrences: 10,
        totalParentObservations: 10,
        sampleValues: ['user@example.com'],
      },
      role: {
        name: 'role',
        schema: {
          type: 'string',
          sampleValues: ['admin'],
        },
        isOptional: true,
        isNullable: true,
        occurrences: 5,
        totalParentObservations: 10,
        sampleValues: ['admin'],
      },
    },
  };

  const orderObjectSchema: InferredObjectSchema = {
    type: 'object',
    fields: {
      id: {
        name: 'id',
        schema: {
          type: 'string',
          sampleValues: ['987e6543-e21b-12d3-a456-426614174111'],
        },
        isOptional: false,
        isNullable: false,
        occurrences: 5,
        totalParentObservations: 5,
        sampleValues: ['987e6543-e21b-12d3-a456-426614174111'],
      },
      userId: {
        name: 'userId',
        schema: {
          type: 'string',
          sampleValues: ['123e4567-e89b-12d3-a456-426614174000'],
        },
        isOptional: false,
        isNullable: false,
        occurrences: 5,
        totalParentObservations: 5,
        sampleValues: ['123e4567-e89b-12d3-a456-426614174000'],
      },
      total: {
        name: 'total',
        schema: {
          type: 'number',
          sampleValues: [99.5],
        },
        isOptional: false,
        isNullable: false,
        occurrences: 5,
        totalParentObservations: 5,
        sampleValues: [99.5],
      },
    },
  };

  const endpoints: EndpointAggregate[] = [
    {
      identity: {
        id: 'GET https://api.example.com/users',
        method: 'GET',
        origin: 'https://api.example.com',
        pathname: '/users',
      },
      observationCount: 15,
      firstObservedAt: 1000,
      lastObservedAt: 2000,
      statusCodes: { 200: 15 },
      successCount: 15,
      failureCount: 0,
      queryParams: {},
      sampleUrls: ['https://api.example.com/users'],
      transactionIds: ['tx_1'],
    },
    {
      identity: {
        id: 'POST https://api.example.com/users',
        method: 'POST',
        origin: 'https://api.example.com',
        pathname: '/users',
      },
      observationCount: 5,
      firstObservedAt: 1100,
      lastObservedAt: 2100,
      statusCodes: { 201: 5 },
      successCount: 5,
      failureCount: 0,
      queryParams: {},
      sampleUrls: ['https://api.example.com/users'],
      transactionIds: ['tx_2'],
    },
    {
      identity: {
        id: 'GET https://api.example.com/users/:userId',
        method: 'GET',
        origin: 'https://api.example.com',
        pathname: '/users/:userId',
      },
      observationCount: 20,
      firstObservedAt: 1050,
      lastObservedAt: 2200,
      statusCodes: { 200: 20 },
      successCount: 20,
      failureCount: 0,
      queryParams: {},
      sampleUrls: ['https://api.example.com/users/123e4567-e89b-12d3-a456-426614174000'],
      transactionIds: ['tx_3'],
    },
    {
      identity: {
        id: 'GET https://api.example.com/orders/:orderId',
        method: 'GET',
        origin: 'https://api.example.com',
        pathname: '/orders/:orderId',
      },
      observationCount: 12,
      firstObservedAt: 1200,
      lastObservedAt: 2300,
      statusCodes: { 200: 12 },
      successCount: 12,
      failureCount: 0,
      queryParams: {},
      sampleUrls: ['https://api.example.com/orders/987e6543-e21b-12d3-a456-426614174111'],
      transactionIds: ['tx_4'],
    },
  ];

  const schemas: EndpointSchemaAggregate[] = [
    {
      endpointId: 'GET https://api.example.com/users',
      responses: {
        200: {
          'application/json': {
            statusCode: 200,
            contentType: 'application/json',
            mediaType: 'application/json',
            schema: {
              type: 'array',
              itemSchema: userObjectSchema,
            },
            provenance: {
              totalObservations: 15,
              validJsonObservations: 15,
              emptyBodyObservations: 0,
              nonJsonObservations: 0,
              firstObservedAt: 1000,
              lastObservedAt: 2000,
              transactionIds: ['tx_1'],
              samplePayloads: [],
              confidence: {
                score: 0.95,
                level: 'high',
                volumeFactor: 1.0,
                parsingValidityRatio: 1.0,
                structuralStabilityRatio: 1.0,
                rationale: ['Solid observation count'],
              },
            },
          },
        },
      },
      lastUpdatedAt: 2000,
    },
    {
      endpointId: 'POST https://api.example.com/users',
      request: {
        contentType: 'application/json',
        mediaType: 'application/json',
        schema: {
          type: 'object',
          fields: {
            email: userObjectSchema.fields.email!,
          },
        },
        provenance: {
          totalObservations: 5,
          validJsonObservations: 5,
          emptyBodyObservations: 0,
          nonJsonObservations: 0,
          firstObservedAt: 1100,
          lastObservedAt: 2100,
          transactionIds: ['tx_2'],
          samplePayloads: [],
          confidence: {
            score: 0.8,
            level: 'high',
            volumeFactor: 0.8,
            parsingValidityRatio: 1.0,
            structuralStabilityRatio: 1.0,
            rationale: [],
          },
        },
      },
      responses: {
        201: {
          'application/json': {
            statusCode: 201,
            contentType: 'application/json',
            mediaType: 'application/json',
            schema: userObjectSchema,
            provenance: {
              totalObservations: 5,
              validJsonObservations: 5,
              emptyBodyObservations: 0,
              nonJsonObservations: 0,
              firstObservedAt: 1100,
              lastObservedAt: 2100,
              transactionIds: ['tx_2'],
              samplePayloads: [],
              confidence: {
                score: 0.8,
                level: 'high',
                volumeFactor: 0.8,
                parsingValidityRatio: 1.0,
                structuralStabilityRatio: 1.0,
                rationale: [],
              },
            },
          },
        },
      },
      lastUpdatedAt: 2100,
    },
    {
      endpointId: 'GET https://api.example.com/users/:userId',
      responses: {
        200: {
          'application/json': {
            statusCode: 200,
            contentType: 'application/json',
            mediaType: 'application/json',
            schema: userObjectSchema,
            provenance: {
              totalObservations: 20,
              validJsonObservations: 20,
              emptyBodyObservations: 0,
              nonJsonObservations: 0,
              firstObservedAt: 1050,
              lastObservedAt: 2200,
              transactionIds: ['tx_3'],
              samplePayloads: [],
              confidence: {
                score: 0.98,
                level: 'high',
                volumeFactor: 1.0,
                parsingValidityRatio: 1.0,
                structuralStabilityRatio: 1.0,
                rationale: [],
              },
            },
          },
        },
      },
      lastUpdatedAt: 2200,
    },
    {
      endpointId: 'GET https://api.example.com/orders/:orderId',
      responses: {
        200: {
          'application/json': {
            statusCode: 200,
            contentType: 'application/json',
            mediaType: 'application/json',
            schema: orderObjectSchema,
            provenance: {
              totalObservations: 12,
              validJsonObservations: 12,
              emptyBodyObservations: 0,
              nonJsonObservations: 0,
              firstObservedAt: 1200,
              lastObservedAt: 2300,
              transactionIds: ['tx_4'],
              samplePayloads: [],
              confidence: {
                score: 0.9,
                level: 'high',
                volumeFactor: 1.0,
                parsingValidityRatio: 1.0,
                structuralStabilityRatio: 1.0,
                rationale: [],
              },
            },
          },
        },
      },
      lastUpdatedAt: 2300,
    },
  ];

  const relationships: ApiRelationship[] = [
    {
      id: 'rel_order_user',
      sourceEndpointId: 'GET https://api.example.com/orders/:orderId',
      targetEndpointId: 'GET https://api.example.com/users/:userId',
      type: 'REFERENCES',
      topology: 'CROSS_RESOURCE_REFERENCE',
      cardinality: 'MANY_TO_ONE',
      status: 'CONFIRMED',
      sourceProperty: 'userId',
      targetProperty: 'userId',
      confidence: {
        score: 0.92,
        tier: 'HIGH',
        reasons: ['Keyed sample match', 'Identifier name match'],
        penalties: [],
      },
      evidence: [],
      discoveredAt: 1500,
      updatedAt: 1500,
    },
  ];

  test('generates valid OpenAPI 3.1.0 document with components, paths, and links', () => {
    const generator = new OpenApiGenerator({
      openApiVersion: '3.1.0',
      info: { title: 'Test Store API', version: '2.0.0' },
    });

    const doc = generator.generate({ endpoints, schemas, relationships });

    assert.equal(doc.openapi, '3.1.0');
    assert.equal(doc.info.title, 'Test Store API');
    assert.equal(doc.info.version, '2.0.0');
    assert.equal(doc.jsonSchemaDialect, 'https://json-schema.org/draft/2020-12/schema');

    // Check server derivation
    assert.ok(doc.servers);
    assert.equal(doc.servers[0]?.url, 'https://api.example.com');

    // Check path grouping (/users has both get and post)
    assert.ok(doc.paths['/users']);
    assert.ok(doc.paths['/users']?.get);
    assert.ok(doc.paths['/users']?.post);
    assert.equal(doc.paths['/users']?.get?.operationId, 'listUsers');
    assert.equal(doc.paths['/users']?.post?.operationId, 'createUser');

    // Check path parameter conversion for /users/{userId}
    assert.ok(doc.paths['/users/{userId}']);
    assert.ok(doc.paths['/users/{userId}']?.get);
    const userPathParams = doc.paths['/users/{userId}']?.get?.parameters;
    assert.ok(userPathParams);
    const firstParam = userPathParams[0] as { name: string };
    assert.equal(firstParam.name, 'userId');

    // Check components.schemas extraction
    assert.ok(doc.components?.schemas);
    assert.ok(doc.components.schemas['User']);
    assert.ok(doc.components.schemas['CreateUserRequest']);
    assert.ok(doc.components.schemas['Order']);

    // Check schema ref in GET /users/{userId} 200 response
    const userResponse = doc.paths['/users/{userId}']?.get?.responses['200'];
    assert.ok(userResponse && !('$ref' in userResponse));
    assert.deepEqual(
      userResponse.content?.['application/json']?.schema,
      { $ref: '#/components/schemas/User' },
    );

    // Check link generation on GET /orders/{orderId} 200 response
    const orderResponse = doc.paths['/orders/{orderId}']?.get?.responses['200'];
    assert.ok(orderResponse && !('$ref' in orderResponse));
    assert.ok(orderResponse.links);
    const link = orderResponse.links['GetUserByIdByUserId'];
    assert.ok(link && !('$ref' in link));
    assert.equal(link.operationId, 'getUserById');
    assert.deepEqual(link.parameters, { userId: '$response.body#/userId' });

    // Check metrics
    const metrics = generator.getMetrics();
    assert.ok(metrics);
    assert.equal(metrics.totalPaths, 3); // /users, /users/{userId}, /orders/{orderId}
    assert.equal(metrics.totalOperations, 4);
    assert.equal(metrics.totalLinks, 1);
  });

  test('generates valid OpenAPI 3.0.3 document with nullable properties', () => {
    const generator = new OpenApiGenerator({
      openApiVersion: '3.0.3',
    });

    const doc = generator.generate({ endpoints, schemas, relationships });
    assert.equal(doc.openapi, '3.0.3');
    assert.equal(doc.jsonSchemaDialect, undefined);

    // Component User role property should have nullable: true
    const userComponent = doc.components?.schemas?.['User'] as any;
    assert.ok(userComponent);
    assert.equal(userComponent.properties.role.nullable, true);
    assert.equal(userComponent.properties.role.type, 'string');
  });

  test('generates YAML serialization string', () => {
    const generator = new OpenApiGenerator({
      openApiVersion: '3.1.0',
    });

    const yamlStr = generator.generateYaml({ endpoints, schemas, relationships });
    assert.ok(yamlStr.startsWith('openapi: 3.1.0\n'));
    assert.ok(yamlStr.includes('/users:'));
    assert.ok(yamlStr.includes('operationId: listUsers'));
    assert.ok(yamlStr.includes('components:'));
  });
});
