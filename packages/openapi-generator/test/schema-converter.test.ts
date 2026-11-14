import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import type {
  InferredArraySchema,
  InferredObjectSchema,
  InferredPrimitiveSchema,
  InferredUnionSchema,
} from '@luxray/shared';
import { convertSchema, inferStringFormat } from '../dist/converters/schema-converter.js';

describe('Schema Converter', () => {
  describe('inferStringFormat', () => {
    test('detects uuid format', () => {
      assert.equal(
        inferStringFormat(['123e4567-e89b-12d3-a456-426614174000']),
        'uuid',
      );
    });

    test('detects date-time format', () => {
      assert.equal(inferStringFormat(['2026-03-30T10:15:30Z']), 'date-time');
    });

    test('detects email format', () => {
      assert.equal(inferStringFormat(['user@example.com']), 'email');
    });

    test('detects uri format', () => {
      assert.equal(inferStringFormat(['https://example.com/assets/logo.png']), 'uri');
    });

    test('returns undefined for regular text', () => {
      assert.equal(inferStringFormat(['John Doe', 'Alice']), undefined);
    });
  });

  describe('convertSchema - Primitives & Nullability', () => {
    test('converts OpenAPI 3.1 primitive and nullable types', () => {
      const stringSchema: InferredPrimitiveSchema = {
        type: 'string',
        sampleValues: ['hello'],
      };
      assert.deepEqual(convertSchema(stringSchema, { openApiVersion: '3.1.0' }), {
        type: 'string',
        example: 'hello',
      });

      const nullableString: InferredPrimitiveSchema = {
        type: 'string',
        isNullable: true,
      };
      assert.deepEqual(convertSchema(nullableString, { openApiVersion: '3.1.0' }), {
        type: ['string', 'null'],
      });

      const nullOnly: InferredPrimitiveSchema = {
        type: 'null',
      };
      assert.deepEqual(convertSchema(nullOnly, { openApiVersion: '3.1.0' }), {
        type: 'null',
      });
    });

    test('converts OpenAPI 3.0 primitive and nullable types', () => {
      const nullableString: InferredPrimitiveSchema = {
        type: 'string',
        isNullable: true,
      };
      assert.deepEqual(convertSchema(nullableString, { openApiVersion: '3.0.3' }), {
        type: 'string',
        nullable: true,
      });

      const nullOnly: InferredPrimitiveSchema = {
        type: 'null',
      };
      assert.deepEqual(convertSchema(nullOnly, { openApiVersion: '3.0.3' }), {
        nullable: true,
      });
    });

    test('converts integer with int32 or int64 format', () => {
      const int32Schema: InferredPrimitiveSchema = {
        type: 'integer',
        sampleValues: [42, 100],
      };
      assert.deepEqual(convertSchema(int32Schema), {
        type: 'integer',
        format: 'int32',
        example: 42,
      });

      const int64Schema: InferredPrimitiveSchema = {
        type: 'integer',
        sampleValues: [9007199254740991],
      };
      assert.deepEqual(convertSchema(int64Schema), {
        type: 'integer',
        format: 'int64',
        example: 9007199254740991,
      });
    });
  });

  describe('convertSchema - Objects & Arrays', () => {
    test('converts object schema with required and optional properties', () => {
      const objSchema: InferredObjectSchema = {
        type: 'object',
        fields: {
          id: {
            name: 'id',
            schema: { type: 'string', sampleValues: ['123e4567-e89b-12d3-a456-426614174000'] },
            isOptional: false,
            isNullable: false,
            occurrences: 10,
            totalParentObservations: 10,
            sampleValues: [],
          },
          name: {
            name: 'name',
            schema: { type: 'string', sampleValues: ['Alice'] },
            isOptional: false,
            isNullable: false,
            occurrences: 10,
            totalParentObservations: 10,
            sampleValues: [],
          },
          bio: {
            name: 'bio',
            schema: { type: 'string' },
            isOptional: true,
            isNullable: true,
            occurrences: 3,
            totalParentObservations: 10,
            sampleValues: [],
          },
        },
      };

      const result = convertSchema(objSchema, { openApiVersion: '3.1.0' }) as Record<string, unknown>;
      assert.equal(result.type, 'object');
      assert.deepEqual(result.required, ['id', 'name']);
      assert.ok(result.properties);

      const props = result.properties as Record<string, any>;
      assert.equal(props.id.type, 'string');
      assert.equal(props.id.format, 'uuid');
      assert.equal(props.name.type, 'string');
    });

    test('converts array schema with item schema', () => {
      const arrSchema: InferredArraySchema = {
        type: 'array',
        itemSchema: {
          type: 'string',
        },
      };

      assert.deepEqual(convertSchema(arrSchema), {
        type: 'array',
        items: {
          type: 'string',
        },
      });
    });
  });

  describe('convertSchema - Unions & References', () => {
    test('converts union schema to anyOf', () => {
      const unionSchema: InferredUnionSchema = {
        type: 'union',
        variants: [{ type: 'string' }, { type: 'number' }],
      };

      assert.deepEqual(convertSchema(unionSchema), {
        anyOf: [{ type: 'string' }, { type: 'number' }],
      });
    });

    test('resolves registered component refs via refResolver', () => {
      const objSchema: InferredObjectSchema = {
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
        },
      };

      const mockResolver = {
        getRefForSchema: (s: any) => (s === objSchema ? '#/components/schemas/User' : undefined),
      };

      assert.deepEqual(convertSchema(objSchema, { refResolver: mockResolver }), {
        $ref: '#/components/schemas/User',
      });
    });
  });
});
