import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractPathHierarchy,
  stripApiPrefixes,
  classifyEndpoint,
  singularize,
} from '../dist/index.js';

describe('Resource Identification & Path Decomposition', () => {
  it('strips configured API prefixes cleanly', () => {
    assert.strictEqual(stripApiPrefixes('/api/v1/users'), '/users');
    assert.strictEqual(stripApiPrefixes('/v2/orders/:id'), '/orders/:id');
    assert.strictEqual(stripApiPrefixes('/rest/public/items'), '/items');
    assert.strictEqual(stripApiPrefixes('/users'), '/users');
    assert.strictEqual(stripApiPrefixes('/api'), '/');
  });

  it('identifies resource candidates with singular/plural normalization', () => {
    const hierarchy = extractPathHierarchy('/api/v1/users/:userId');
    assert.strictEqual(hierarchy.normalizedPath, '/users/:userId');
    assert.ok(hierarchy.primaryResource);
    assert.strictEqual(hierarchy.primaryResource.name, 'user');
    assert.strictEqual(hierarchy.primaryResource.pluralName, 'users');
    assert.strictEqual(hierarchy.primaryResource.isNested, false);
    assert.strictEqual(hierarchy.resourceParams.get('user'), 'userId');
  });

  it('identifies nested resource hierarchies', () => {
    const hierarchy = extractPathHierarchy('/api/users/:userId/orders/:orderId');
    assert.strictEqual(hierarchy.resources.length, 2);
    assert.strictEqual(hierarchy.primaryResource?.name, 'user');
    assert.strictEqual(hierarchy.nestedResource?.name, 'order');
    assert.strictEqual(hierarchy.nestedResource?.parentResource, 'user');
    assert.strictEqual(hierarchy.nestedResource?.isNested, true);
    assert.strictEqual(hierarchy.resourceParams.get('user'), 'userId');
    assert.strictEqual(hierarchy.resourceParams.get('order'), 'orderId');
  });

  it('disambiguates actions from resources at terminal positions', () => {
    const actionHierarchy = extractPathHierarchy('/api/v1/users/:userId/activate');
    assert.strictEqual(actionHierarchy.action, 'activate');
    assert.strictEqual(actionHierarchy.resources.length, 1);
    assert.strictEqual(actionHierarchy.primaryResource?.name, 'user');

    const checkoutHierarchy = extractPathHierarchy('/api/checkout');
    assert.strictEqual(checkoutHierarchy.action, 'checkout');

    const exportHierarchy = extractPathHierarchy('/reports/:id/export');
    assert.strictEqual(exportHierarchy.action, 'export');
  });

  it('correctly handles irregular plurals', () => {
    assert.strictEqual(singularize('people'), 'person');
    assert.strictEqual(singularize('children'), 'child');
    assert.strictEqual(singularize('categories'), 'category');
  });
});

describe('Endpoint Classification', () => {
  it('classifies COLLECTION_READ for GET /users', () => {
    const classification = classifyEndpoint({
      id: 'ep1',
      method: 'GET',
      pathTemplate: '/api/v1/users',
    });
    assert.strictEqual(classification.type, 'COLLECTION_READ');
    assert.strictEqual(classification.primaryResource?.name, 'user');
    assert.ok(classification.confidence >= 0.9);
  });

  it('classifies RESOURCE_READ for GET /users/:userId', () => {
    const classification = classifyEndpoint({
      id: 'ep2',
      method: 'GET',
      pathTemplate: '/api/v1/users/:userId',
    });
    assert.strictEqual(classification.type, 'RESOURCE_READ');
    assert.strictEqual(classification.primaryResource?.name, 'user');
  });

  it('classifies RESOURCE_CREATE for POST /users', () => {
    const classification = classifyEndpoint({
      id: 'ep3',
      method: 'POST',
      pathTemplate: '/api/v1/users',
    });
    assert.strictEqual(classification.type, 'RESOURCE_CREATE');
    assert.strictEqual(classification.primaryResource?.name, 'user');
  });

  it('classifies RESOURCE_UPDATE for PUT /users/:userId and PATCH /users/:userId', () => {
    const putCls = classifyEndpoint({
      id: 'ep4',
      method: 'PUT',
      pathTemplate: '/api/v1/users/:userId',
    });
    assert.strictEqual(putCls.type, 'RESOURCE_UPDATE');

    const patchCls = classifyEndpoint({
      id: 'ep5',
      method: 'PATCH',
      pathTemplate: '/api/v1/users/:userId',
    });
    assert.strictEqual(patchCls.type, 'RESOURCE_UPDATE');
  });

  it('classifies RESOURCE_DELETE for DELETE /users/:userId', () => {
    const classification = classifyEndpoint({
      id: 'ep6',
      method: 'DELETE',
      pathTemplate: '/api/v1/users/:userId',
    });
    assert.strictEqual(classification.type, 'RESOURCE_DELETE');
  });

  it('classifies NESTED_COLLECTION_READ for GET /users/:userId/orders', () => {
    const classification = classifyEndpoint({
      id: 'ep7',
      method: 'GET',
      pathTemplate: '/api/v1/users/:userId/orders',
    });
    assert.strictEqual(classification.type, 'NESTED_COLLECTION_READ');
    assert.strictEqual(classification.primaryResource?.name, 'user');
    assert.strictEqual(classification.nestedResource?.name, 'order');
  });

  it('classifies NESTED_RESOURCE_READ for GET /users/:userId/orders/:orderId', () => {
    const classification = classifyEndpoint({
      id: 'ep8',
      method: 'GET',
      pathTemplate: '/api/v1/users/:userId/orders/:orderId',
    });
    assert.strictEqual(classification.type, 'NESTED_RESOURCE_READ');
    assert.strictEqual(classification.primaryResource?.name, 'user');
    assert.strictEqual(classification.nestedResource?.name, 'order');
  });

  it('classifies ACTION for POST /users/:userId/activate', () => {
    const classification = classifyEndpoint({
      id: 'ep9',
      method: 'POST',
      pathTemplate: '/api/v1/users/:userId/activate',
    });
    assert.strictEqual(classification.type, 'ACTION');
    assert.strictEqual(classification.actionName, 'activate');
  });
});

