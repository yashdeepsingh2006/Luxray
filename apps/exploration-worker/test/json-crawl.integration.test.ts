import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { ExplorationWorker } from '../dist/index.js';

/**
 * A host with no HTML shell: every page is a JSON document reached by direct
 * navigation. The crawl must mine the payload for URLs, ignore the URI template
 * the index also advertises, and keep two different JSON responses apart even
 * though Chromium renders both with identical markup.
 */

const JSON_ROUTES: Record<string, string> = {
  '/': JSON.stringify({
    users_url: '/api/users',
    template_url: '/api/users/{id}',
    external_url: 'https://external.invalid/api',
    docs_url: '/api/docs',
  }),
  '/api/users': JSON.stringify({
    items: [{ self: '/api/users/1' }, { self: '/api/users/2' }],
  }),
  '/api/users/1': JSON.stringify({ id: 1, name: 'Ada' }),
  '/api/users/2': JSON.stringify({ id: 2, name: 'Grace' }),
};

const HTML_ROUTES: Record<string, string> = {
  '/api/docs': `<!DOCTYPE html>
<html><head><title>Docs</title></head>
<body><ul><li><a href="/api/docs/page">Page</a></li></ul></body></html>`,
  '/api/docs/page': `<!DOCTYPE html>
<html><head><title>Page</title></head>
<body><article><h1>Page</h1></article></body></html>`,
};

describe('crawl of a JSON-only host', () => {
  let server: http.Server;
  let origin: string;
  let worker: ExplorationWorker;
  const dirs: string[] = [];

  before(async () => {
    server = http.createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;

      const json = JSON_ROUTES[path];
      if (json !== undefined) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(json);
        return;
      }

      const html = HTML_ROUTES[path];
      if (html !== undefined) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    origin = `http://127.0.0.1:${address.port}`;
    worker = new ExplorationWorker({ headless: true });
  });

  after(async () => {
    await worker.dispose().catch(() => {});
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const dir of dirs) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('follows URLs found in the JSON payload and skips URI templates', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'luxray-json-crawl-'));
    dirs.push(dir);

    const outcome = await worker.explore({
      startUrl: `${origin}/`,
      scope: { allowedDomains: ['127.0.0.1'], includeSubdomains: false },
      limits: { maxPages: 10, maxDepth: 3, settleTimeoutMs: 300, pageTimeoutMs: 10_000 },
      artifactDir: dir,
    });

    const pages = outcome.run.pages;
    const visited = pages.map((page) => new URL(page.url).pathname);

    assert.deepEqual(visited, [
      '/',
      '/api/users',
      '/api/docs',
      '/api/users/1',
      '/api/users/2',
      '/api/docs/page',
    ]);

    const root = pages[0];
    assert.ok(root);
    // Three real URLs were found; the fourth string is a URI template and is
    // rejected before it can reach the queue. Two of the three are in scope.
    assert.equal(root.linksFound, 3);
    assert.equal(root.linksQueued, 2);
    assert.ok(root.transactions >= 1);

    // The template never becomes a request.
    assert.ok(!visited.some((path) => path.includes('{') || path.includes('%7B')));

    // The viewer markup is identical for every JSON response; the bodies differ,
    // so neither user page may be recorded as a duplicate of the other.
    const first = pages.find((page) => page.url.endsWith('/api/users/1'));
    const second = pages.find((page) => page.url.endsWith('/api/users/2'));
    assert.ok(first);
    assert.ok(second);
    assert.equal(first.duplicateOf, null);
    assert.equal(second.duplicateOf, null);

    assert.equal(outcome.run.summary.pagesVisited, 6);
    assert.equal(outcome.run.summary.truncatedByLimit, false);
  });
});
