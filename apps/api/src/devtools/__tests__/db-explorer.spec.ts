import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  MAX_ROW_LIMIT,
  assertAllowedTable,
  createDbExplorerHandler,
  escapeHtml,
  formatCell,
  isAuthorizedToken,
  isHiddenColumn,
  parseRowLimit,
  quoteIdent,
  renderIndex,
  renderTable,
  type QueryFn,
} from '../db-explorer';

const TOKEN = 'test-token';

const TABLES = [{ name: 'agents' }, { name: 'users' }];

/** Minimal stand-ins for the Node request/response pair. */
function fakeRequest(options: { url: string; method?: string; headers?: Record<string, string> }) {
  return {
    method: options.method ?? 'GET',
    url: options.url,
    headers: options.headers ?? {},
  } as unknown as IncomingMessage;
}

function fakeResponse() {
  const state = { status: 0, headers: {} as Record<string, string>, body: '' };
  const res = {
    writeHead(status: number, headers: Record<string, string>) {
      state.status = status;
      state.headers = headers;
      return res;
    },
    end(body?: string) {
      state.body = body ?? '';
    },
  };
  return { res: res as unknown as ServerResponse, state };
}

const query: QueryFn = async (sql, params) => {
  if (sql.includes('information_schema.tables')) return { rows: TABLES, rowCount: 2 };
  if (sql.includes('information_schema.columns')) {
    if (params?.[0] !== 'users') throw new Error(`column query must be parameterised, got ${String(params?.[0])}`);
    return { rows: [{ column_name: 'id' }, { column_name: 'email' }, { column_name: 'password_hash' }], rowCount: 3 };
  }
  if (sql.includes('count(*)')) return { rows: [{ count: 1 }], rowCount: 1 };
  if (sql.includes('SELECT * FROM')) {
    return {
      rows: [{ id: 'usr_1', email: 'demo@luxray.local', password_hash: 'scrypt$secret' }],
      rowCount: 1,
    };
  }
  throw new Error(`unexpected SQL: ${sql}`);
};

describe('db-explorer helpers', () => {
  it('escapes HTML metacharacters', () => {
    expect(escapeHtml(`<script>"x"&'y'</script>`)).toBe(
      '&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/script&gt;',
    );
  });

  it('quotes identifiers and doubles embedded quotes', () => {
    expect(quoteIdent('users')).toBe('"users"');
    expect(quoteIdent('weird"name')).toBe('"weird""name"');
    expect(() => quoteIdent('')).toThrow();
    expect(() => quoteIdent('bad\u0000name')).toThrow();
  });

  it('rejects tables outside the live allowlist, including injection attempts', () => {
    expect(() => assertAllowedTable('users', ['users'])).not.toThrow();
    expect(() => assertAllowedTable('pg_shadow', ['users'])).toThrow();
    expect(() => assertAllowedTable('users"; DROP TABLE users; --', ['users'])).toThrow();
  });

  it('clamps the row limit', () => {
    expect(parseRowLimit(undefined)).toBe(50);
    expect(parseRowLimit('')).toBe(50);
    expect(parseRowLimit('0')).toBe(50);
    expect(parseRowLimit('-5')).toBe(50);
    expect(parseRowLimit('abc')).toBe(50);
    expect(parseRowLimit('100')).toBe(100);
    expect(parseRowLimit('99999')).toBe(MAX_ROW_LIMIT);
  });

  it('compares tokens without accepting a prefix or empty value', () => {
    expect(isAuthorizedToken('test-token', TOKEN)).toBe(true);
    expect(isAuthorizedToken('test-toke', TOKEN)).toBe(false);
    expect(isAuthorizedToken('test-tokenx', TOKEN)).toBe(false);
    expect(isAuthorizedToken('', TOKEN)).toBe(false);
    expect(isAuthorizedToken(null, TOKEN)).toBe(false);
  });

  it('hides secret columns and renders epoch timestamps', () => {
    expect(isHiddenColumn('password_hash')).toBe(true);
    expect(isHiddenColumn('email')).toBe(false);
    expect(formatCell('password_hash', 'scrypt$abc')).toBe('••• hidden •••');
    expect(formatCell('last_heartbeat_at', null)).toBe('∅');
    expect(formatCell('created_at', 1_763_370_000_000)).toContain('2025-11-17');
    expect(formatCell('metadata', { a: 1 })).toBe('{"a":1}');
  });
});

describe('db-explorer rendering', () => {
  it('escapes table names in the index', () => {
    const html = renderIndex([{ name: '<img src=x>', rows: 3 }], TOKEN);
    expect(html).toContain('&lt;img src=x&gt;');
    expect(html).not.toContain('<img src=x>');
  });

  it('escapes cell content and never prints a password hash', () => {
    const html = renderTable({
      name: 'users',
      columns: ['id', 'email', 'password_hash'],
      rows: [{ id: '1', email: '<script>alert(1)</script>', password_hash: 'scrypt$secret' }],
      total: 1,
      limit: 50,
      token: TOKEN,
    });
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('scrypt$secret');
    expect(html).toContain('••• hidden •••');
  });
});

describe('db-explorer handler', () => {
  const handler = createDbExplorerHandler({ query, token: TOKEN });

  it('rejects a missing or wrong token', async () => {
    for (const url of ['/', '/?token=wrong', '/table?name=users']) {
      const { res, state } = fakeResponse();
      await handler(fakeRequest({ url }), res);
      expect(state.status).toBe(401);
      expect(state.body).not.toContain('users');
    }
  });

  it('lists tables', async () => {
    const { res, state } = fakeResponse();
    await handler(fakeRequest({ url: `/?token=${TOKEN}` }), res);
    expect(state.status).toBe(200);
    expect(state.body).toContain('agents');
    expect(state.body).toContain('users');
    expect(state.headers['content-security-policy']).toContain("default-src 'none'");
  });

  it('renders a table without secrets', async () => {
    const { res, state } = fakeResponse();
    await handler(fakeRequest({ url: `/table?name=users&token=${TOKEN}` }), res);
    expect(state.status).toBe(200);
    expect(state.body).toContain('demo@luxray.local');
    expect(state.body).not.toContain('scrypt$secret');
  });

  it('returns JSON with secret columns nulled', async () => {
    const { res, state } = fakeResponse();
    await handler(fakeRequest({ url: `/table?name=users&format=json&token=${TOKEN}` }), res);
    expect(state.status).toBe(200);
    const payload = JSON.parse(state.body) as { rows: Array<Record<string, unknown>> };
    expect(payload.rows[0]?.password_hash).toBeNull();
    expect(payload.rows[0]?.email).toBe('demo@luxray.local');
  });

  it('rejects unknown tables and non-GET methods', async () => {
    const unknown = fakeResponse();
    await handler(fakeRequest({ url: `/table?name=pg_shadow&token=${TOKEN}` }), unknown.res);
    expect(unknown.state.status).toBe(400);

    const post = fakeResponse();
    await handler(fakeRequest({ url: `/?token=${TOKEN}`, method: 'POST' }), post.res);
    expect(post.state.status).toBe(405);
  });
});
