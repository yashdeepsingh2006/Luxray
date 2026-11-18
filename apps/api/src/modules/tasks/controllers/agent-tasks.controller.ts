import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import type { ExplorationJobType, ExplorationTask } from '@luxray/shared';
import { AgentTokenGuard } from '../../agents/agent-token.guard';
import { CurrentAgent } from '../../agents/current-agent.decorator';
import type { AgentEntity } from '../../agents/domain/agent.entity';
import { CreateTaskBodyDto } from '../dto/create-task.dto';
import { ExplorationTasksService } from '../services/exploration-tasks.service';

/**
 * Agent-authenticated task creation.
 *
 * The terminal-first workflow is `luxray-agent explore <url>`: the local agent
 * asks the control plane for a task and gets it back already leased to itself.
 * No user session exists on that machine, so the agent token is the identity and
 * the task records the agent as its origin.
 *
 * Deliberately narrow: an agent can only create work for itself, in its own
 * workspace, and cannot name a different agent.
 */
@Controller(['v1/agent/tasks', 'api/v1/agent/tasks'])
@UseGuards(AgentTokenGuard)
export class AgentTasksController {
  constructor(private readonly tasks: ExplorationTasksService) {}

  @Post('explore')
  @HttpCode(HttpStatus.CREATED)
  public async explore(
    @CurrentAgent() agent: AgentEntity,
    @Body() body: CreateTaskBodyDto,
  ): Promise<{ task: ExplorationTask }> {
    const task = await this.tasks.createAndAssignForAgent(agent, {
      startUrl: body.startUrl,
      jobType: (body.jobType as ExplorationJobType | undefined) ?? 'EXPLORATION',
      name: body.name,
      scope: body.scope,
      maxAttempts: body.maxAttempts,
    });
    return { task };
  }
}
