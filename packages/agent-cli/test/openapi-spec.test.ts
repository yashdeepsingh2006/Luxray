import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CapturedTransaction, HttpMethod } from '@luxray/shared';
import {
  applyOpenApiTransportBudget,
  generateOpenApiSpec,
  isExportableApiTransaction,
  writeOpenApiArtifacts,
} from '../dist/execution/openapi-spec.js';

/**
 * Specification generation is deterministic and traffic-derived: the same
 * captured requests must always serialize to the same document, and everything
 * that is not API traffic must be excluded before the pipeline sees it.
 */

const NOW = 1_700_000_000_000;

function transaction(options: {
  readonly id: string;
  readonly url: string;
  readonly method?: HttpMethod;
  readonly status?: number;
  readonly resourceType?: string;
  readonly mimeType?: string;
  readonly body?: string;
  readonly startTime?: number;
  readonly completed?: boolean;
  readonly isRedirect?: boolean;
}): CapturedTransaction {
  const startTime = options.startTime ?? NOW;
  return {
    id: options.id,
    status: options.completed === false ? 'pending' : 'completed',
    request: {
      id: options.id,
      url: options.url,
      method: options.method ?? 'GET',
      headers: {},
      timestamp: startTime,
    },
    response:
      options.status === undefined
        ? undefined
        : {
            status: options.status,
            statusText: options.status === 200 ? 'OK' : 'Error',
            headers: options.mimeType ? { 'content-type': options.mimeType } : {},
            mimeType: options.mimeType,
            body: options.body ?? null,
            timestamp: startTime + 5,
          },
    timing: { startTime, durationMs: 5 },
    resourceType: options.resourceType,
    ...(options.isRedirect ? { isRedirect: true } : {}),
  };
}

const USERS = transaction({
  id: 'tx-users',
  url: 'https://api.site.invalid/v1/users',
  status: 200,
  resourceType: 'xhr',
  mimeType: 'application/json',
  body: JSON.stringify({ users: [{ id: 'u_1', name: 'Ada' }] }),
});

const USER = transaction({
  id: 'tx-user',
  url: 'https://api.site.invalid/v1/users/42',
  status: 200,
  resourceType: 'fetch',
  mimeType: 'application/json',
  body: JSON.stringify({ id: 'u_1', name: 'Ada', email: 'ada@site.invalid' }),
  startTime: NOW + 1,
});

describe('isExportableApiTransaction', () => {
  it('keeps completed XHR and fetch requests', () => {
    assert.equal(isExportableApiTransaction(USERS), true);
    assert.equal(isExportableApiTransaction(USER), true);
  });

  it('keeps a JSON document navigation, which is how an API-first host answers', () => {
    const jsonDocument = transaction({
      id: 'tx-json-document',
      url: 'https://api.site.invalid/',
      status: 200,
      resourceType: 'document',
      mimeType: 'application/json; charset=utf-8',
      body: JSON.stringify({ users_url: 'https://api.site.invalid/v1/users' }),
    });
    const htmlDocument = transaction({
      id: 'tx-html-document',
      url: 'https://api.site.invalid/',
      status: 200,
      resourceType: 'document',
      mimeType: 'text/html; charset=utf-8',
    });
    const jsonScript = transaction({
      id: 'tx-json-script',
      url: 'https://api.site.invalid/config.json',
      status: 200,
      resourceType: 'script',
      mimeType: 'application/json',
    });

    assert.equal(isExportableApiTransaction(jsonDocument), true);
    assert.equal(isExportableApiTransaction(htmlDocument), false);
    assert.equal(isExportableApiTransaction(jsonScript), false);
  });

  it('drops assets, preflight, redirects and incomplete requests', () => {
    const cases = [
      transaction({
        id: 'tx-image',
        url: 'https://api.site.invalid/logo.png',
        status: 200,
        resourceType: 'image',
        mimeType: 'image/png',
      }),
      transaction({
        id: 'tx-options',
        url: 'https://api.site.invalid/v1/users',
        method: 'OPTIONS',
        status: 204,
        resourceType: 'xhr',
      }),
      transaction({
        id: 'tx-redirect',
        url: 'https://api.site.invalid/v1/users',
        method: 'GET',
        status: 301,
        resourceType: 'xhr',
        isRedirect: true,
      }),
      transaction({
        id: 'tx-pending',
        url: 'https://api.site.invalid/v1/users',
        status: 200,
        resourceType: 'xhr',
        completed: false,
      }),
      transaction({
        id: 'tx-document',
        url: 'https://site.invalid/',
        status: 200,
        resourceType: 'document',
        mimeType: 'text/html',
      }),
    ];

    for (const entry of cases) {
      assert.equal(isExportableApiTransaction(entry), false, entry.id);
    }
  });
});

