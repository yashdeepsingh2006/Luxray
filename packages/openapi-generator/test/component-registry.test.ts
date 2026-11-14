import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import type { InferredObjectSchema } from '@luxray/shared';
import {
  ComponentRegistry,
  computeSchemaFingerprint,
} from '../dist/components/component-registry.js';

describe('Component Registry', () => {
  const userSchema: InferredObjectSchema = {
    type: 'object',
    fields: {
      id: {
        name: 'id',
        schema: { type: 'string' },
        isOptional: false,
        isNullable: false,
        occurrences: 5,
        totalParentObservations: 5,
        sampleValues: [],
      },
      name: {
        name: 'name',
        schema: { type: 'string' },
        isOptional: false,
        isNullable: false,
        occurrences: 5,
        totalParentObservations: 5,
        sampleValues: [],
      },
    },
  };

  const productSchema: InferredObjectSchema = {
    type: 'object',
    fields: {
      sku: {
        name: 'sku',
        schema: { type: 'string' },
        isOptional: false,
        isNullable: false,
        occurrences: 2,
        totalParentObservations: 2,
        sampleValues: [],
      },
      price: {
        name: 'price',
        schema: { type: 'number' },
        isOptional: false,
        isNullable: false,
        occurrences: 2,
        totalParentObservations: 2,
        sampleValues: [],
      },
    },
  };

  describe('computeSchemaFingerprint', () => {
    test('produces identical fingerprints for identical structural schemas', () => {
      const copy: InferredObjectSchema = {
        type: 'object',
        fields: {
          name: {
            name: 'name',
            schema: { type: 'string' },
            isOptional: false,
            isNullable: false,
            occurrences: 10,
            totalParentObservations: 10,
            sampleValues: [],
          },
          id: {
            name: 'id',
            schema: { type: 'string' },
            isOptional: false,
            isNullable: false,
            occurrences: 10,
            totalParentObservations: 10,
            sampleValues: [],
          },
        },
      };

      assert.equal(computeSchemaFingerprint(userSchema), computeSchemaFingerprint(copy));
      assert.notEqual(
        computeSchemaFingerprint(userSchema),
        computeSchemaFingerprint(productSchema),
      );
    });
  });

  describe('registerComponent & deduplication', () => {
    test('deduplicates identical entity schemas to the same component name', () => {
      const registry = new ComponentRegistry();
      const name1 = registry.registerComponent('User', userSchema);
      const name2 = registry.registerComponent('User', userSchema);

      assert.equal(name1, 'User');
      assert.equal(name2, 'User');
      assert.equal(registry.count, 1);

      assert.equal(registry.getRefForSchema(userSchema), '#/components/schemas/User');
    });

    test('preserves semantic distinction between different entities with identical shape', () => {
      const registry = new ComponentRegistry();
      const nameUser = registry.registerComponent('User', userSchema);
      const nameRole = registry.registerComponent('Role', userSchema);

      assert.equal(nameUser, 'User');
      assert.equal(nameRole, 'Role');
      assert.equal(registry.count, 2);

      const compObj = registry.toComponentsObject();
      assert.ok(compObj?.schemas?.User);
      assert.ok(compObj?.schemas?.Role);
    });

    test('disambiguates conflicting component names with incrementing suffix', () => {
      const registry = new ComponentRegistry();
      const name1 = registry.registerComponent('Item', userSchema);
      const name2 = registry.registerComponent('Item', productSchema);

      assert.equal(name1, 'Item');
      assert.equal(name2, 'Item_2');
      assert.equal(registry.count, 2);

      const compObj = registry.toComponentsObject();
      assert.ok(compObj?.schemas?.Item);
      assert.ok(compObj?.schemas?.Item_2);
    });
  });
});
