import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import type { ApiRelationship } from '@luxray/shared';
import {
  convertRelationshipToLink,
  generateLinkName,
  groupRelationshipsBySource,
} from '../dist/converters/link-converter.js';

describe('Link Converter', () => {
  const mockRelationship: ApiRelationship = {
    id: 'rel_user_orders',
    sourceEndpointId: 'ep_get_order',
    targetEndpointId: 'ep_get_user',
    type: 'REFERENCES',
    topology: 'CROSS_RESOURCE_REFERENCE',
    cardinality: 'MANY_TO_ONE',
    status: 'CONFIRMED',
    sourceProperty: 'userId',
    targetProperty: 'userId',
    confidence: {
      score: 0.88,
      tier: 'HIGH',
      reasons: ['Identifier name match', 'Path hierarchy'],
      penalties: [],
    },
    evidence: [],
    discoveredAt: 1000,
    updatedAt: 1000,
  };

  describe('generateLinkName', () => {
    test('generates clean PascalCase link name with parameter suffix', () => {
      assert.equal(generateLinkName('getUserById', 'userId'), 'GetUserByIdByUserId');
      assert.equal(generateLinkName('getUserById'), 'GetUserById');
    });
  });

  describe('convertRelationshipToLink', () => {
    test('converts high-confidence relationship to OpenAPI LinkObject', () => {
      const result = convertRelationshipToLink(
        mockRelationship,
        'getUserById',
        'userId',
        { minConfidence: 0.5 },
      );

      assert.ok(result);
      assert.equal(result.linkName, 'GetUserByIdByUserId');
      assert.equal(result.link.operationId, 'getUserById');
      assert.deepEqual(result.link.parameters, {
        userId: '$response.body#/userId',
      });

      const ext = result.link as Record<string, unknown>;
      assert.equal(ext['x-luxray-relationship-id'], 'rel_user_orders');
      assert.equal(ext['x-luxray-type'], 'REFERENCES');
      assert.equal(ext['x-luxray-confidence'], 0.88);
      assert.equal(ext['x-luxray-cardinality'], 'MANY_TO_ONE');
    });

    test('filters out relationships below confidence threshold', () => {
      const lowConfRel: ApiRelationship = {
        ...mockRelationship,
        confidence: { score: 0.3, tier: 'LOW', reasons: [], penalties: [] },
      };

      const result = convertRelationshipToLink(lowConfRel, 'getUserById', 'userId', {
        minConfidence: 0.5,
      });

      assert.equal(result, undefined);
    });
  });

  describe('groupRelationshipsBySource', () => {
    test('groups relationships by source endpoint ID', () => {
      const rels: ApiRelationship[] = [
        mockRelationship,
        {
          ...mockRelationship,
          id: 'rel_2',
          targetEndpointId: 'ep_other',
        },
      ];

      const grouped = groupRelationshipsBySource(rels);
      assert.equal(grouped.size, 1);
      assert.equal(grouped.get('ep_get_order')?.length, 2);
    });
  });
});
