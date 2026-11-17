import { Module } from '@nestjs/common';
import { AGENT_REPOSITORY } from './domain/agent.repository';
import { PostgresAgentRepository } from './storage/postgres-agent.repository';
import { AgentCryptoService } from './services/agent-crypto.service';
import { AgentsService } from './services/agents.service';
import { AgentsWebSocketServer } from './gateway/agents-websocket.server';
import { AgentsController } from './controllers/agents.controller';
import { IdentityModule } from '../identity/identity.module';

@Module({
  imports: [IdentityModule],
  controllers: [AgentsController],
  providers: [
    AgentCryptoService,
    AgentsService,
    AgentsWebSocketServer,
    {
      provide: AGENT_REPOSITORY,
      useClass: PostgresAgentRepository,
    },
  ],
  exports: [AgentsService, AgentsWebSocketServer, AGENT_REPOSITORY],
})
export class AgentsModule {}
