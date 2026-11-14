import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import YAML from 'yaml';
import type {
  ApiRelationship,
  EndpointAggregate,
  EndpointSchemaAggregate,
  InferredObjectSchema,
} from '@luxray/shared';
import {
  ComponentRegistry,
  computeSchemaFingerprint,
} from '../dist/components/component-registry.js';
import { convertRelationshipToLink } from '../dist/converters/link-converter.js';
import {
  extractParamSampleValues,
  inferPathParameterSchema,
  isSafeExampleValue,
} from '../dist/converters/parameter-converter.js';
import { convertRequestBody } from '../dist/converters/request-converter.js';
import { convertSchema } from '../dist/converters/schema-converter.js';
import { serializeToYaml } from '../dist/serializers/serializer.js';
import { OpenApiGenerator } from '../dist/index.js';

describe('Adversarial Audit — Correctness & Security', () => {
  describe('1. Relationship-to-Link Correctness & Negative Assertions', () => {
    const validRel: ApiRelationship = {
      id: 'rel_1',
      sourceEndpointId: 'GET /orders/:id',
      targetEndpointId: 'GET /users/:userId',
      type: 'REFERENCES',
      status: 'CONFIRMED',
      sourceProperty: 'userId',
      targetProperty: 'userId',
      confidence: { score: 0.9, tier: 'HIGH', reasons: ['Name match'], penalties: [] },
      evidence: [{ kind: 'IDENTIFIER_NAME_MATCH', weight: 0.9, description: 'Matched' }],
      discoveredAt: 1,
      updatedAt: 1,
    };

    test('rejects link generation when target operation does not exist', () => {
      const link = convertRelationshipToLink({
        relationship: validRel,
        targetOperationId: undefined,
      });
      assert.equal(link, undefined);
    });

    test('rejects link generation when relationship status is REJECTED', () => {
      const rejectedRel: ApiRelationship = {
        ...validRel,
        status: 'REJECTED',
      };
      const link = convertRelationshipToLink({
        relationship: rejectedRel,
        targetOperationId: 'getUserById',
        targetParameters: [{ name: 'userId', in: 'path' }],
      });
      assert.equal(link, undefined);
    });

    test('rejects link generation when source response is an array collection', () => {
      const link = convertRelationshipToLink({
        relationship: validRel,
        targetOperationId: 'getUserById',
        targetParameters: [{ name: 'userId', in: 'path' }],
        sourceResponseSchema: {
          type: 'array',
          itemSchema: { type: 'object', fields: {} },
        },
      });
      assert.equal(link, undefined);
    });

    test('rejects link generation when sourceProperty does not exist on source response object', () => {
      const link = convertRelationshipToLink({
        relationship: validRel, // requires sourceProperty: 'userId'
        targetOperationId: 'getUserById',
        targetParameters: [{ name: 'userId', in: 'path' }],
        sourceResponseSchema: {
          type: 'object',
          fields: {
            id: {
              name: 'id',
              schema: { type: 'string' },
              isOptional: false,
              isNullable: false,
              occurrences: 1,
              totalParentObservations: 1,
              sampleValues: [],
            },
            // 'userId' is missing!
          },
        },
      });
      assert.equal(link, undefined);
    });

    test('rejects link generation when target operation does not accept the target parameter', () => {
      const link = convertRelationshipToLink({
        relationship: validRel,
        targetOperationId: 'listUsers',
        targetParameters: [{ name: 'limit', in: 'query' }], // No userId parameter!
        sourceResponseSchema: {
          type: 'object',
          fields: {
            userId: {
              name: 'userId',
              schema: { type: 'string' },
              isOptional: false,
              isNullable: false,
              occurrences: 1,
              totalParentObservations: 1,
              sampleValues: [],
            },
          },
        },
      });
      assert.equal(link, undefined);
    });

    test('preserves unsupported relationships in operation x-luxray-relationships extension', () => {
      const generator = new OpenApiGenerator();
      const doc = generator.generate({
        endpoints: [
          {
            identity: { id: 'GET /orders', method: 'GET', origin: 'https://api.example.com', pathname: '/orders' },
            observationCount: 1, firstObservedAt: 1, lastObservedAt: 1, statusCodes: { 200: 1 }, successCount: 1, failureCount: 0, queryParams: {}, sampleUrls: [], transactionIds: []
          },
        ],
        relationships: [
          {
            id: 'rel_unsupported',
            sourceEndpointId: 'GET /orders',
            targetEndpointId: 'GET /unknown',
            type: 'REFERENCES',
            status: 'INFERRED',
            confidence: { score: 0.7, tier: 'MEDIUM', reasons: ['partial'], penalties: [] },
            evidence: [],
            discoveredAt: 1,
            updatedAt: 1,
          },
        ],
      });

      const getOrders = doc.paths['/orders']?.get as any;
      assert.ok(getOrders['x-luxray-relationships']);
      assert.equal(getOrders['x-luxray-relationships'][0].id, 'rel_unsupported');
    });
  });

  describe('2. Conservative Inference Semantics', () => {
    test('strictly enforces required: false for query parameters by default', () => {
      const generator = new OpenApiGenerator();
      const doc = generator.generate({
        endpoints: [
          {
            identity: { id: 'GET /items', method: 'GET', origin: 'https://api.example.com', pathname: '/items' },
            observationCount: 100,
            firstObservedAt: 1,
            lastObservedAt: 2,
            statusCodes: { 200: 100 },
            successCount: 100,
            failureCount: 0,
            queryParams: {
              filter: {
                name: 'filter',
                types: ['string'],
                isArray: false,
                required: false,
                occurrences: 100, // 100% presence
                sampleValues: ['active'],
              },
            },
            sampleUrls: [],
            transactionIds: [],
          },
        ],
      });

      const filterParam = doc.paths['/items']?.get?.parameters?.[0] as any;
      assert.equal(filterParam.name, 'filter');
      assert.equal(filterParam.required, false);
      assert.equal(filterParam['x-luxray-observed-presence'], 'always');
    });

    test('marks requestBody required only with mutation method, zero empty bodies, and high confidence', () => {
      const postAggregate: EndpointSchemaAggregate = {
        endpointId: 'POST /items',
        request: {
          contentType: 'application/json',
          mediaType: 'application/json',
          schema: { type: 'object', fields: {} },
          provenance: {
            totalObservations: 10,
            validJsonObservations: 10,
            emptyBodyObservations: 0,
            nonJsonObservations: 0,
            firstObservedAt: 1,
            lastObservedAt: 2,
            transactionIds: [],
            samplePayloads: [],
            confidence: { score: 0.95, level: 'high', volumeFactor: 1, parsingValidityRatio: 1, structuralStabilityRatio: 1, rationale: [] },
          },
        },
        responses: {},
        lastUpdatedAt: 1,
      };

      // Mutation with 0 empty observations + high confidence -> required: true
      const req1 = convertRequestBody(postAggregate, { method: 'POST' });
      assert.equal(req1?.required, true);

      // When empty bodies were observed -> required: false
      const postWithEmptyAggregate: EndpointSchemaAggregate = {
        ...postAggregate,
        request: {
          ...postAggregate.request!,
          provenance: {
            ...postAggregate.request!.provenance,
            emptyBodyObservations: 2,
          },
        },
      };
      const req2 = convertRequestBody(postWithEmptyAggregate, { method: 'POST' });
      assert.equal(req2?.required, false);

      // GET request should not require body
      const req3 = convertRequestBody(postAggregate, { method: 'GET' });
      assert.equal(req3?.required, false);
    });

    test('extracts parameter sample values from exact matching path segments', () => {
      const pathTemplate = '/orgs/:orgId/repos/:repoId';
      const sampleUrls = [
        'https://api.example.com/orgs/my-org/repos/12345',
        'https://api.example.com/orgs/my-org/repos/67890',
      ];

      const orgSamples = extractParamSampleValues('orgId', pathTemplate, sampleUrls);
      assert.deepEqual(orgSamples, ['my-org', 'my-org']);

      const repoSamples = extractParamSampleValues('repoId', pathTemplate, sampleUrls);
      assert.deepEqual(repoSamples, ['12345', '67890']);

      const repoSchema = inferPathParameterSchema('repoId', pathTemplate, sampleUrls);
      assert.equal(repoSchema.type, 'integer');
    });
  });

  describe('3. Schema & Component Correctness', () => {
    test('handles recursive schemas gracefully without stack overflow', () => {
      const commentSchema: any = {
        type: 'object',
        fields: {
          id: { name: 'id', schema: { type: 'string' }, isOptional: false, isNullable: false, occurrences: 1, totalParentObservations: 1, sampleValues: [] },
        },
      };
      // Create cycle
      commentSchema.fields.replies = {
        name: 'replies',
        schema: {
          type: 'array',
          itemSchema: commentSchema,
        },
        isOptional: true,
        isNullable: false,
        occurrences: 1,
        totalParentObservations: 1,
        sampleValues: [],
      };

      const sig = computeSchemaFingerprint(commentSchema);
      assert.ok(sig.includes('[circular]'));

      const registry = new ComponentRegistry();
      const name = registry.registerComponent('Comment', commentSchema);
      assert.equal(name, 'Comment');
    });

    test('preserves semantic distinction of different entities with identical structure', () => {
      const sharedShape: InferredObjectSchema = {
        type: 'object',
        fields: {
          id: { name: 'id', schema: { type: 'string' }, isOptional: false, isNullable: false, occurrences: 1, totalParentObservations: 1, sampleValues: [] },
          name: { name: 'name', schema: { type: 'string' }, isOptional: false, isNullable: false, occurrences: 1, totalParentObservations: 1, sampleValues: [] },
        },
      };

      const registry = new ComponentRegistry();
      const userName = registry.registerComponent('User', sharedShape);
      const roleName = registry.registerComponent('Role', sharedShape);

      // They MUST NOT be collapsed together
      assert.equal(userName, 'User');
      assert.equal(roleName, 'Role');
      assert.equal(registry.count, 2);

      const comp = registry.toComponentsObject();
      assert.ok(comp?.schemas?.User);
      assert.ok(comp?.schemas?.Role);
    });

    test('strictly filters out sensitive sample values and redacted tokens from examples', () => {
      assert.equal(isSafeExampleValue('[REDACTED]'), false);
      assert.equal(isSafeExampleValue('***'), false);
      assert.equal(isSafeExampleValue('Bearer secret_token_value'), false);
      assert.equal(isSafeExampleValue('sk_live_1234567890abcdef'), false);
      assert.equal(isSafeExampleValue('normal_string_value'), true);
      assert.equal(isSafeExampleValue(42), true);
      assert.equal(isSafeExampleValue(true), true);

      const sensitiveSchema = {
        type: 'string' as const,
        sampleValues: ['[REDACTED]', '***'],
      };
      const converted = convertSchema(sensitiveSchema) as any;
      assert.equal(converted.example, undefined);
    });

    test('converts OpenAPI 3.0.3 union nullability without invalid type: null', () => {
      const unionSchema = {
        type: 'union' as const,
        variants: [
          { type: 'string' as const },
          { type: 'null' as const },
        ],
      };

      const oas30 = convertSchema(unionSchema, { openApiVersion: '3.0.3' }) as any;
      assert.equal(oas30.nullable, true);
      assert.ok(oas30.anyOf);
      assert.equal(oas30.anyOf.length, 1);
      assert.deepEqual(oas30.anyOf[0], { type: 'string' });

      // No variant should have type: 'null' in OAS 3.0
      assert.ok(!oas30.anyOf.some((v: any) => v.type === 'null'));
    });
  });

  describe('4. YAML Serialization Integrity', () => {
    test('serializes and parses back multiline, special characters, and nested structures', () => {
      const doc: any = {
        openapi: '3.1.0',
        info: {
          title: 'Special Char API',
          version: '1.0.0',
          description: 'Line 1\nLine 2 with special # and : characters',
        },
        paths: {
          '/api/v1/resource/{id}': {
            get: {
              summary: 'Special chars: [tag] {param}',
              responses: {
                '200': {
                  description: 'OK',
                  content: {
                    'application/json': {
                      schema: {
                        type: 'object',
                        properties: {
                          emptyObj: {},
                          emptyArr: [],
                          isNull: null,
                          isBool: true,
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      };

      const yamlString = serializeToYaml(doc);
      const parsed = YAML.parse(yamlString);

      assert.equal(parsed.openapi, '3.1.0');
      assert.equal(parsed.info.description, 'Line 1\nLine 2 with special # and : characters');
      assert.ok(parsed.paths['/api/v1/resource/{id}']);
      assert.deepEqual(
        parsed.paths['/api/v1/resource/{id}'].get.responses['200'].content['application/json'].schema.properties.emptyObj,
        {},
      );
      assert.deepEqual(
        parsed.paths['/api/v1/resource/{id}'].get.responses['200'].content['application/json'].schema.properties.emptyArr,
        [],
      );
      assert.equal(
        parsed.paths['/api/v1/resource/{id}'].get.responses['200'].content['application/json'].schema.properties.isNull,
        null,
      );
    });
  });
});
