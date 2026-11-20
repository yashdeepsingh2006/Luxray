import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractJsonLinks, jsonDocumentFingerprint } from '../dist/index.js';

/**
 * API-first hosts answer with JSON, and the payload is the only link index.
 * These cases pin the extraction rules: what counts as a link, what is a
 * template or prose, and why JSON pages need a content fingerprint.
 */
describe('extractJsonLinks', () => {
  it('returns absolute and root-relative URLs in document order', () => {
    const body = JSON.stringify({
      users_url: 'https://api.example.test/v1/users',
      search: '/v1/search?q=ada',
      nested: {
        detail: '/v1/users/42',
        related: ['https://api.example.test/v1/tags', '/v1/teams'],
      },
    });

    assert.deepEqual(extractJsonLinks(body), [
      'https://api.example.test/v1/users',
      '/v1/search?q=ada',
      '/v1/users/42',
      'https://api.example.test/v1/tags',
      '/v1/teams',
    ]);
  });

  it('deduplicates values that appear more than once', () => {
    const body = JSON.stringify({
      first: '/v1/users',
      second: '/v1/users',
      third: 'https://api.example.test/v1/users',
    });

    assert.deepEqual(extractJsonLinks(body), [
      '/v1/users',
      'https://api.example.test/v1/users',
    ]);
  });

  it('rejects URI templates, which are patterns rather than resources', () => {
    const body = JSON.stringify({
      gists: 'https://api.example.test/gists{/gist_id}',
      search: 'https://api.example.test/search/code?q={query}{&page,per_page}',
      followers: '/users/{username}/followers',
      plain: '/v1/users',
    });

    assert.deepEqual(extractJsonLinks(body), ['/v1/users']);
  });

  it('rejects prose, payload strings and non-http schemes', () => {
    const body = JSON.stringify({
      note: 'See https://api.example.test/docs for the reference',
      description: 'This endpoint lists the users of a workspace.',
      mail: 'mailto:api@example.test',
      script: 'javascript:alert(1)',
      empty: '',
      label: 'v1/users',
    });

    assert.deepEqual(extractJsonLinks(body), []);
  });

  it('returns nothing when the body is not parseable JSON', () => {
    // A document truncated at the snapshot limit has this shape.
    assert.deepEqual(extractJsonLinks('{"users_url":"https://api.example.test/v1/users"'), []);
    assert.deepEqual(extractJsonLinks(''), []);
  });

  it('caps the number of candidates on a very large index', () => {
    const entries = Array.from({ length: 2_100 }, (_, index) => `/v1/items/${index}`);
    const body = JSON.stringify(entries);

    const links = extractJsonLinks(body);
    assert.equal(links.length, 2_000);
    assert.equal(links[0], '/v1/items/0');
  });
});

describe('jsonDocumentFingerprint', () => {
  it('distinguishes two JSON responses rendered by the same viewer markup', () => {
    const first = jsonDocumentFingerprint('{"id":1,"self":"/v1/users/1"}');
    const second = jsonDocumentFingerprint('{"id":2,"self":"/v1/users/2"}');

    assert.match(first, /^sha256:[0-9a-f]{64}$/);
    assert.notEqual(first, second);
  });

  it('is stable for identical bodies', () => {
    const body = '{"message":"Requires authentication"}';
    assert.equal(jsonDocumentFingerprint(body), jsonDocumentFingerprint(body));
  });
});
