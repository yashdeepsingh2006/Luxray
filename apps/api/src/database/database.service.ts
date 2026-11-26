import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { CONFIG, type AppConfig } from '../config/app-config';
import { MIGRATIONS } from './migrations';

/** Arbitrary but stable key for the migration advisory lock. */
const MIGRATION_LOCK_KEY = 728411;

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  private readonly pool: Pool;

  constructor(@Inject(CONFIG) config: AppConfig) {
    this.pool = new Pool({
      connectionString: config.databaseUrl,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 30_000,
    });

    // An idle client error must never crash the process silently.
    this.pool.on('error', (err) => {
      this.logger.error(`Unexpected PostgreSQL pool error: ${err.message}`);
    });
  }

  public query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<R>> {
    return this.pool.query<R>(text, params as unknown[]);
  }

  public async withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // The original error is the useful one.
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Applies pending migrations inside a single transaction guarded by an
   * advisory lock, so concurrent replicas cannot race each other.
   *
   * Fails loudly: a partially usable schema is worse than a refused start.
   */
  public async migrate(): Promise<void> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      // Transaction-scoped rather than session-scoped: connection poolers
      // (Neon, PgBouncer in transaction mode) may hand the next statement to a
      // different backend, so a session lock acquired outside the transaction
      // cannot be guaranteed to cover it. This lock is released by COMMIT or
      // ROLLBACK, whichever happens.
      await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY]);

      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          id         text   PRIMARY KEY,
          applied_at bigint NOT NULL
        )
      `);

      const applied = await client.query<{ id: string }>('SELECT id FROM schema_migrations');
      const appliedIds = new Set(applied.rows.map((row) => row.id));

      let count = 0;
      for (const migration of MIGRATIONS) {
        if (appliedIds.has(migration.id)) continue;
        this.logger.log(`Applying migration ${migration.id}...`);
        await client.query(migration.sql);
        await client.query('INSERT INTO schema_migrations (id, applied_at) VALUES ($1, $2)', [
          migration.id,
          Date.now(),
        ]);
        count += 1;
      }

      await client.query('COMMIT');
      this.logger.log(
        count === 0 ? 'Database schema is up to date.' : `Applied ${count} migration(s).`,
      );
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore: the migration error below is the actionable one.
      }
      throw new Error(`Database migration failed: ${(err as Error).message}`, { cause: err });
    } finally {
      client.release();
    }
  }

  public async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  public async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
