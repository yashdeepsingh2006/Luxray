import * as crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Read-only, loopback-only viewer for the development database.
 *
 * This exists so tables can be inspected in a browser without installing a SQL
 * client. It is deliberately NOT part of the Nest application: it has its own
 * listener, it is started by hand (`pnpm --filter @luxray/api db:explore`), and
 * it disappears from the running system when the process exits. Nothing here is
 * reachable from the API on :4000.
 *
 * Invariants that make a raw table browser defensible:
 *   - binds to 127.0.0.1 only (never a routable interface),
 *   - requires a per-run random token supplied on the URL,
 *   - only ever issues SELECTs, against table names that exist right now,
 *   - caps result size and never returns password or agent token hashes,
 *   - escapes all cell content, so database text cannot inject markup.
 */

export const DEFAULT_ROW_LIMIT = 50;
export const MAX_ROW_LIMIT = 500;

/** Columns whose contents are never rendered, even in a development tool. */
const HIDDEN_COLUMNS = new Set(['password_hash', 'token_hash']);

export interface QueryResultLike {
  readonly rows: Array<Record<string, unknown>>;
  readonly rowCount: number | null;
}

export type QueryFn = (sql: string, params?: readonly unknown[]) => Promise<QueryResultLike>;

export interface TableSummary {
  readonly name: string;
  readonly rows: number | null;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Quotes a SQL identifier. Table names are additionally checked against the
 * live allowlist, so this is a second line of defence rather than the only one.
 */
export function quoteIdent(identifier: string): string {
  if (identifier.length === 0) throw new Error('empty identifier');
  if (identifier.includes('\u0000')) throw new Error('identifier contains a null byte');
  return `"${identifier.replace(/"/g, '""')}"`;
}

export function assertAllowedTable(table: string, allowed: readonly string[]): void {
  if (!allowed.includes(table)) {
    throw new Error(`unknown table "${table}"`);
  }
}

export function parseRowLimit(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw.trim() === '') return DEFAULT_ROW_LIMIT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_ROW_LIMIT;
  return Math.min(parsed, MAX_ROW_LIMIT);
}

export function isHiddenColumn(column: string): boolean {
  return HIDDEN_COLUMNS.has(column);
}

