import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalizeUrl } from '../dist/index.js';

/**
 * Canonicalization is the frontier's dedupe key: if two spellings of one
 * resource survived, the crawler would fetch the same page twice and call it
 * discovery. Every rule below is a regression guard for that property.
 */
describe('canonicalizeUrl', () => {
  it('lowercases the scheme and host but not the path', () => {
    assert.equal(
      canonicalizeUrl('HTTPS://Example.COM/Docs/API'),
      'https://example.com/Docs/API',
    );
  });

  it('drops the fragment, which is never sent to the server', () => {
    assert.equal(
      canonicalizeUrl('https://example.com/page#section-2'),
      'https://example.com/page',
    );
  });

  it('drops an explicit default port', () => {
    assert.equal(canonicalizeUrl('https://example.com:443/a'), 'https://example.com/a');
    assert.equal(canonicalizeUrl('http://example.com:80/a'), 'http://example.com/a');
    assert.equal(canonicalizeUrl('http://example.com:8080/a'), 'http://example.com:8080/a');
  });

  it('removes a trailing slash but keeps the root slash', () => {
    assert.equal(canonicalizeUrl('https://example.com/docs/'), 'https://example.com/docs');
    assert.equal(canonicalizeUrl('https://example.com/'), 'https://example.com/');
  });

  it('sorts query parameters so order stops mattering', () => {
    assert.equal(
      canonicalizeUrl('https://example.com/search?b=2&a=1'),
      canonicalizeUrl('https://example.com/search?a=1&b=2'),
    );
  });

  it('drops campaign and click-tracking parameters', () => {
    assert.equal(
      canonicalizeUrl('https://example.com/?utm_source=x&utm_medium=y&fbclid=z&page=2'),
      'https://example.com/?page=2',
    );
  });

  it('resolves relative URLs against the page they appeared on', () => {
    assert.equal(
      canonicalizeUrl('../pricing', { base: 'https://example.com/docs/intro' }),
      'https://example.com/pricing',
    );
    assert.equal(
      canonicalizeUrl('/about', { base: 'https://example.com/docs/intro' }),
      'https://example.com/about',
    );
  });

  it('rejects non-http(s) and malformed input', () => {
    assert.equal(canonicalizeUrl('mailto:team@example.com'), null);
    assert.equal(canonicalizeUrl('javascript:void(0)'), null);
    assert.equal(canonicalizeUrl('data:text/html,<h1>x</h1>'), null);
    assert.equal(canonicalizeUrl('/relative-without-base'), null);
    assert.equal(canonicalizeUrl('not a url'), null);
  });
});
