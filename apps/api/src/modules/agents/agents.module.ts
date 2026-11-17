import { Module } from '@nestjs/common';
import { AGENT_REPOSITORY } from './domain/agent.repository';
import { FileAgentRepository } from './storage/file-agent.repository';
import { AgentCryptoService } from './services/agent-crypto.service';
import { AgentsService } from './services/agents.service';
import { AgentsWebSocketServer } from './gateway/agents-websocket.server';
import { AgentsController } from './controllers/agents.controller';

@Module({
  controllers: [AgentsController],
  providers: [
    AgentCryptoService,
    AgentsService,
    AgentsWebSocketServer,
    {
      provide: AGENT_REPOSITORY,
      useClass: FileAgentRepository,
    },
  ],
  exports: [AgentsService, AgentsWebSocketServer, AGENT_REPOSITORY],
})
export class AgentsModule {}
