import * as crypto from 'node:crypto';
import * as http from 'node:http';
import { loadConfig } from '../config/app-config';
import { loadEnvironment } from '../config/load-env';
import { DatabaseService } from '../database/database.service';
import { createDbExplorerHandler, type QueryFn } from '../devtools/db-explorer';

const DEFAULT_PORT = 4099;
const HOST = '127.0.0.1';

/**
 * Temporary development tool: browse the Postgres tables in a browser.
 *
 *   pnpm --filter @luxray/api db:explore
 *
 * Prints a URL containing a random token that changes every run. The listener
 * is bound to 127.0.0.1, so it is not reachable from another machine. Read-only.
 */
async function main(): Promise<void> {
  loadEnvironment();
  const config = loadConfig();

  if (config.isProduction) {
    throw new Error('The database browser is a development tool; it refuses to run with NODE_ENV=production.');
  }

  const port = resolvePort(process.env.DEV_DB_PORT);
  const token = process.env.DEV_DB_TOKEN?.trim() || crypto.randomBytes(12).toString('base64url');

  const db = new DatabaseService(config);
  await db.ping();

  const query: QueryFn = (sql, params) => db.query(sql, params ?? []);
  const server = http.createServer((req, res) => {
    void createDbExplorerHandler({ query, token })(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, resolve);
  });

  console.log(`Database browser (read-only, dev only): http://${HOST}:${port}/?token=${token}`);
  console.log('Press Ctrl+C to stop.');

  const shutdown = (): void => {
    console.log('\nStopping database browser.');
    server.close(() => {
      void db.onModuleDestroy().finally(() => process.exit(0));
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function resolvePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_PORT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
    throw new Error(`DEV_DB_PORT must be an integer between 1024 and 65535 (received "${raw}").`);
  }
  return parsed;
}

main().catch((err: unknown) => {
  console.error(`Database browser failed: ${(err as Error).message}`);
  process.exit(1);
});
