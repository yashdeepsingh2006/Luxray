import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import type { OpenApiDocument } from '../src/domain/openapi-types.js';
import { serializeToJson, serializeToYaml } from '../dist/serializers/serializer.js';

describe('Serializer', () => {
  const sampleDoc: OpenApiDocument = {
    openapi: '3.1.0',
    info: {
      title: 'Sample API',
      version: '1.0.0',
      description: 'A test API specification',
    },
    servers: [{ url: 'https://api.example.com', description: 'Production' }],
    paths: {
      '/users': {
        get: {
          summary: 'List users',
          operationId: 'listUsers',
          responses: {
            '200': {
              description: 'Successful response',
              content: {
                'application/json': {
                  schema: {
                    type: 'array',
                    items: {
                      type: 'string',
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

  test('serializes to valid, formatted JSON string', () => {
    const jsonStr = serializeToJson(sampleDoc, 2);
    const parsed = JSON.parse(jsonStr);
    assert.equal(parsed.openapi, '3.1.0');
    assert.equal(parsed.info.title, 'Sample API');
    assert.ok(jsonStr.includes('  "openapi": "3.1.0"'));
  });

  test('serializes to clean YAML string', () => {
    const yamlStr = serializeToYaml(sampleDoc, 2);
    assert.ok(yamlStr.startsWith('openapi: 3.1.0\n'));
    assert.ok(yamlStr.includes('info:\n  title: Sample API\n'));
    assert.ok(yamlStr.includes('paths:\n  /users:\n    get:\n'));
    assert.ok(yamlStr.includes('url: https://api.example.com'));
  });
});
