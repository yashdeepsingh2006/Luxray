import { Module } from '@nestjs/common';
import { AgentsModule } from '../agents/agents.module';
import { IdentityModule } from '../identity/identity.module';
import { StreamingModule } from '../streaming/streaming.module';
import { AgentTasksController } from './controllers/agent-tasks.controller';
import { ExplorationTasksController } from './controllers/exploration-tasks.controller';
import { TASK_REPOSITORY } from './domain/task.repository';
import { AgentTaskDispatcher } from './gateway/agent-task.dispatcher';
import { ExplorationTasksService } from './services/exploration-tasks.service';
import { PostgresTaskRepository } from './storage/postgres-task.repository';

@Module({
  imports: [IdentityModule, AgentsModule, StreamingModule],
  controllers: [ExplorationTasksController, AgentTasksController],
  providers: [
    ExplorationTasksService,
    AgentTaskDispatcher,
    {
      provide: TASK_REPOSITORY,
      useClass: PostgresTaskRepository,
    },
  ],
  exports: [ExplorationTasksService, AgentTaskDispatcher, TASK_REPOSITORY],
})
export class TasksModule {}
