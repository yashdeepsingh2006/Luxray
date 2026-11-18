import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  redactTransactions,
  writeRunArtifacts,
  type ExplorationRun,
} from '../dist/index.js';
import type { CapturedTransaction } from '@luxray/shared';

function transaction(overrides?: Partial<CapturedTransaction>): CapturedTransaction {
  return {
    id: 'tx-1',
    status: 'completed',
    request: {
      id: 'req-1',
      url: 'https://example.com/api/items',
      method: 'GET',
      headers: {
        authorization: 'Bearer super-secret-token',
        cookie: 'session=abc123',
        accept: 'application/json',
      },
      timestamp: 1_700_000_000_000,
    },
    response: {
      status: 200,
      statusText: 'OK',
      headers: {
        'set-cookie': 'session=abc123; HttpOnly',
        'content-type': 'application/json',
        'x-request-id': 'req-visible',
      },
      body: '{"items":[]}',
      bodyEncoding: 'utf-8',
      timestamp: 1_700_000_000_100,
    },
    timing: { startTime: 1_700_000_000_000, endTime: 1_700_000_000_100 },
    ...overrides,
  };
}

function run(): ExplorationRun {
  return {
    summary: {
      startUrl: 'https://example.com/',
      startedAt: 1,
      finishedAt: 2,
      durationMs: 1,
      pagesVisited: 1,
      pagesFailed: 0,
      duplicatePages: 0,
      transactionsCaptured: 1,
      linksDiscovered: 0,
      frontierRemaining: 0,
      limits: {
        maxPages: 1,
        maxDepth: 0,
        pageTimeoutMs: 1_000,
        settleTimeoutMs: 0,
        maxDurationMs: 1_000,
        checkpointEveryPages: 1,
      },
      artifactDir: '/tmp/run',
      truncatedByLimit: false,
    },
    pages: [],
    scope: { allowedDomains: ['example.com'], includeSubdomains: false },
  };
}

describe('artifact redaction', () => {
  it('strips credential-bearing headers by default', () => {
    const [redacted] = redactTransactions([transaction()]);
    assert.ok(redacted);

    assert.equal(redacted.request.headers['authorization'], '[redacted]');
    assert.equal(redacted.request.headers['cookie'], '[redacted]');
    assert.equal(redacted.request.headers['accept'], 'application/json');
    assert.equal(redacted.response?.headers['set-cookie'], '[redacted]');
    assert.equal(redacted.response?.headers['x-request-id'], 'req-visible');
  });

  it('keeps header values when the operator explicitly opts in', () => {
    const [verbatim] = redactTransactions([transaction()], { includeSecrets: true });
    assert.ok(verbatim);
    assert.equal(verbatim.request.headers['authorization'], 'Bearer super-secret-token');
  });

  it('drops response bodies once the size budget is spent and marks them', () => {
    const all = redactTransactions([transaction(), transaction({ id: 'tx-2' })], {
      bodyBudgetBytes: 12,
    });
    assert.equal(all.length, 2);

    // The first body fits the budget, the second does not.
    assert.equal(all[0]?.response?.body, '{"items":[]}');
    assert.equal(all[1]?.response?.bodyTruncated, true);
    assert.match(all[1]?.response?.body ?? '', /omitted/);
  });

  it('scrubs a known password from post data even when secrets are kept', () => {
    const secret = 'correct-horse-battery-staple';
    const [scrubbed] = redactTransactions(
      [
        transaction({
          request: {
            id: 'req-login',
            url: 'https://example.com/session',
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            postData: `username=ada&password=${secret}`,
            timestamp: 1_700_000_000_000,
          },
        }),
      ],
      { secrets: [secret], includeSecrets: true },
    );

    assert.ok(scrubbed);
    assert.ok(!JSON.stringify(scrubbed).includes(secret));
    assert.match(scrubbed.request.postData ?? '', /\[redacted\]/);
  });

  it('ignores secrets too short to scrub without damaging the artifact', () => {
    const [scrubbed] = redactTransactions(
      [
        transaction({
          request: {
            id: 'req-login',
            url: 'https://example.com/session',
            method: 'POST',
            headers: {},
            postData: 'a=1&b=2',
            timestamp: 1_700_000_000_000,
          },
        }),
      ],
      { secrets: ['a', ''] },
    );

    assert.equal(scrubbed?.request.postData, 'a=1&b=2');
  });

  it('writes the three artifact files with the redacted payload', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'luxray-artifacts-'));
    try {
      const paths = await writeRunArtifacts(dir, {
        run: run(),
        transactions: [transaction()],
      });

      const written = JSON.parse(await readFile(paths.transactionsFile, 'utf8')) as Array<{
        request: { headers: Record<string, string> };
      }>;
      assert.equal(written[0]?.request.headers['authorization'], '[redacted]');

      const summary = JSON.parse(await readFile(paths.runFile, 'utf8')) as {
        pagesVisited: number;
      };
      assert.equal(summary.pagesVisited, 1);

      const pages = JSON.parse(await readFile(paths.pagesFile, 'utf8')) as unknown[];
      assert.deepEqual(pages, []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
