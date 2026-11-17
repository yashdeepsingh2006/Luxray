import { Module } from '@nestjs/common';
import { AgentsModule } from '../agents/agents.module';
import { IdentityModule } from '../identity/identity.module';
import { ExplorationTasksController } from './controllers/exploration-tasks.controller';
import { TASK_REPOSITORY } from './domain/task.repository';
import { AgentTaskDispatcher } from './gateway/agent-task.dispatcher';
import { ExplorationTasksService } from './services/exploration-tasks.service';
import { PostgresTaskRepository } from './storage/postgres-task.repository';

@Module({
  imports: [IdentityModule, AgentsModule],
  controllers: [ExplorationTasksController],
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
