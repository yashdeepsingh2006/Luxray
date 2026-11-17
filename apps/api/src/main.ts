import { ValidationPipe, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { CONFIG, type AppConfig } from './config/app-config';
import { loadEnvironment } from './config/load-env';
import { DatabaseService } from './database/database.service';
import { AgentsWebSocketServer } from './modules/agents/gateway/agents-websocket.server';

async function bootstrap(): Promise<void> {
  // Must run before any module factory reads configuration.
  loadEnvironment();

  const logger = new Logger('Bootstrap');

  const app = await NestFactory.create(AppModule, { bufferLogs: false });
  const config = app.get<AppConfig>(CONFIG);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: false,
    }),
  );

  app.enableCors({
    origin: config.corsOrigins.includes('*') ? true : [...config.corsOrigins],
    credentials: true,
    // Idempotency-Key is part of the dashboard's task-creation contract, so it
    // must survive the browser's CORS preflight.
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key'],
    methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
  });

  app.enableShutdownHooks();

  // Fail closed: never serve traffic against an unknown or partial schema.
  const database = app.get(DatabaseService);
  await database.migrate();
  await database.ping();

  await app.init();
  await app.listen(config.httpPort);
  logger.log(`HTTP API listening on http://localhost:${config.httpPort}`);

  const gateway = app.get(AgentsWebSocketServer);
  await gateway.listen(config.wsPort, config.wsHost, config.wsPath);
}

bootstrap().catch((err: unknown) => {
  const logger = new Logger('Bootstrap');
  logger.error(`Fatal startup error: ${(err as Error).message}`);
  if (err instanceof Error && err.stack) logger.error(err.stack);
  process.exit(1);
});
