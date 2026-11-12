import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { singularize, ParameterNamer, type DynamicSegmentKind } from '../dist/index.js';

describe('ParameterNamer & Singularize — Unit Tests', () => {
  it('correctly singularizes English plural nouns', () => {
    assert.equal(singularize('users'), 'user');
    assert.equal(singularize('products'), 'product');
    assert.equal(singularize('orders'), 'order');
    assert.equal(singularize('reviews'), 'review');
    assert.equal(singularize('categories'), 'category');
    assert.equal(singularize('companies'), 'company');
    assert.equal(singularize('boxes'), 'box');
    assert.equal(singularize('statuses'), 'status');
    assert.equal(singularize('people'), 'person');
    assert.equal(singularize('status'), 'status'); // already singular
    assert.equal(singularize('address'), 'address'); // already singular
  });

  it('names single dynamic parameter as :id by default', () => {
    const segments = ['api', 'users', '123'];
    const dynamicMap = new Map<number, DynamicSegmentKind>([[2, 'numeric']]);
    const names = ParameterNamer.nameParameters(segments, dynamicMap);

    assert.equal(names.get(2), ':id');
  });

  it('contextually names nested dynamic parameters to avoid collisions', () => {
    // /products/123/reviews/45
    const segments = ['products', '123', 'reviews', '45'];
    const dynamicMap = new Map<number, DynamicSegmentKind>([
      [1, 'numeric'],
      [3, 'numeric'],
    ]);
    const names = ParameterNamer.nameParameters(segments, dynamicMap);

    assert.equal(names.get(1), ':productId');
    assert.equal(names.get(3), ':reviewId');
  });

  it('disambiguates identical parameter names when parents are the same', () => {
    const segments = ['items', '123', 'sub', '456'];
    const dynamicMap = new Map<number, DynamicSegmentKind>([
      [1, 'numeric'],
      [3, 'numeric'],
    ]);
    const names = ParameterNamer.nameParameters(segments, dynamicMap);

    assert.equal(names.get(1), ':itemId');
    assert.equal(names.get(3), ':subId');
  });

  it('names slug parameters as :slug', () => {
    const segments = ['posts', 'my-first-post-2026'];
    const dynamicMap = new Map<number, DynamicSegmentKind>([[1, 'slug']]);
    const names = ParameterNamer.nameParameters(segments, dynamicMap);

    assert.equal(names.get(1), ':slug');
  });
});
