import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { AuthenticationFailedError, ExplorationWorker } from '../dist/index.js';

/**
 * Sign-in before crawling, against a real Chromium and a local site that only
 * serves its content to requests carrying a session cookie.
 *
 * The fixture is deliberately boring: a form POST that sets a cookie and
 * redirects. That is what the scripted sign-in has to handle, and it is also
 * what makes the test meaningful — the crawl can only observe `/private` if the
 * cookie actually reached the task context.
 */

const USERNAME = 'ada';
const PASSWORD = 'correct-horse-battery-staple';

function loginPage(error?: string): string {
  return `<!DOCTYPE html>
<html><head><title>Sign in</title></head>
<body>
  <main>
    <h1>Sign in</h1>
    ${error ? `<p role="alert">${error}</p>` : ''}
    <form method="POST" action="/login">
      <label>Username <input type="text" name="username" autocomplete="username"></label>
      <label>Password <input type="password" name="password"></label>
      <button type="submit">Sign in</button>
    </form>
  </main>
</body></html>`;
}

const HOME = `<!DOCTYPE html>
<html><head><title>Fixture Home</title></head>
<body>
  <header><h1>Home</h1></header>
  <nav>
    <a href="/about">About</a>
    <a href="/private">Dashboard</a>
    <a href="/login">Sign in</a>
  </nav>
</body></html>`;

const ABOUT = `<!DOCTYPE html>
<html><head><title>About</title></head>
<body><article><h1>About</h1><p>Public page.</p></article></body></html>`;

const PRIVATE = `<!DOCTYPE html>
<html><head><title>Dashboard</title></head>
<body>
  <div><h1>Private dashboard</h1>
    <ul><li><a href="/private/reports">Reports</a></li></ul>
  </div>
</body></html>`;

const REPORTS = `<!DOCTYPE html>
<html><head><title>Reports</title></head>
<body><section><h2>Reports</h2><table><tr><td>Q1</td></tr></table></section></body></html>`;

function hasSession(req: http.IncomingMessage): boolean {
  return (req.headers.cookie ?? '').split(';').some((part) => part.trim() === 'sid=ok');
}

