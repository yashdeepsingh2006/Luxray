import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { AgentsWebSocketServer } from './modules/agents/gateway/agents-websocket.server';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableCors({ origin: '*' });

  const wsServer = app.get(AgentsWebSocketServer);
  const httpServer = app.getHttpServer();
  wsServer.attachToServer(httpServer, '/v1/agent/socket');

  const port = process.env.PORT ?? 3001;
  await app.listen(port);
}
bootstrap();
