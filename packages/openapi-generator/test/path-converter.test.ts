import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveEndpointTag,
  deriveOperationSummary,
  extractPathParameterNames,
  generateOperationId,
  toOpenApiPath,
} from '../dist/converters/path-converter.js';

describe('Path Converter', () => {
  describe('toOpenApiPath', () => {
    test('converts express colon parameters to openapi curly braces', () => {
      assert.equal(toOpenApiPath('/api/v1/users/:userId'), '/api/v1/users/{userId}');
      assert.equal(
        toOpenApiPath('/organizations/:orgId/projects/:projectId/items'),
        '/organizations/{orgId}/projects/{projectId}/items',
      );
    });

    test('leaves paths without colon parameters intact', () => {
      assert.equal(toOpenApiPath('/health'), '/health');
      assert.equal(toOpenApiPath('/users/{id}'), '/users/{id}');
    });
  });

  describe('extractPathParameterNames', () => {
    test('extracts single and multiple colon parameter names', () => {
      assert.deepEqual(extractPathParameterNames('/users/:id'), ['id']);
      assert.deepEqual(
        extractPathParameterNames('/orgs/:orgId/repos/:repoName'),
        ['orgId', 'repoName'],
      );
    });

    test('extracts curly brace parameter names', () => {
      assert.deepEqual(extractPathParameterNames('/users/{userId}'), ['userId']);
    });

    test('returns empty array when no parameters present', () => {
      assert.deepEqual(extractPathParameterNames('/api/v1/status'), []);
    });
  });

  describe('generateOperationId', () => {
    test('generates collection read operationId', () => {
      assert.equal(generateOperationId('GET', '/users'), 'listUsers');
    });

    test('generates single resource read operationId', () => {
      assert.equal(generateOperationId('GET', '/users/:userId'), 'getUserById');
      assert.equal(generateOperationId('GET', '/users/{id}'), 'getUserById');
    });

    test('generates resource create operationId', () => {
      assert.equal(generateOperationId('POST', '/users'), 'createUser');
    });

    test('generates resource update operationId', () => {
      assert.equal(generateOperationId('PUT', '/users/:id'), 'updateUserById');
      assert.equal(generateOperationId('PATCH', '/users/:id'), 'patchUserById');
    });

    test('generates resource delete operationId', () => {
      assert.equal(generateOperationId('DELETE', '/users/:id'), 'deleteUserById');
    });

    test('generates nested resource collection and instance operationIds', () => {
      assert.equal(generateOperationId('GET', '/users/:id/orders'), 'listUserOrders');
      assert.equal(generateOperationId('POST', '/users/:id/orders'), 'createUserOrder');
      assert.equal(generateOperationId('GET', '/users/:id/orders/:orderId'), 'getUserOrderById');
    });

    test('generates action operationId', () => {
      assert.equal(generateOperationId('POST', '/users/:id/activate'), 'activateUser');
      assert.equal(generateOperationId('POST', '/auth/login'), 'loginAuth');
    });
  });

  describe('deriveEndpointTag & deriveOperationSummary', () => {
    test('derives clean tags based on primary resource', () => {
      assert.equal(deriveEndpointTag('/api/users'), 'Users');
      assert.equal(deriveEndpointTag('/api/v1/organizations/:id/projects'), 'Organizations');
    });

    test('derives operation summary', () => {
      assert.equal(deriveOperationSummary('GET', '/users'), 'List all users');
      assert.equal(deriveOperationSummary('GET', '/users/:id'), 'Retrieve a user by ID');
      assert.equal(deriveOperationSummary('POST', '/users'), 'Create a new user');
      assert.equal(deriveOperationSummary('DELETE', '/users/:id'), 'Delete a user');
      assert.equal(
        deriveOperationSummary('GET', '/users/:id/orders'),
        'List orders for a user',
      );
    });
  });
});