/** Constant-time comparison; length mismatch short-circuits without leaking content. */
export function isAuthorizedToken(provided: string | null, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** Human-readable cell text. Timestamps are stored as epoch milliseconds. */
export function formatCell(column: string, value: unknown): string {
  if (value === null || value === undefined) return '∅';
  if (isHiddenColumn(column)) return '••• hidden •••';

  if (column.endsWith('_at') && (typeof value === 'number' || /^\d+$/.test(String(value)))) {
    const millis = Number(value);
    if (Number.isFinite(millis)) {
      const iso = new Date(millis).toISOString().replace('T', ' ').replace('Z', ' UTC');
      return `${iso}  (${millis})`;
    }
  }

  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; padding: 24px; background: #09090b; color: #e4e4e7;
         font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  h1 { font-size: 15px; margin: 0 0 4px; letter-spacing: .04em; text-transform: uppercase; }
  .warn { color: #fbbf24; font-size: 11px; margin-bottom: 18px; }
  a { color: #34d399; text-decoration: none; }
  a:hover { text-decoration: underline; }
  table { border-collapse: collapse; width: 100%; margin-top: 12px; }
  th, td { border: 1px solid #27272a; padding: 6px 10px; text-align: left; vertical-align: top; }
  th { background: #18181b; color: #a1a1aa; font-weight: 600; position: sticky; top: 0; }
  td.nullish { color: #52525b; }
  nav { margin-bottom: 14px; display: flex; gap: 16px; flex-wrap: wrap; align-items: center; }
  .meta { color: #71717a; }
  .count { color: #a1a1aa; }
</style>
</head>
<body>
<h1>Luxray dev database</h1>
<p class="warn">Read-only, loopback-only, development only. Stop with Ctrl+C.</p>
${body}
</body>
</html>`;
}

export function renderIndex(tables: readonly TableSummary[], token: string): string {
  const rows = tables
    .map(
      (table) => `<tr>
      <td><a href="/table?name=${encodeURIComponent(table.name)}&amp;token=${encodeURIComponent(token)}">${escapeHtml(table.name)}</a></td>
      <td class="count">${table.rows === null ? '?' : table.rows}</td>
    </tr>`,
    )
    .join('\n');

  return layout(
    'Luxray dev database',
    `<nav><span class="meta">${tables.length} table(s) in schema "public"</span></nav>
    <table><thead><tr><th>table</th><th>rows</th></tr></thead><tbody>${rows}</tbody></table>`,
  );
}

export interface TablePageOptions {
  readonly name: string;
  readonly columns: readonly string[];
  readonly rows: readonly Record<string, unknown>[];
  readonly total: number | null;
  readonly limit: number;
  readonly token: string;
}

export function renderTable(options: TablePageOptions): string {
  const { name, columns, rows, total, limit, token } = options;

  const head = columns.map((column) => `<th>${escapeHtml(column)}</th>`).join('');

  const body =
    rows.length === 0
      ? `<tr><td colspan="${Math.max(columns.length, 1)}" class="nullish">no rows</td></tr>`
      : rows
          .map((row) => {
            const cells = columns
              .map((column) => {
                const value = row[column];
                const text = formatCell(column, value);
                const css = value === null || value === undefined ? ' class="nullish"' : '';
                return `<td${css}>${escapeHtml(text)}</td>`;
              })
              .join('');
            return `<tr>${cells}</tr>`;
          })
          .join('\n');

  const limitLinks = [25, 50, 100, MAX_ROW_LIMIT]
    .map((n) => {
      const href = `/table?name=${encodeURIComponent(name)}&amp;limit=${n}&amp;token=${encodeURIComponent(token)}`;
      return n === limit ? `<strong>${n}</strong>` : `<a href="${href}">${n}</a>`;
    })
    .join(' · ');

  return layout(
    `${name} · Luxray dev database`,
    `<nav>
      <a href="/?token=${encodeURIComponent(token)}">← tables</a>
      <a href="/table?name=${encodeURIComponent(name)}&amp;format=json&amp;limit=${limit}&amp;token=${encodeURIComponent(token)}">json</a>
      <span class="meta">showing ${rows.length} of ${total === null ? '?' : total}</span>
      <span class="meta">limit: ${limitLinks}</span>
    </nav>
    <table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`,
  );
}

function send(
  res: ServerResponse,
  status: number,
  contentType: string,
  body: string,
): void {
  res.writeHead(status, {
    'content-type': contentType,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'content-security-policy':
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  res.end(body);
}

async function listTables(query: QueryFn): Promise<TableSummary[]> {
  const result = await query(
    `SELECT table_name AS name
       FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ORDER BY table_name`,
  );

  const tables: TableSummary[] = [];
  for (const row of result.rows) {
    const name = String(row.name);
    const count = await query(`SELECT count(*)::int AS count FROM ${quoteIdent(name)}`);
    const raw = count.rows[0]?.count;
    tables.push({ name, rows: typeof raw === 'number' ? raw : null });
  }
  return tables;
}

async function columnNames(query: QueryFn, table: string): Promise<string[]> {
  const result = await query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1
      ORDER BY ordinal_position`,
    [table],
  );
  return result.rows.map((row) => String(row.column_name));
}

/**
 * Builds the request handler. The token is required on every request, including
 * the index, so a stray link or an accidental port scan yields nothing.
 */
export function createDbExplorerHandler(options: {
  query: QueryFn;
  token: string;
}): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { query, token } = options;

  return async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const provided = url.searchParams.get('token') ?? req.headers['x-dev-token'];

      if (!isAuthorizedToken(typeof provided === 'string' ? provided : null, token)) {
        send(res, 401, 'text/plain; charset=utf-8', 'unauthorized: this endpoint needs ?token=<the token printed at startup>\n');
        return;
      }

      if (req.method !== 'GET') {
        send(res, 405, 'text/plain; charset=utf-8', 'read-only: only GET is supported\n');
        return;
      }

      if (url.pathname === '/' || url.pathname === '') {
        const tables = await listTables(query);
        send(res, 200, 'text/html; charset=utf-8', renderIndex(tables, token));
        return;
      }

      if (url.pathname === '/table') {
        const name = url.searchParams.get('name') ?? '';
        const allowed = (await listTables(query)).map((table) => table.name);
        assertAllowedTable(name, allowed);

        const limit = parseRowLimit(url.searchParams.get('limit'));
        const columns = await columnNames(query, name);
        const result = await query(`SELECT * FROM ${quoteIdent(name)} LIMIT ${limit}`);
        const count = await query(`SELECT count(*)::int AS count FROM ${quoteIdent(name)}`);
        const raw = count.rows[0]?.count;
        const total = typeof raw === 'number' ? raw : null;

        if (url.searchParams.get('format') === 'json') {
          const rows = result.rows.map((row) => {
            const copy: Record<string, unknown> = {};
            for (const column of columns) {
              copy[column] = isHiddenColumn(column) ? null : row[column];
            }
            return copy;
          });
          send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ table: name, total, rows }, null, 2));
          return;
        }

        send(
          res,
          200,
          'text/html; charset=utf-8',
          renderTable({ name, columns, rows: result.rows, total, limit, token }),
        );
        return;
      }

      send(res, 404, 'text/plain; charset=utf-8', 'not found: try / or /table?name=<table>\n');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      send(res, 400, 'text/plain; charset=utf-8', `bad request: ${message}\n`);
    }
  };
}
