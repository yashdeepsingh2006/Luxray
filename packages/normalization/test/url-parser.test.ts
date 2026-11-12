import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { UrlParser } from '../dist/index.js';

describe('UrlParser — Unit Tests', () => {
  it('parses absolute HTTP and HTTPS URLs', () => {
    const res = UrlParser.parse('https://api.luxray.dev/v1/users?page=1#top');
    assert.equal(res.protocol, 'https:');
    assert.equal(res.hostname, 'api.luxray.dev');
    assert.equal(res.origin, 'https://api.luxray.dev');
    assert.equal(res.cleanPath, '/v1/users');
    assert.deepEqual(res.segments, ['v1', 'users']);
    assert.equal(res.fragment, 'top');
    assert.deepEqual(res.searchParams.get('page'), ['1']);
  });

  it('normalizes uppercase hostnames to lowercase', () => {
    const res = UrlParser.parse('HTTPS://API.LUXRAY.DEV/Users');
    assert.equal(res.hostname, 'api.luxray.dev');
    assert.equal(res.origin, 'https://api.luxray.dev');
    // Path segment casing should be preserved
    assert.deepEqual(res.segments, ['Users']);
  });

  it('handles default ports (80 and 443) and custom ports', () => {
    const defaultHttp = UrlParser.parse('http://example.com:80/api');
    assert.equal(defaultHttp.origin, 'http://example.com');

    const defaultHttps = UrlParser.parse('https://example.com:443/api');
    assert.equal(defaultHttps.origin, 'https://example.com');

    const customPort = UrlParser.parse('http://localhost:3000/api');
    assert.equal(customPort.origin, 'http://localhost:3000');
    assert.equal(customPort.port, '3000');
  });

  it('handles IPv4 and localhost origins', () => {
    const ipv4 = UrlParser.parse('http://127.0.0.1:8080/api/status');
    assert.equal(ipv4.hostname, '127.0.0.1');
    assert.equal(ipv4.origin, 'http://127.0.0.1:8080');
    assert.equal(ipv4.cleanPath, '/api/status');
  });

  it('collapses multiple consecutive slashes and strips trailing slashes', () => {
    const res = UrlParser.parse('https://api.example.com//api///users//123///');
    assert.equal(res.cleanPath, '/api/users/123');
    assert.deepEqual(res.segments, ['api', 'users', '123']);
  });

  it('preserves single root slash', () => {
    const res = UrlParser.parse('https://api.example.com/');
    assert.equal(res.cleanPath, '/');
    assert.deepEqual(res.segments, []);
  });

  it('handles relative paths gracefully', () => {
    const res = UrlParser.parse('/api/users/42?active=true');
    assert.equal(res.cleanPath, '/api/users/42');
    assert.deepEqual(res.segments, ['api', 'users', '42']);
    assert.deepEqual(res.searchParams.get('active'), ['true']);
  });

  it('safely decodes URI encoded segments and handles malformed percent sequences', () => {
    const res = UrlParser.parse('https://example.com/tags/machine%20learning/test%2Fitem');
    assert.deepEqual(res.segments, ['tags', 'machine learning', 'test/item']);

    // Malformed sequence shouldn't crash
    const malformed = UrlParser.parse('https://example.com/bad%99tag');
    assert.equal(malformed.segments[0], 'bad%99tag');
  });

  it('parses repeated and bracket-notation query parameters', () => {
    const res = UrlParser.parse('https://example.com/items?tag=a&tag=b&filter[]=x&filter[]=y');
    assert.deepEqual(res.searchParams.get('tag'), ['a', 'b']);
    assert.deepEqual(res.searchParams.get('filter'), ['x', 'y']);
  });
});
