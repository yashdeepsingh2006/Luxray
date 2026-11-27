import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { PageObservation } from '@luxray/exploration-worker';
import { ExplorationWorker } from '../dist/index.js';

/**
 * Auth keys and the anonymous sign-in wall, against a real browser.
 *
 * The fixture is the smallest site that can distinguish the two behaviours:
 * `/private` is served only to a request carrying the key, and redirects anyone
 * else to `/login`, which renders a password form.
 *
 * - anonymous: `/private` must be recorded as gated (not as the login page) and
 *   its links must not be followed;
 * - header key: `/private` is content, its child is crawled, and the run says
 *   which strategy was used without ever writing the key down.
 */

const KEY_HEADER = 'x-api-key';
const KEY_VALUE = 's3cret-test-key';

const HOME = `<!DOCTYPE html>
<html><head><title>Home</title></head>
<body><nav><a href="/private">Members</a></nav></body></html>`;

const LOGIN = `<!DOCTYPE html>
<html><head><title>Sign in</title></head>
<body>
  <form method="post" action="/login">
    <input type="text" name="username">
    <input type="password" name="password">
    <button type="submit">Sign in</button>
  </form>
  <a href="/forgot">Forgot password</a>
</body></html>`;

const PRIVATE = `<!DOCTYPE html>
<html><head><title>Members</title></head>
<body><main><a href="/private/inner">Inner</a></main></body></html>`;

const INNER = `<!DOCTYPE html>
<html><head><title>Inner</title></head>
<body><article><p>Members only.</p></article></body></html>`;

const WALLED_HOME = `<!DOCTYPE html>
<html><head><title>Sign in</title></head>
<body>
  <form method="post" action="/login">
    <input type="text" name="username">
    <input type="password" name="password">
    <button type="submit">Sign in</button>
  </form>
  <nav>
    <a href="/public">Public</a>
    <a href="/private">Members</a>
    <a href="/terms">Terms</a>
  </nav>
</body></html>`;

const PUBLIC = `<!DOCTYPE html>
<html><head><title>Public</title></head>
<body><main><a href="/public/inner">Inner</a></main></body></html>`;

const PUBLIC_INNER = `<!DOCTYPE html>
<html><head><title>Public inner</title></head>
<body><article><p>Open to everyone.</p></article></body></html>`;

const TERMS = `<!DOCTYPE html>
<html><head><title>Terms</title></head>
<body><article><p>Terms of service.</p></article></body></html>`;

