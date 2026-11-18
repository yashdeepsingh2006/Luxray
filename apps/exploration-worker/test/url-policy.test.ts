import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertCrawlTarget, isBlockedHost, isUrlInScope } from '../dist/index.js';

const scope = { allowedDomains: ['example.com'], includeSubdomains: false };

describe('crawl scope', () => {
  it('accepts the allowed host and rejects others', () => {
    assert.equal(isUrlInScope('https://example.com/a', scope), true);
    assert.equal(isUrlInScope('https://other.com/a', scope), false);
    assert.equal(isUrlInScope('https://example.com.evil.net/a', scope), false);
  });

  it('treats subdomains as out of scope unless explicitly allowed', () => {
    assert.equal(isUrlInScope('https://docs.example.com/a', scope), false);
    assert.equal(
      isUrlInScope('https://docs.example.com/a', { ...scope, includeSubdomains: true }),
      true,
    );
  });

  it('does not treat a suffix match as a subdomain', () => {
    assert.equal(
      isUrlInScope('https://notexample.com/a', { ...scope, includeSubdomains: true }),
      false,
    );
    assert.equal(
      isUrlInScope('https://example.com.evil.net/a', { ...scope, includeSubdomains: true }),
      false,
    );
  });

  it('refuses URLs that are not absolute http(s)', () => {
    assert.equal(isUrlInScope('mailto:team@example.com', scope), false);
    assert.equal(isUrlInScope('not a url', scope), false);
  });
});

describe('cloud metadata endpoints', () => {
  it('recognises the well-known metadata hosts', () => {
    assert.equal(isBlockedHost('169.254.169.254'), true);
    assert.equal(isBlockedHost('metadata.google.internal'), true);
    assert.equal(isBlockedHost('metadata.goog'), true);
    assert.equal(isBlockedHost('fd00:ec2::254'), true);
  });

  it('blocks the whole link-local range, not one address', () => {
    assert.equal(isBlockedHost('169.254.42.42'), true);
    assert.equal(isBlockedHost('fe80::1'), true);
  });

  it('allows ordinary hosts', () => {
    assert.equal(isBlockedHost('example.com'), false);
    assert.equal(isBlockedHost('127.0.0.1'), false);
  });

  it('refuses to even start a crawl against a metadata endpoint', () => {
    assert.throws(
      () => assertCrawlTarget('http://169.254.169.254/latest/meta-data/'),
      /metadata endpoint/,
    );
    assert.doesNotThrow(() => assertCrawlTarget('https://example.com/'));
  });
});
