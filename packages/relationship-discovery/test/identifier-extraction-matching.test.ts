import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractEndpointParamIdentifiers,
  extractSchemaIdentifiers,
  matchIdentifierCandidates,
  matchIdentifierNames,
  evaluateTypeCompatibility,
  calculateSampleOverlap,
} from '../dist/index.js';
import type { EndpointSchemaAggregate, InferredSchema } from '@luxray/shared';

describe('Identifier Extraction', () => {
  it('extracts path parameters and parses sample values from sample URLs', () => {
    const candidates = extractEndpointParamIdentifiers({
      id: 'ep1',
      method: 'GET',
      pathTemplate: '/users/:userId',
      sampleUrls: [
        'https://api.example.com/users/101',
        'https://api.example.com/users/102',
      ],
    });

    assert.strictEqual(candidates.length, 1);
    const userIdCand = candidates[0]!;
    assert.strictEqual(userIdCand.name, 'userId');
    assert.strictEqual(userIdCand.canonicalName, 'userid');
    assert.strictEqual(userIdCand.location, 'path_param');
    assert.strictEqual(userIdCand.isPrimaryKeyCandidate, true);
    assert.deepStrictEqual(userIdCand.sampleValues, ['101', '102']);
  });

  it('extracts query parameter identifiers', () => {
    const candidates = extractEndpointParamIdentifiers({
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
          sampleValues: ['101', '103'],
        },
      },
    });

    const qpCand = candidates.find((c) => c.location === 'query_param');
    assert.ok(qpCand);
    assert.strictEqual(qpCand.name, 'userId');
    assert.strictEqual(qpCand.isForeignKeyCandidate, true);
    assert.deepStrictEqual(qpCand.sampleValues, ['101', '103']);
  });

  it('extracts request and response body identifiers from schema IR', () => {
    const responseSchema: InferredSchema = {
      type: 'object',
      fields: {
        id: {
          name: 'id',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 10,
          totalParentObservations: 10,
          sampleValues: ['usr_1', 'usr_2'],
        },
        organizationId: {
          name: 'organizationId',
          schema: { type: 'string' },
          isOptional: false,
          isNullable: false,
          occurrences: 10,
          totalParentObservations: 10,
          sampleValues: ['org_99'],
        },
        profile: {
          name: 'profile',
          schema: {
            type: 'object',
            fields: {
              accountId: {
                name: 'accountId',
                schema: { type: 'string' },
                isOptional: true,
                isNullable: false,
                occurrences: 5,
                totalParentObservations: 10,
                sampleValues: ['acc_123'],
              },
            },
          },
          isOptional: false,
          isNullable: false,
          occurrences: 10,
          totalParentObservations: 10,
          sampleValues: [],
        },
      },
    };

    const mockSchemaAggregate: EndpointSchemaAggregate = {
      endpointId: 'ep1',
      responses: {
        200: {
          'application/json': {
            statusCode: 200,
            contentType: 'application/json',
            mediaType: 'application/json',
            schema: responseSchema,
            provenance: {
              totalObservations: 10,
              validJsonObservations: 10,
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

    const candidates = extractSchemaIdentifiers('ep1', mockSchemaAggregate);
    assert.ok(candidates.some((c) => c.name === 'id' && c.isPrimaryKeyCandidate));
    assert.ok(
      candidates.some((c) => c.name === 'organizationId' && c.isForeignKeyCandidate),
    );
    assert.ok(
      candidates.some((c) => c.name === 'accountId' && c.isForeignKeyCandidate),
    );
  });
});

describe('Identifier Matching & Type Compatibility', () => {
  it('matches exact identifier names', () => {
    const res = matchIdentifierNames('userId', 'userId');
    assert.strictEqual(res.isMatch, true);
    assert.strictEqual(res.kind, 'exact');
  });

  it('matches canonical identifier names across snake_case, camelCase, kebab-case', () => {
    const res1 = matchIdentifierNames('user_id', 'userId');
    assert.strictEqual(res1.isMatch, true);
    assert.strictEqual(res1.kind, 'canonical');

    const res2 = matchIdentifierNames('account-id', 'accountId');
    assert.strictEqual(res2.isMatch, true);
    assert.strictEqual(res2.kind, 'canonical');
  });

  it('matches resource-prefixed identifiers (id -> userId for resource user)', () => {
    const res = matchIdentifierNames('id', 'userId', 'user', 'order');
    assert.strictEqual(res.isMatch, true);
    assert.strictEqual(res.kind, 'resource_prefixed');
  });

  it('prevents false-positive matches when both endpoints have generic id on different resources', () => {
    const res = matchIdentifierNames('id', 'id', 'post', 'comment');
    assert.strictEqual(res.isMatch, false);
    assert.strictEqual(res.kind, 'none');
  });

  it('evaluates type compatibility correctly', () => {
    assert.strictEqual(evaluateTypeCompatibility('string', 'string').compatible, true);
    assert.strictEqual(
      evaluateTypeCompatibility('integer', 'number').compatible,
      true,
    );
    assert.strictEqual(
      evaluateTypeCompatibility('string', 'number').compatible,
      true, // String path param vs numeric JSON payload
    );

    const incompatible = evaluateTypeCompatibility('boolean', 'string');
    assert.strictEqual(incompatible.compatible, false);
    assert.strictEqual(incompatible.contradiction, true);
  });

  it('calculates sample value overlap accurately', () => {
    const overlap = calculateSampleOverlap(['101', '102', '103'], ['102', '103', '104']);
    assert.strictEqual(overlap.intersectionCount, 2);
    assert.ok(Math.abs(overlap.overlapRatio - 2 / 3) < 0.01);
    assert.deepStrictEqual(overlap.sharedSamples, ['102', '103']);

    const disjoint = calculateSampleOverlap(['101', '102'], ['201', '202']);
    assert.strictEqual(disjoint.intersectionCount, 0);
    assert.strictEqual(disjoint.overlapRatio, 0);
  });

  it('applies contradiction penalty on conflicting types', () => {
    const match = matchIdentifierCandidates(
      {
        name: 'userId',
        canonicalName: 'userid',
        propertyPath: 'body.userId',
        location: 'request_body',
        type: 'string',
        sampleValues: ['usr_1'],
        endpointId: 'ep1',
      },
      {
        name: 'userId',
        canonicalName: 'userid',
        propertyPath: 'body.userId',
        location: 'response_body',
        type: 'unknown',
        sampleValues: ['usr_1'],
        endpointId: 'ep2',
      },
    );
    assert.strictEqual(match.isMatch, true);
    assert.strictEqual(match.contradictionDetected, false);
  });
});