describe('generateOpenApiSpec', () => {
  it('returns null when the crawl observed no API traffic', () => {
    const spec = generateOpenApiSpec({
      taskId: 'task_1',
      attempt: 1,
      startUrl: 'https://site.invalid/',
      title: 'Explore site.invalid',
      transactions: [
        transaction({
          id: 'tx-doc',
          url: 'https://site.invalid/',
          status: 200,
          resourceType: 'document',
          mimeType: 'text/html',
        }),
      ],
      now: () => NOW,
    });

    assert.equal(spec, null);
  });

  it('documents an API reached only by direct navigation', () => {
    const spec = generateOpenApiSpec({
      taskId: 'task_api',
      attempt: 1,
      startUrl: 'https://api.site.invalid/',
      title: 'Explore api.site.invalid',
      transactions: [
        transaction({
          id: 'tx-api-root',
          url: 'https://api.site.invalid/',
          status: 200,
          resourceType: 'document',
          mimeType: 'application/json',
          body: JSON.stringify({ users_url: 'https://api.site.invalid/v1/users' }),
        }),
        transaction({
          id: 'tx-api-users',
          url: 'https://api.site.invalid/v1/users',
          status: 401,
          resourceType: 'document',
          mimeType: 'application/json',
          body: JSON.stringify({ message: 'Requires authentication', status: '401' }),
          startTime: NOW + 1,
        }),
      ],
      now: () => NOW,
    });

    assert.ok(spec);
    assert.equal(spec.summary.sourceTransactions, 2);
    assert.ok(spec.json);

    const document = JSON.parse(spec.json.content) as {
      paths: Record<string, Record<string, { responses?: Record<string, unknown> }>>;
    };
    assert.ok(document.paths['/'], 'the index is documented');
    const users = document.paths['/v1/users']?.get;
    assert.ok(users, 'a 401 endpoint is still an operation');
    assert.ok(users.responses?.['401'], 'the observed 401 is recorded rather than dropped');
  });

  it('serializes both formats from the captured requests', () => {
    const spec = generateOpenApiSpec({
      taskId: 'task_1',
      attempt: 2,
      startUrl: 'https://site.invalid/',
      title: 'Explore site.invalid',
      transactions: [USERS, USER],
      now: () => NOW,
    });

    assert.ok(spec);
    assert.equal(spec.version, 1);
    assert.equal(spec.taskId, 'task_1');
    assert.equal(spec.attempt, 2);
    assert.equal(spec.summary.version, '3.1.0');
    assert.equal(spec.summary.endpointCount, 2);
    assert.equal(spec.summary.sourceTransactions, 2);
    assert.equal(spec.summary.generatedAt, NOW);
    assert.equal(spec.summary.omission, null);

    assert.ok(spec.json);
    assert.ok(spec.yaml);
    assert.equal(spec.json.format, 'json');
    assert.equal(spec.json.contentType, 'application/json');
    assert.equal(spec.yaml.format, 'yaml');
    assert.equal(spec.yaml.contentType, 'application/yaml');
    assert.equal(spec.json.byteLength, Buffer.byteLength(spec.json.content, 'utf8'));
    assert.equal(spec.yaml.byteLength, Buffer.byteLength(spec.yaml.content, 'utf8'));

    const document = JSON.parse(spec.json.content) as {
      openapi: string;
      paths: Record<string, Record<string, unknown>>;
      'x-luxray-generated-at': number;
    };
    assert.equal(document.openapi, '3.1.0');
    assert.equal(document['x-luxray-generated-at'], NOW);
    assert.ok(document.paths['/v1/users'], 'users path is documented');
    assert.ok(document.paths['/v1/users']?.get, 'GET operation is documented');
    assert.ok(
      Object.keys(document.paths).some(
        (path) => path.startsWith('/v1/users/') && path.includes('{'),
      ),
      'the numeric id becomes a path parameter',
    );

    assert.match(spec.yaml.content, /^openapi:\s*3\.1\.0$/m);
    assert.match(spec.yaml.content, /^paths:/m);
  });

  it('is deterministic regardless of capture order', () => {
    const input = [USERS, USER];
    const forward = generateOpenApiSpec({
      taskId: 'task_1',
      attempt: 1,
      startUrl: 'https://site.invalid/',
      title: 'Explore site.invalid',
      transactions: input,
      now: () => NOW,
    });
    const reversed = generateOpenApiSpec({
      taskId: 'task_1',
      attempt: 1,
      startUrl: 'https://site.invalid/',
      title: 'Explore site.invalid',
      transactions: [...input].reverse(),
      now: () => NOW,
    });

    assert.ok(forward?.json);
    assert.ok(reversed?.json);
    assert.equal(forward.json.content, reversed.json.content);
    assert.equal(forward.yaml?.content, reversed.yaml?.content);
  });

  it('counts the same transaction once when it is replayed', () => {
    const spec = generateOpenApiSpec({
      taskId: 'task_1',
      attempt: 1,
      startUrl: 'https://site.invalid/',
      title: 'Explore site.invalid',
      transactions: [USERS, USERS],
      now: () => NOW,
    });

    assert.ok(spec);
    assert.equal(spec.summary.sourceTransactions, 1);
  });
});

