import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type {
  ApiRelationship,
  EndpointAggregate,
  EndpointSchemaAggregate,
} from '@luxray/shared';
import { OpenApiGenerator } from '../dist/index.js';

describe('OpenAPI Generator - Comprehensive Integration', () => {
  it('generates multi-status, multi-content-type API documentation with links and components', () => {
    const endpoints: EndpointAggregate[] = [
      {
        identity: {
          id: 'GET https://api.luxray.dev/v1/projects/:projectId',
          method: 'GET',
          origin: 'https://api.luxray.dev',
          pathname: '/v1/projects/:projectId',
        },
        observationCount: 30,
        firstObservedAt: 1000,
        lastObservedAt: 5000,
        statusCodes: { 200: 28, 404: 2 },
        successCount: 28,
        failureCount: 2,
        latency: { minMs: 12, maxMs: 120, avgMs: 24.5 },
        queryParams: {
          includeDetails: {
            name: 'includeDetails',
            types: ['boolean'],
            isArray: false,
            required: false,
            occurrences: 15,
            sampleValues: ['true'],
          },
        },
        sampleUrls: [
          'https://api.luxray.dev/v1/projects/proj_999?includeDetails=true',
        ],
        transactionIds: ['tx_1', 'tx_2'],
      },
      {
        identity: {
          id: 'DELETE https://api.luxray.dev/v1/projects/:projectId',
          method: 'DELETE',
          origin: 'https://api.luxray.dev',
          pathname: '/v1/projects/:projectId',
        },
        observationCount: 3,
        firstObservedAt: 2000,
        lastObservedAt: 3000,
        statusCodes: { 204: 3 },
        successCount: 3,
        failureCount: 0,
        queryParams: {},
        sampleUrls: ['https://api.luxray.dev/v1/projects/proj_999'],
        transactionIds: ['tx_3'],
      },
    ];

    const schemas: EndpointSchemaAggregate[] = [
      {
        endpointId: 'GET https://api.luxray.dev/v1/projects/:projectId',
        responses: {
          200: {
            'application/json': {
              statusCode: 200,
              contentType: 'application/json',
              mediaType: 'application/json',
              schema: {
                type: 'object',
                fields: {
                  id: {
                    name: 'id',
                    schema: { type: 'string', sampleValues: ['proj_999'] },
                    isOptional: false,
                    isNullable: false,
                    occurrences: 28,
                    totalParentObservations: 28,
                    sampleValues: ['proj_999'],
                  },
                  name: {
                    name: 'name',
                    schema: { type: 'string', sampleValues: ['Project Apollo'] },
                    isOptional: false,
                    isNullable: false,
                    occurrences: 28,
                    totalParentObservations: 28,
                    sampleValues: ['Project Apollo'],
                  },
                },
              },
              provenance: {
                totalObservations: 28,
                validJsonObservations: 28,
                emptyBodyObservations: 0,
                nonJsonObservations: 0,
                firstObservedAt: 1000,
                lastObservedAt: 5000,
                transactionIds: ['tx_1'],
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
          404: {
            'application/json': {
              statusCode: 404,
              contentType: 'application/json',
              mediaType: 'application/json',
              schema: {
                type: 'object',
                fields: {
                  error: {
                    name: 'error',
                    schema: { type: 'string', sampleValues: ['Not Found'] },
                    isOptional: false,
                    isNullable: false,
                    occurrences: 2,
                    totalParentObservations: 2,
                    sampleValues: ['Not Found'],
                  },
                },
              },
              provenance: {
                totalObservations: 2,
                validJsonObservations: 2,
                emptyBodyObservations: 0,
                nonJsonObservations: 0,
                firstObservedAt: 1500,
                lastObservedAt: 4000,
                transactionIds: ['tx_2'],
                samplePayloads: [],
                confidence: {
                  score: 0.85,
                  level: 'high',
                  volumeFactor: 0.6,
                  parsingValidityRatio: 1.0,
                  structuralStabilityRatio: 1.0,
                  rationale: [],
                },
              },
            },
          },
        },
        lastUpdatedAt: 5000,
      },
    ];

    const relationships: ApiRelationship[] = [
      {
        id: 'rel_proj_delete',
        sourceEndpointId: 'GET https://api.luxray.dev/v1/projects/:projectId',
        targetEndpointId: 'DELETE https://api.luxray.dev/v1/projects/:projectId',
        type: 'COLLECTION_INSTANCE',
        topology: 'COLLECTION_TO_INSTANCE',
        status: 'CONFIRMED',
        sourceProperty: 'id',
        targetProperty: 'projectId',
        confidence: {
          score: 0.95,
          tier: 'HIGH',
          reasons: ['Same resource path hierarchy'],
          penalties: [],
        },
        evidence: [],
        discoveredAt: 1000,
        updatedAt: 1000,
      },
    ];

    const generator = new OpenApiGenerator({
      openApiVersion: '3.1.0',
      info: { title: 'Luxray Projects API', version: '1.0.0' },
      servers: [{ url: 'https://api.luxray.dev/v1', description: 'Production API' }],
    });

    const doc = generator.generate({ endpoints, schemas, relationships });

    assert.equal(doc.openapi, '3.1.0');
    assert.equal(doc.info.title, 'Luxray Projects API');
    assert.equal(doc.servers?.[0]?.url, 'https://api.luxray.dev/v1');

    const pathItem = doc.paths['/v1/projects/{projectId}'];
    assert.ok(pathItem);
    assert.ok(pathItem.get);
    assert.ok(pathItem.delete);

    // GET operation has 2 parameters: path (projectId) and query (includeDetails)
    assert.equal(pathItem.get.parameters?.length, 2);
    assert.equal(pathItem.get.operationId, 'getProjectById');

    // 200 response has schema ref to Project
    const getRes200 = pathItem.get.responses['200'];
    assert.ok(getRes200 && !('$ref' in getRes200));
    assert.deepEqual(getRes200.content?.['application/json']?.schema, {
      $ref: '#/components/schemas/Project',
    });

    // 200 response has link to deleteProjectById
    assert.ok(getRes200.links);
    const deleteLink = getRes200.links['DeleteProjectByIdById'];
    assert.ok(deleteLink && !('$ref' in deleteLink));
    assert.equal(deleteLink.operationId, 'deleteProjectById');
    assert.deepEqual(deleteLink.parameters, { projectId: '$response.body#/id' });

    // 404 response
    assert.ok(pathItem.get.responses['404']);

    // DELETE operation has 204 No Content without body
    const delRes204 = pathItem.delete.responses['204'];
    assert.ok(delRes204 && !('$ref' in delRes204));
    assert.equal(delRes204.content, undefined);
    assert.ok(delRes204.description.includes('No Content'));

    // Check YAML generation
    const yaml = generator.generateYaml({ endpoints, schemas, relationships });
    assert.ok(yaml.includes('DeleteProjectByIdById:'));
    assert.ok(yaml.includes('"/v1/projects/{projectId}":'));
  });
});
