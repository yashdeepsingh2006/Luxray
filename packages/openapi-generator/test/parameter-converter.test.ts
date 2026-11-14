import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import type { EndpointAggregate } from '@luxray/shared';
import {
  convertEndpointParameters,
  convertPathParameters,
  convertQueryParameters,
} from '../dist/converters/parameter-converter.js';

describe('Parameter Converter', () => {
  const createMockEndpoint = (overrides: Partial<EndpointAggregate> = {}): EndpointAggregate => ({
    identity: {
      id: 'GET https://api.example.com/users/:userId',
      method: 'GET',
      origin: 'https://api.example.com',
      pathname: '/users/:userId',
    },
    observationCount: 10,
    firstObservedAt: 1000,
    lastObservedAt: 2000,
    statusCodes: { 200: 10 },
    successCount: 10,
    failureCount: 0,
    queryParams: {},
    sampleUrls: ['https://api.example.com/users/12345'],
    transactionIds: ['tx_1'],
    ...overrides,
  });

  describe('convertPathParameters', () => {
    test('extracts integer path parameter schema from integer samples', () => {
      const ep = createMockEndpoint({
        identity: {
          id: 'GET https://api.example.com/users/:id',
          method: 'GET',
          origin: 'https://api.example.com',
          pathname: '/users/:id',
        },
        sampleUrls: ['https://api.example.com/users/42', 'https://api.example.com/users/100'],
      });

      const params = convertPathParameters(ep);
      assert.equal(params.length, 1);
      assert.equal(params[0]!.name, 'id');
      assert.equal(params[0]!.in, 'path');
      assert.equal(params[0]!.required, true);
      assert.deepEqual(params[0]!.schema, { type: 'integer' });
    });

    test('extracts uuid path parameter schema from uuid samples', () => {
      const ep = createMockEndpoint({
        identity: {
          id: 'GET https://api.example.com/users/:userId',
          method: 'GET',
          origin: 'https://api.example.com',
          pathname: '/users/:userId',
        },
        sampleUrls: [
          'https://api.example.com/users/123e4567-e89b-12d3-a456-426614174000',
        ],
      });

      const params = convertPathParameters(ep);
      assert.equal(params.length, 1);
      assert.equal(params[0]!.name, 'userId');
      assert.deepEqual(params[0]!.schema, { type: 'string', format: 'uuid' });
    });
  });

  describe('convertQueryParameters', () => {
    test('converts required and optional query parameters with accurate types and examples', () => {
      const ep = createMockEndpoint({
        observationCount: 10,
        queryParams: {
          page: {
            name: 'page',
            types: ['number'],
            isArray: false,
            required: true,
            occurrences: 10,
            sampleValues: ['1', '2'],
          },
          active: {
            name: 'active',
            types: ['boolean'],
            isArray: false,
            required: false,
            occurrences: 4,
            sampleValues: ['true'],
          },
          tags: {
            name: 'tags',
            types: ['string'],
            isArray: true,
            required: false,
            occurrences: 3,
            sampleValues: ['backend,frontend'],
          },
        },
      });

      const queryParams = convertQueryParameters(ep);
      assert.equal(queryParams.length, 3);

      const activeParam = queryParams.find((p) => p.name === 'active')!;
      assert.equal(activeParam.in, 'query');
      assert.equal(activeParam.required, false);
      assert.deepEqual(activeParam.schema, { type: 'boolean' });

      const pageParam = queryParams.find((p) => p.name === 'page')!;
      assert.equal(pageParam.required, false);
      const pageExt = pageParam as unknown as Record<string, unknown>;
      assert.equal(pageExt['x-luxray-observed-presence'], 'always');
      assert.deepEqual(pageParam.schema, { type: 'number' });
      assert.equal(pageParam.example, '1');

      const tagsParam = queryParams.find((p) => p.name === 'tags')!;
      assert.deepEqual(tagsParam.schema, { type: 'array', items: { type: 'string' } });
    });
  });

  describe('convertEndpointParameters', () => {
    test('combines path and query parameters', () => {
      const ep = createMockEndpoint({
        queryParams: {
          sort: {
            name: 'sort',
            types: ['string'],
            isArray: false,
            required: false,
            occurrences: 2,
            sampleValues: ['asc'],
          },
        },
      });

      const all = convertEndpointParameters(ep);
      assert.equal(all.length, 2);
      assert.equal(all[0]!.in, 'path');
      assert.equal(all[1]!.in, 'query');
    });
  });
});
