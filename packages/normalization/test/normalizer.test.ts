import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EndpointNormalizer } from '../dist/index.js';

describe('EndpointNormalizer — Comprehensive 18 Edge Cases Test Suite', () => {
  const normalizer = new EndpointNormalizer();

  // 1. Numeric IDs
  it('Case 1: Correctly normalizes numeric IDs to :id', () => {
    const res = normalizer.normalize('https://api.luxray.dev/api/users/123');
    assert.equal(res.normalizedPath, '/api/users/:id');
    assert.equal(res.identity.id, 'GET https://api.luxray.dev/api/users/:id');
    assert.equal(res.pathParameters['id'], '123');
  });

  // 2. UUIDs
  it('Case 2: Correctly normalizes UUIDs to :id', () => {
    const res = normalizer.normalize(
      'https://api.luxray.dev/api/users/550e8400-e29b-41d4-a716-446655440000'
    );
    assert.equal(res.normalizedPath, '/api/users/:id');
    assert.equal(res.pathParameters['id'], '550e8400-e29b-41d4-a716-446655440000');
  });

  // 3. ULIDs
  it('Case 3: Correctly normalizes 26-character Base32 ULIDs', () => {
    const res = normalizer.normalize('https://api.luxray.dev/api/orders/01ARZ3NDEKTSV4RRFFQ69G5FAV');
    assert.equal(res.normalizedPath, '/api/orders/:id');
    assert.equal(res.pathParameters['id'], '01ARZ3NDEKTSV4RRFFQ69G5FAV');
  });

  // 4. Static path segments
  it('Case 4: Preserves static path segments without parameterization', () => {
    const res = normalizer.normalize('https://api.luxray.dev/api/users');
    assert.equal(res.normalizedPath, '/api/users');
    assert.deepEqual(res.pathParameters, {});
  });

  // 5. API version segments
  it('Case 5: Preserves API version segments (v1, v2) as static', () => {
    const v1 = normalizer.normalize('https://api.luxray.dev/api/v1/users');
    const v2 = normalizer.normalize('https://api.luxray.dev/api/v2/users');

    assert.equal(v1.normalizedPath, '/api/v1/users');
    assert.equal(v2.normalizedPath, '/api/v2/users');
    assert.notEqual(v1.identity.id, v2.identity.id);
  });

  // 6. Slug-based routes
  it('Case 6: Normalizes slug-based routes', () => {
    const res = normalizer.normalize('https://api.luxray.dev/posts/how-to-build-apis');
    assert.equal(res.normalizedPath, '/posts/:slug');
    assert.equal(res.pathParameters['slug'], 'how-to-build-apis');
  });

  // 7. Prefixed identifiers
  it('Case 7: Normalizes prefixed identifiers (e.g. ORD-2026-001, cus_12345)', () => {
    const orderRes = normalizer.normalize('https://api.luxray.dev/orders/ORD-2026-001');
    assert.equal(orderRes.normalizedPath, '/orders/:id');
    assert.equal(orderRes.pathParameters['id'], 'ORD-2026-001');

    const cusRes = normalizer.normalize('https://api.luxray.dev/customers/cus_998877');
    assert.equal(cusRes.normalizedPath, '/customers/:id');
    assert.equal(cusRes.pathParameters['id'], 'cus_998877');
  });

  // 8. Nested resources
  it('Case 8: Normalizes nested resources with contextual parameter names', () => {
    const res = normalizer.normalize(
      'https://api.luxray.dev/api/products/123/reviews/45'
    );
    assert.equal(res.normalizedPath, '/api/products/:productId/reviews/:reviewId');
    assert.equal(res.identity.id, 'GET https://api.luxray.dev/api/products/:productId/reviews/:reviewId');
    assert.equal(res.pathParameters['productId'], '123');
    assert.equal(res.pathParameters['reviewId'], '45');
  });

  // 9. Trailing slashes
  it('Case 9: Treats trailing slashes identically to paths without trailing slashes', () => {
    const withSlash = normalizer.normalize('https://api.luxray.dev/api/users/');
    const withoutSlash = normalizer.normalize('https://api.luxray.dev/api/users');
    assert.equal(withSlash.normalizedPath, '/api/users');
    assert.equal(withoutSlash.normalizedPath, '/api/users');
    assert.equal(withSlash.identity.id, withoutSlash.identity.id);
  });

  // 10. URL-encoded segments
  it('Case 10: Safely decodes URL-encoded segments', () => {
    const res = normalizer.normalize('https://api.luxray.dev/tags/machine%20learning');
    assert.equal(res.rawUrl, 'https://api.luxray.dev/tags/machine%20learning');
    assert.equal(res.normalizedPath, '/tags/machine learning');
  });

  // 11. Query parameters with different values
  it('Case 11: Retains identical endpoint identity despite different query parameter values', () => {
    const ep1 = normalizer.normalize('https://api.luxray.dev/products?page=1&limit=20');
    const ep2 = normalizer.normalize('https://api.luxray.dev/products?page=2&limit=50');

    assert.equal(ep1.identity.id, 'GET https://api.luxray.dev/products');
    assert.equal(ep2.identity.id, 'GET https://api.luxray.dev/products');
    assert.equal(ep1.identity.id, ep2.identity.id);
    assert.deepEqual(ep1.queryParameters['page'], ['1']);
    assert.deepEqual(ep2.queryParameters['page'], ['2']);
  });

  // 12. Different HTTP methods on the same path
  it('Case 12: Distinguishes different HTTP methods on the same path', () => {
    const getEp = normalizer.normalize('https://api.luxray.dev/api/users/123', 'GET');
    const putEp = normalizer.normalize('https://api.luxray.dev/api/users/123', 'PUT');
    const delEp = normalizer.normalize('https://api.luxray.dev/api/users/123', 'DELETE');

    assert.equal(getEp.identity.id, 'GET https://api.luxray.dev/api/users/:id');
    assert.equal(putEp.identity.id, 'PUT https://api.luxray.dev/api/users/:id');
    assert.equal(delEp.identity.id, 'DELETE https://api.luxray.dev/api/users/:id');
    assert.notEqual(getEp.identity.id, putEp.identity.id);
    assert.notEqual(putEp.identity.id, delEp.identity.id);
  });

  // 13. Same path on different hosts
  it('Case 13: Distinguishes same path across different hostnames', () => {
    const prod = normalizer.normalize('https://api.example.com/users');
    const staging = normalizer.normalize('https://staging-api.example.com/users');

    assert.equal(prod.identity.id, 'GET https://api.example.com/users');
    assert.equal(staging.identity.id, 'GET https://staging-api.example.com/users');
    assert.notEqual(prod.identity.id, staging.identity.id);
  });

  // 14. IPv4 and localhost URLs
  it('Case 14: Preserves localhost and IPv4 loopback origins distinctly', () => {
    const local = normalizer.normalize('http://localhost:3000/api/status');
    const ip = normalizer.normalize('http://127.0.0.1:8080/api/status');

    assert.equal(local.identity.id, 'GET http://localhost:3000/api/status');
    assert.equal(ip.identity.id, 'GET http://127.0.0.1:8080/api/status');
    assert.notEqual(local.identity.id, ip.identity.id);
  });

  // 15. Routes with similar but unrelated structures
  it('Case 15: Does not incorrectly merge static actions with dynamic IDs', () => {
    const dynamicEp = normalizer.normalize('https://api.luxray.dev/users/123');
    const activeEp = normalizer.normalize('https://api.luxray.dev/users/active');
    const meEp = normalizer.normalize('https://api.luxray.dev/users/me');

    assert.equal(dynamicEp.normalizedPath, '/users/:id');
    assert.equal(activeEp.normalizedPath, '/users/active');
    assert.equal(meEp.normalizedPath, '/users/me');

    assert.notEqual(dynamicEp.identity.id, activeEp.identity.id);
    assert.notEqual(activeEp.identity.id, meEp.identity.id);
  });

  // 16. Empty path segments
  it('Case 16: Cleans repeated empty path segments (/api//users///123)', () => {
    const res = normalizer.normalize('https://api.luxray.dev/api//users///123');
    assert.equal(res.normalizedPath, '/api/users/:id');
    assert.equal(res.pathParameters['id'], '123');
  });

  // 17. Repeated query parameters
  it('Case 17: Captures repeated query parameter keys as array entries', () => {
    const res = normalizer.normalize('https://api.luxray.dev/items?filter=new&filter=discounted');
    assert.deepEqual(res.queryParameters['filter'], ['new', 'discounted']);
  });

  // 18. URLs containing fragments
  it('Case 18: Strips URL fragments (#hash) from endpoint identity', () => {
    const withFragment = normalizer.normalize('https://api.luxray.dev/users/123#profile');
    const withoutFragment = normalizer.normalize('https://api.luxray.dev/users/123');

    assert.equal(withFragment.normalizedPath, '/users/:id');
    assert.equal(withoutFragment.normalizedPath, '/users/:id');
    assert.equal(withFragment.identity.id, withoutFragment.identity.id);
  });
});