describe('applyOpenApiTransportBudget', () => {
  const spec = generateOpenApiSpec({
    taskId: 'task_1',
    attempt: 1,
    startUrl: 'https://site.invalid/',
    title: 'Explore site.invalid',
    transactions: [USERS, USER],
    now: () => NOW,
  });

  it('keeps both documents when they fit', () => {
    assert.ok(spec);
    const sized = applyOpenApiTransportBudget(spec, 10_000_000);
    assert.equal(sized.summary.omission, null);
    assert.ok(sized.json);
    assert.ok(sized.yaml);
  });

  it('omits both documents whole rather than truncating one', () => {
    assert.ok(spec);
    const omitted = applyOpenApiTransportBudget(spec, 1);

    assert.equal(omitted.json, null);
    assert.equal(omitted.yaml, null);
    assert.deepEqual(omitted.summary.omission, {
      reason: 'too-large',
      limitBytes: 1,
      byteLength: spec.summary.jsonBytes + spec.summary.yamlBytes,
    });
    // Sizes are still reported, so the operator knows what is on disk.
    assert.equal(omitted.summary.jsonBytes, spec.summary.jsonBytes);
    assert.equal(omitted.summary.yamlBytes, spec.summary.yamlBytes);
  });
});

describe('writeOpenApiArtifacts', () => {
  it('writes both serializations next to the crawl artifacts', async () => {
    const spec = generateOpenApiSpec({
      taskId: 'task_1',
      attempt: 1,
      startUrl: 'https://site.invalid/',
      title: 'Explore site.invalid',
      transactions: [USERS, USER],
      now: () => NOW,
    });
    assert.ok(spec);

    const directory = await mkdtemp(join(tmpdir(), 'luxray-openapi-'));
    try {
      const paths = await writeOpenApiArtifacts(directory, spec);
      assert.equal(await readFile(paths.jsonPath, 'utf8'), spec.json?.content);
      assert.equal(await readFile(paths.yamlPath, 'utf8'), spec.yaml?.content);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
