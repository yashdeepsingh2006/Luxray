import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { validate } from '@readme/openapi-parser';
import YAML from 'yaml';
import type {
  EndpointAggregate,
  EndpointSchemaAggregate,
  InferredObjectSchema,
} from '@luxray/shared';
import { OpenApiGenerator } from '../dist/index.js';

describe('Independent OpenAPI Specification Validation', () => {
  const userSchema: InferredObjectSchema = {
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
          sampleValues: ['test@example.com'],
        },
        isOptional: false,
        isNullable: false,
        occurrences: 10,
        totalParentObservations: 10,
        sampleValues: ['test@example.com'],
      },
      avatarUrl: {
        name: 'avatarUrl',
        schema: {
          type: 'string',
          sampleValues: ['https://example.com/avatar.png'],
        },
        isOptional: true,
        isNullable: true,
        occurrences: 4,
        totalParentObservations: 10,
        sampleValues: ['https://example.com/avatar.png'],
      },
      age: {
        name: 'age',
        schema: {
          type: 'integer',
          sampleValues: [28],
        },
        isOptional: true,
        isNullable: false,
        occurrences: 8,
        totalParentObservations: 10,
        sampleValues: [28],
      },
    },
  };

  const endpoints: EndpointAggregate[] = [
    {
      identity: {
        id: 'GET https://api.example.com/api/v1/users',
        method: 'GET',
        origin: 'https://api.example.com',
        pathname: '/api/v1/users',
      },
      observationCount: 25,
      firstObservedAt: 1000,
      lastObservedAt: 2000,
      statusCodes: { 200: 25 },
      successCount: 25,
      failureCount: 0,
      queryParams: {
        limit: {
          name: 'limit',
          types: ['number'],
          isArray: false,
          required: false,
          occurrences: 25,
          sampleValues: ['10'],
        },
      },
      sampleUrls: ['https://api.example.com/api/v1/users?limit=10'],
      transactionIds: ['tx_1'],
    },
    {
      identity: {
        id: 'POST https://api.example.com/api/v1/users',
        method: 'POST',
        origin: 'https://api.example.com',
        pathname: '/api/v1/users',
      },
      observationCount: 5,
      firstObservedAt: 1100,
      lastObservedAt: 2100,
      statusCodes: { 201: 5 },
      successCount: 5,
      failureCount: 0,
      queryParams: {},
      sampleUrls: ['https://api.example.com/api/v1/users'],
      transactionIds: ['tx_2'],
    },
    {
      identity: {
        id: 'GET https://api.example.com/api/v1/users/:userId',
        method: 'GET',
        origin: 'https://api.example.com',
        pathname: '/api/v1/users/:userId',
      },
      observationCount: 15,
      firstObservedAt: 1200,
      lastObservedAt: 2200,
      statusCodes: { 200: 15 },
      successCount: 15,
      failureCount: 0,
      queryParams: {},
      sampleUrls: ['https://api.example.com/api/v1/users/123e4567-e89b-12d3-a456-426614174000'],
      transactionIds: ['tx_3'],
    },
  ];

  const schemas: EndpointSchemaAggregate[] = [
    {
      endpointId: 'GET https://api.example.com/api/v1/users',
      responses: {
        200: {
          'application/json': {
            statusCode: 200,
            contentType: 'application/json',
            mediaType: 'application/json',
            schema: {
              type: 'array',
              itemSchema: userSchema,
            },
            provenance: {
              totalObservations: 25,
              validJsonObservations: 25,
              emptyBodyObservations: 0,
              nonJsonObservations: 0,
              firstObservedAt: 1000,
              lastObservedAt: 2000,
              transactionIds: ['tx_1'],
              samplePayloads: [],
              confidence: {
                score: 1.0,
                level: 'high',
                volumeFactor: 1.0,
                parsingValidityRatio: 1.0,
                structuralStabilityRatio: 1.0,
                rationale: ['Solid traffic sample'],
              },
            },
          },
        },
      },
      lastUpdatedAt: 2000,
    },
    {
      endpointId: 'POST https://api.example.com/api/v1/users',
      request: {
        contentType: 'application/json',
        mediaType: 'application/json',
        schema: userSchema,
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
            score: 0.85,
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
            schema: userSchema,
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
                score: 0.85,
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
      endpointId: 'GET https://api.example.com/api/v1/users/:userId',
      responses: {
        200: {
          'application/json': {
            statusCode: 200,
            contentType: 'application/json',
            mediaType: 'application/json',
            schema: userSchema,
            provenance: {
              totalObservations: 15,
              validJsonObservations: 15,
              emptyBodyObservations: 0,
              nonJsonObservations: 0,
              firstObservedAt: 1200,
              lastObservedAt: 2200,
              transactionIds: ['tx_3'],
              samplePayloads: [],
              confidence: {
                score: 0.95,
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
  ];

  test('validates generated OpenAPI 3.1.0 document against official spec via @readme/openapi-parser', async () => {
    const generator = new OpenApiGenerator({
      openApiVersion: '3.1.0',
      info: { title: 'Validated API 3.1', version: '1.0.0' },
    });

    const doc = generator.generate({ endpoints, schemas });

    // Validate using independent parser
    const result = await validate(JSON.parse(JSON.stringify(doc)) as any);
    assert.equal(result.valid, true);
  });

  test('validates generated OpenAPI 3.0.3 document against official spec via @readme/openapi-parser', async () => {
    const generator = new OpenApiGenerator({
      openApiVersion: '3.0.3',
      info: { title: 'Validated API 3.0', version: '1.0.0' },
    });

    const doc = generator.generate({ endpoints, schemas });

    // Verify no 3.1-only dialect or array types leak into 3.0.3
    assert.equal((doc as any).jsonSchemaDialect, undefined);

    const docJson = JSON.parse(JSON.stringify(doc));
    const result = await validate(docJson as any);
    assert.equal(result.valid, true);
  });

  test('parses generated YAML output using independent YAML parser', () => {
    const generator = new OpenApiGenerator({
      openApiVersion: '3.1.0',
    });

    const yamlString = generator.generateYaml({ endpoints, schemas });
    const parsed = YAML.parse(yamlString);

    assert.equal(typeof parsed, 'object');
    assert.equal(parsed.openapi, '3.1.0');
    assert.ok(parsed.paths['/api/v1/users']);
    assert.ok(parsed.paths['/api/v1/users/{userId}']);
    assert.ok(parsed.components?.schemas?.User);
  });

  test('guarantees all operation IDs are globally unique', () => {
    // Endpoints with duplicate natural IDs
    const duplicateEndpoints: EndpointAggregate[] = [
      endpoints[0]!,
      {
        ...endpoints[0]!,
        identity: {
          id: 'GET https://internal.example.com/api/v1/users',
          method: 'GET',
          origin: 'https://internal.example.com',
          pathname: '/api/v1/users',
        },
      },
    ];

    const generator = new OpenApiGenerator();
    const doc = generator.generate({ endpoints: duplicateEndpoints });

    const operationIds: string[] = [];
    for (const pathItem of Object.values(doc.paths)) {
      for (const op of [pathItem.get, pathItem.post, pathItem.put, pathItem.delete]) {
        if (op?.operationId) operationIds.push(op.operationId);
      }
    }

    const uniqueSet = new Set(operationIds);
    assert.equal(uniqueSet.size, operationIds.length);
  });

  test('guarantees every path parameter in URI template has a required in: path parameter', () => {
    const generator = new OpenApiGenerator();
    const doc = generator.generate({ endpoints, schemas });

    for (const [pathKey, pathItem] of Object.entries(doc.paths)) {
      const templateMatches = pathKey.match(/\{([a-zA-Z0-9_]+)\}/g) ?? [];
      const templateParamNames = templateMatches.map((m) => m.slice(1, -1));

      for (const op of [pathItem.get, pathItem.post, pathItem.put, pathItem.delete]) {
        if (!op) continue;
        const opParams = op.parameters ?? [];
        for (const name of templateParamNames) {
          const match = opParams.find(
            (p) => 'name' in p && p.name === name && p.in === 'path',
          );
          assert.ok(match, `Missing in: path parameter ${name} in ${pathKey}`);
          assert.equal(
            (match as any).required,
            true,
            `Path parameter ${name} must be required: true`,
          );
        }
      }
    }
  });

  test('guarantees all $ref values resolve to existing components', () => {
    const generator = new OpenApiGenerator();
    const doc = generator.generate({ endpoints, schemas });

    const registeredSchemas = Object.keys(doc.components?.schemas ?? {});

    const checkRefs = (obj: any) => {
      if (!obj || typeof obj !== 'object') return;
      if (typeof obj.$ref === 'string') {
        const ref: string = obj.$ref;
        assert.ok(
          ref.startsWith('#/components/schemas/'),
          `Invalid $ref format: ${ref}`,
        );
        const schemaName = ref.replace('#/components/schemas/', '');
        assert.ok(
          registeredSchemas.includes(schemaName),
          `Unresolved $ref: ${ref}`,
        );
      }
      for (const val of Object.values(obj)) {
        checkRefs(val);
      }
    };

    checkRefs(doc.paths);
  });
});
