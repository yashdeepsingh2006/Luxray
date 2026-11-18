import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { ExplorationWorker } from '../dist/index.js';

/**
 * End-to-end crawl of a small local site with a real Chromium instance.
 *
 * The fixture is built to exercise the deterministic rules rather than DOM
 * parsing: one page links outward, two listing pages render from the same
 * template (so the second is a duplicate and its unique link must not be
 * followed), and a deeper branch proves the depth limit.
 */

const PAGES: Record<string, string> = {
  '/': `<!DOCTYPE html>
<html><head><title>Fixture Home</title></head>
<body>
  <header><h1>Home</h1></header>
  <main><p>Start here.</p></main>
  <nav>
    <a href="/a">A</a>
    <a href="/b">B</a>
    <a href="/list/1">List 1</a>
    <a href="/list/2">List 2</a>
    <a href="https://external.invalid/out">External</a>
  </nav>
</body></html>`,
  '/a': `<!DOCTYPE html>
<html><head><title>Section A</title></head>
<body><div><h1>A</h1><p>Section A</p><a href="/a/child">Child</a></div></body></html>`,
  '/a/child': `<!DOCTYPE html>
<html><head><title>Child</title></head>
<body><section><h2>Child</h2><a href="/a/child/grandchild">Grandchild</a></section></body></html>`,
  '/a/child/grandchild': `<!DOCTYPE html>
<html><head><title>Grandchild</title></head>
<body><article><h3>Grandchild</h3></article></body></html>`,
  '/b': `<!DOCTYPE html>
<html><head><title>Section B</title></head>
<body><aside><h1>B</h1></aside></body></html>`,
};

// Both listing pages share this structure; only the link target differs.
function listing(title: string, href: string): string {
  return `<!DOCTYPE html>
<html><head><title>${title}</title></head>
<body>
  <div>
    <h1>${title}</h1>
    <ul><li><span>Row</span><a href="${href}">Next</a></li></ul>
  </div>
</body></html>`;
}

describe('deterministic crawl against a local site', () => {
  let server: http.Server;
  let origin: string;
  let worker: ExplorationWorker;
  const dirs: string[] = [];

  before(async () => {
    server = http.createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (path === '/list/1') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(listing('Listing One', '/only-on-list-1'));
        return;
      }
      if (path === '/list/2') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(listing('Listing Two', '/only-on-list-2'));
        return;
      }
      const body = PAGES[path];
      if (body) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(body);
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

  async function artifactDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'luxray-crawl-'));
    dirs.push(dir);
    return dir;
  }

  it('crawls in BFS order and writes a run bundle', async () => {
    const dir = await artifactDir();
    const outcome = await worker.explore({
      startUrl: `${origin}/`,
      scope: { allowedDomains: ['127.0.0.1'], includeSubdomains: false },
      limits: { maxPages: 10, maxDepth: 2, settleTimeoutMs: 300, pageTimeoutMs: 10_000 },
      artifactDir: dir,
    });

    const visited = outcome.run.pages.map((page) => new URL(page.url).pathname);
    assert.deepEqual(visited, [
      '/',
      '/a',
      '/b',
      '/list/1',
      '/list/2',
      '/a/child',
      '/only-on-list-1',
    ]);

    // Depth 2 pages are visited but not expanded.
    assert.ok(!visited.includes('/a/child/grandchild'));
    // The external host is outside scope.
    assert.ok(outcome.run.pages.every((page) => page.url.startsWith(origin)));

    assert.equal(outcome.run.summary.pagesVisited, 7);
    assert.equal(outcome.run.summary.pagesFailed, 0);
    assert.equal(outcome.run.summary.truncatedByLimit, false);
    assert.ok(outcome.transactionsCaptured > 0);

    const runJson = JSON.parse(await readFile(join(dir, 'run.json'), 'utf8')) as {
      artifactDir: string;
    };
    assert.equal(runJson.artifactDir, dir);
  });

  it('does not follow links from a page whose template it already saw', async () => {
    const dir = await artifactDir();
    const outcome = await worker.explore({
      startUrl: `${origin}/`,
      scope: { allowedDomains: ['127.0.0.1'], includeSubdomains: false },
      limits: { maxPages: 10, maxDepth: 2, settleTimeoutMs: 300, pageTimeoutMs: 10_000 },
      artifactDir: dir,
    });

    const listOne = outcome.run.pages.find((page) => page.url.endsWith('/list/1'));
    const listTwo = outcome.run.pages.find((page) => page.url.endsWith('/list/2'));

    assert.ok(listOne);
    assert.ok(listTwo);
    assert.equal(listOne.duplicateOf, null);
    assert.equal(listTwo.duplicateOf, listOne.url);
    assert.equal(listOne.linksQueued, 1);
    assert.equal(listTwo.linksQueued, 0);

    const visited = outcome.run.pages.map((page) => new URL(page.url).pathname);
    assert.ok(!visited.includes('/only-on-list-2'));
  });

  it('stops at the page limit and reports that a limit truncated the run', async () => {
    const dir = await artifactDir();
    const outcome = await worker.explore({
      startUrl: `${origin}/`,
      scope: { allowedDomains: ['127.0.0.1'], includeSubdomains: false },
      limits: { maxPages: 2, maxDepth: 2, settleTimeoutMs: 300, pageTimeoutMs: 10_000 },
      artifactDir: dir,
    });

    assert.equal(outcome.run.summary.pagesVisited, 2);
    assert.equal(outcome.run.summary.truncatedByLimit, true);
    assert.ok(outcome.run.summary.frontierRemaining > 0);
  });

  it('refuses a start URL outside the allowed domains', async () => {
    const dir = await artifactDir();
    await assert.rejects(
      worker.explore({
        startUrl: `${origin}/`,
        scope: { allowedDomains: ['example.com'], includeSubdomains: false },
        limits: { maxPages: 1, maxDepth: 0 },
        artifactDir: dir,
      }),
      /outside the allowed domains/,
    );
  });

  it('aborts promptly when the signal is already set', async () => {
    const dir = await artifactDir();
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      worker.explore({
        startUrl: `${origin}/`,
        scope: { allowedDomains: ['127.0.0.1'], includeSubdomains: false },
        limits: { maxPages: 5, maxDepth: 1, settleTimeoutMs: 300 },
        artifactDir: dir,
        signal: controller.signal,
      }),
      (error: Error) => error.name === 'ExplorationAbortedError',
    );
  });
});