describe('signed-in exploration', () => {
  let server: http.Server;
  let origin: string;
  let worker: ExplorationWorker;
  const dirs: string[] = [];

  before(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (url.pathname === '/login' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          const form = new URLSearchParams(body);
          if (form.get('username') === USERNAME && form.get('password') === PASSWORD) {
            res.writeHead(302, { Location: '/', 'Set-Cookie': 'sid=ok; Path=/; HttpOnly' });
            res.end();
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(loginPage('Invalid credentials'));
        });
        return;
      }

      if (url.pathname === '/login') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(loginPage());
        return;
      }

      if (url.pathname === '/private' || url.pathname === '/private/reports') {
        if (!hasSession(req)) {
          res.writeHead(302, { Location: '/login' });
          res.end();
          return;
        }
        const body = url.pathname === '/private' ? PRIVATE : REPORTS;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(body);
        return;
      }

      const pages: Record<string, string> = { '/': HOME, '/about': ABOUT };
      const body = pages[url.pathname];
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
    const dir = await mkdtemp(join(tmpdir(), 'luxray-auth-'));
    dirs.push(dir);
    return dir;
  }

  function limits() {
    return { maxPages: 10, maxDepth: 2, settleTimeoutMs: 300, pageTimeoutMs: 10_000 };
  }

  it('signs in first, then crawls pages that require the session', async () => {
    const dir = await artifactDir();
    const outcome = await worker.explore({
      startUrl: `${origin}/`,
      scope: { allowedDomains: ['127.0.0.1'], includeSubdomains: false },
      limits: limits(),
      artifactDir: dir,
      auth: {
        credentials: { username: USERNAME, password: PASSWORD },
        loginUrl: `${origin}/login`,
      },
    });

    const visited = outcome.run.pages.map((page) => new URL(page.url).pathname);
    assert.ok(visited.includes('/private'), `expected /private in ${visited.join(', ')}`);
    assert.ok(visited.includes('/private/reports'), 'the authenticated branch was followed');

    const authentication = outcome.run.summary.authentication;
    assert.ok(authentication, 'the run records that it was authenticated');
    assert.equal(authentication.strategy, 'form');
    assert.equal(authentication.loginUrl, `${origin}/login`);
    assert.ok(authentication.cookies > 0);

    // The summary is also the payload sent to the control plane: it must carry
    // no credential material.
    assert.ok(!JSON.stringify(authentication).includes(PASSWORD));
  });

  it('keeps the credential POST out of the captured transactions', async () => {
    const dir = await artifactDir();
    const outcome = await worker.explore({
      startUrl: `${origin}/`,
      scope: { allowedDomains: ['127.0.0.1'], includeSubdomains: false },
      limits: limits(),
      artifactDir: dir,
      auth: {
        credentials: { username: USERNAME, password: PASSWORD },
        loginUrl: `${origin}/login`,
      },
    });

    const transactions = JSON.parse(
      await readFile(outcome.paths.transactionsFile, 'utf8'),
    ) as Array<{ request: { url: string; method: string; postData?: string } }>;

    assert.ok(transactions.length > 0);
    assert.ok(
      !JSON.stringify(transactions).includes(PASSWORD),
      'the password never appears in an artifact',
    );
    assert.ok(
      !transactions.some((tx) => tx.request.method === 'POST' && tx.request.url.endsWith('/login')),
      'the sign-in POST is not attributed to the crawl',
    );
  });

  it('fails before crawling when the site rejects the credentials', async () => {
    const dir = await artifactDir();
    await assert.rejects(
      worker.explore({
        startUrl: `${origin}/`,
        scope: { allowedDomains: ['127.0.0.1'], includeSubdomains: false },
        limits: limits(),
        artifactDir: dir,
        auth: {
          credentials: { username: USERNAME, password: 'wrong-password' },
          loginUrl: `${origin}/login`,
          submitTimeoutMs: 1_500,
        },
      }),
      (error: Error) => {
        assert.equal(error.name, AuthenticationFailedError.name);
        assert.match(error.message, /did not accept the credentials/);
        assert.ok(!error.message.includes('wrong-password'));
        return true;
      },
    );

    assert.equal(existsSync(join(dir, 'run.json')), false, 'nothing was crawled');
    assert.equal(existsSync(join(dir, 'pages.json')), false);
  });

  it('uses a saved session instead of asking for a password', async () => {
    const first = await artifactDir();
    const sessionPath = join(first, 'session.json');
    await worker.explore({
      startUrl: `${origin}/private`,
      scope: { allowedDomains: ['127.0.0.1'], includeSubdomains: false },
      limits: { ...limits(), maxPages: 1, maxDepth: 1 },
      artifactDir: first,
      auth: {
        credentials: { username: USERNAME, password: PASSWORD },
        loginUrl: `${origin}/login`,
      },
      // Written right after signing in, before the crawl starts.
      saveStorageStatePath: sessionPath,
    });

    assert.equal(existsSync(sessionPath), true, 'the session was persisted');

    const second = await artifactDir();
    const outcome = await worker.explore({
      startUrl: `${origin}/private`,
      scope: { allowedDomains: ['127.0.0.1'], includeSubdomains: false },
      limits: { ...limits(), maxPages: 1, maxDepth: 1 },
      artifactDir: second,
      storageStatePath: sessionPath,
    });

    assert.equal(new URL(outcome.run.pages[0]?.url ?? '').pathname, '/private');
    assert.equal(outcome.run.pages[0]?.httpStatus, 200);
    // `/private` also answers 200 after redirecting to the login page, so the
    // title is what proves the restored session was used.
    assert.equal(outcome.run.pages[0]?.title, 'Dashboard');
    // The run must say the session was restored: "no credential prompt" and
    // "anonymous crawl" are different facts, and only one is true here.
    assert.deepEqual(outcome.run.summary.authentication, {
      strategy: 'session',
      loginUrl: null,
      finalUrl: null,
      cookies: null,
      headers: 0,
    });
  });
});