describe('auth keys and sign-in walls', () => {
  let server: http.Server;
  let origin: string;
  let worker: ExplorationWorker;
  let lastCookieHeader: string | undefined;
  const dirs: string[] = [];

  before(async () => {
    server = http.createServer((req, res) => {
      lastCookieHeader = req.headers.cookie;
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      const authorised = req.headers[KEY_HEADER] === KEY_VALUE;

      if (path === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(HOME);
        return;
      }
      if (path === '/login') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(LOGIN);
        return;
      }
      if (path === '/gated') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(WALLED_HOME);
        return;
      }
      if (path === '/public') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(PUBLIC);
        return;
      }
      if (path === '/public/inner') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(PUBLIC_INNER);
        return;
      }
      if (path === '/terms') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(TERMS);
        return;
      }
      if (path === '/private' || path === '/private/inner') {
        if (!authorised) {
          // The wall: content is not reachable without the key.
          res.writeHead(302, { Location: '/login' });
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(path === '/private' ? PRIVATE : INNER);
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
    const dir = await mkdtemp(join(tmpdir(), 'luxray-auth-'));
    dirs.push(dir);
    return dir;
  }

  it('records a redirected sign-in page as gated and never follows its links', async () => {
    const dir = await artifactDir();
    const seen: PageObservation[] = [];
    const outcome = await worker.explore({
      startUrl: `${origin}/`,
      scope: { allowedDomains: ['127.0.0.1'], includeSubdomains: false },
      limits: { maxPages: 10, maxDepth: 2, settleTimeoutMs: 300, pageTimeoutMs: 10_000 },
      artifactDir: dir,
      onPage: (page: PageObservation) => {
        seen.push(page);
      },
    });

    const visited = outcome.run.pages.map((page) => new URL(page.url).pathname);
    assert.deepEqual(visited, ['/', '/private']);
    // The login form is not content: it must not be recorded as the page the
    // frontier asked for, nor crawled as a page in its own right.
    assert.ok(!visited.includes('/login'));
    assert.ok(!visited.includes('/forgot'));

    const gated = outcome.run.pages.find((page) => page.url.endsWith('/private'));
    assert.ok(gated);
    assert.equal(gated.authRequired, true);
    assert.equal(gated.linksQueued, 0);
    // A wall must not poison the template index: the gated page is unique.
    assert.equal(gated.duplicateOf, null);

    assert.equal(outcome.run.summary.authentication, null);
    assert.equal(seen.length, outcome.run.pages.length);
    assert.equal(seen[1]?.authRequired, true);
  });

  it('expands a gated start page to reach its public links', async () => {
    const dir = await artifactDir();
    const outcome = await worker.explore({
      startUrl: `${origin}/gated`,
      scope: { allowedDomains: ['127.0.0.1'], includeSubdomains: false },
      limits: { maxPages: 10, maxDepth: 3, settleTimeoutMs: 300, pageTimeoutMs: 10_000 },
      artifactDir: dir,
    });

    const visited = outcome.run.pages.map((page) => new URL(page.url).pathname);
    // The start page is a sign-in wall: recorded as gated, never as /login.
    assert.equal(visited[0], '/gated');
    assert.ok(!visited.includes('/login'));
    assert.ok(!visited.includes('/forgot'));

    const start = outcome.run.pages[0];
    assert.ok(start);
    assert.equal(start.authRequired, true);
    assert.equal(start.linksQueued, 3);

    // Its in-scope links are still crawled, including a public child page.
    assert.ok(visited.includes('/public'));
    assert.ok(visited.includes('/public/inner'));
    assert.ok(visited.includes('/terms'));

    // A wall reached after the start page stays terminal.
    const gated = outcome.run.pages.find((page) => new URL(page.url).pathname === '/private');
    assert.ok(gated);
    assert.equal(gated.authRequired, true);
    assert.equal(gated.linksQueued, 0);
  });

  it('uses a supplied header key for protected pages and records the strategy only', async () => {
    const dir = await artifactDir();
    const outcome = await worker.explore({
      startUrl: `${origin}/`,
      scope: { allowedDomains: ['127.0.0.1'], includeSubdomains: false },
      limits: { maxPages: 10, maxDepth: 2, settleTimeoutMs: 300, pageTimeoutMs: 10_000 },
      artifactDir: dir,
      auth: { headers: { [KEY_HEADER]: KEY_VALUE } },
    });

    const visited = outcome.run.pages.map((page) => new URL(page.url).pathname);
    assert.deepEqual(visited, ['/', '/private', '/private/inner']);

    const gated = outcome.run.pages.find((page) => page.url.endsWith('/private'));
    assert.ok(gated);
    assert.equal(gated.authRequired, false);
    assert.equal(gated.linksQueued, 1);

    assert.deepEqual(outcome.run.summary.authentication, {
      strategy: 'headers',
      loginUrl: null,
      finalUrl: null,
      cookies: 0,
      headers: 1,
    });

    // The key is credential material: it may not appear anywhere in the bundle.
    for (const file of ['run.json', 'pages.json', 'transactions.json']) {
      const text = await readFile(join(dir, file), 'utf8');
      assert.ok(!text.includes(KEY_VALUE), `${file} leaked the auth key`);
    }
  });

  it('installs cookie keys on the context before the first navigation', async () => {
    const dir = await artifactDir();

    const outcome = await worker.explore({
      startUrl: `${origin}/`,
      scope: { allowedDomains: ['127.0.0.1'], includeSubdomains: false },
      limits: { maxPages: 1, maxDepth: 0, settleTimeoutMs: 300, pageTimeoutMs: 10_000 },
      artifactDir: dir,
      auth: { cookies: [{ name: 'session', value: 'cookie-value-123' }] },
    });

    assert.equal(lastCookieHeader, 'session=cookie-value-123');
    assert.equal(outcome.run.summary.authentication?.strategy, 'cookies');
    assert.equal(outcome.run.summary.authentication?.cookies, 1);
  });

  it('refuses to combine a form sign-in with auth keys', async () => {
    const dir = await artifactDir();
    await assert.rejects(
      worker.explore({
        startUrl: `${origin}/`,
        scope: { allowedDomains: ['127.0.0.1'], includeSubdomains: false },
        limits: { maxPages: 1, maxDepth: 0 },
        artifactDir: dir,
        auth: {
          credentials: { username: 'ada', password: 'secret-value' },
          headers: { [KEY_HEADER]: KEY_VALUE },
        },
      }),
      /not both/,
    );
  });
});
