import { loadConfig } from '../config/app-config';
import { loadEnvironment } from '../config/load-env';
import { DatabaseService } from '../database/database.service';

/**
 * Applies pending migrations without starting the HTTP or WebSocket servers.
 * The API also migrates at boot; this task exists for deploy pipelines and for
 * inspecting a database before rolling out a new build.
 */
async function main(): Promise<void> {
  loadEnvironment();
  const config = loadConfig();
  const db = new DatabaseService(config);

  try {
    await db.migrate();
    await db.ping();
    console.log('Database is reachable and the schema is up to date.');
  } finally {
    await db.onModuleDestroy();
  }
}

main().catch((err: unknown) => {
  console.error(`Migration failed: ${(err as Error).message}`);
  process.exit(1);
});
