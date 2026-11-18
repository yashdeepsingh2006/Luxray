import { UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { AgentEntity } from '../../agents/domain/agent.entity';
import { AgentTokenGuard, type RequestWithAgent } from '../../agents/agent-token.guard';
import type { AgentsService } from '../../agents/services/agents.service';
import { AgentTasksController } from '../controllers/agent-tasks.controller';
import type { ExplorationTasksService } from '../services/exploration-tasks.service';

const TOKEN = 'lux_agt_secret';

function makeAgent(): AgentEntity {
  return new AgentEntity({
    id: 'agent_1',
    workspaceId: 'ws_1',
    userId: 'usr_1',
    name: 'Laptop',
    platform: 'win32',
    arch: 'x64',
    version: '0.1.0',
    status: 'CONNECTED',
    tokenHash: 'hash',
    keyPrefix: 'lux_agt_test',
    registeredAt: Date.now(),
  });
}

function httpContext(headers: Record<string, string | string[] | undefined>): {
  context: ExecutionContext;
  request: RequestWithAgent;
} {
  const request: RequestWithAgent = { headers } as RequestWithAgent;
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { context, request };
}

describe('AgentTokenGuard', () => {
  it('rejects a request without a bearer token', async () => {
    const agents = { authenticateToken: jest.fn() };
    const guard = new AgentTokenGuard(agents as unknown as AgentsService);
    const { context } = httpContext({});

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(agents.authenticateToken).not.toHaveBeenCalled();
  });

  it('rejects an invalid token without echoing the reason', async () => {
    const agents = {
      authenticateToken: jest.fn().mockRejectedValue(new Error('no such token hash')),
    };
    const guard = new AgentTokenGuard(agents as unknown as AgentsService);
    const { context } = httpContext({ authorization: `Bearer ${TOKEN}` });

    await expect(guard.canActivate(context)).rejects.toThrow(
      /Invalid agent credentials\./,
    );
  });

  it('attaches the authenticated agent to the request', async () => {
    const agent = makeAgent();
    const agents = { authenticateToken: jest.fn().mockResolvedValue(agent) };
    const guard = new AgentTokenGuard(agents as unknown as AgentsService);
    const { context, request } = httpContext({ authorization: `Bearer ${TOKEN}` });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(agents.authenticateToken).toHaveBeenCalledWith(TOKEN);
    expect(request.agent).toBe(agent);
  });

  it('accepts a lowercase bearer scheme', async () => {
    const agents = { authenticateToken: jest.fn().mockResolvedValue(makeAgent()) };
    const guard = new AgentTokenGuard(agents as unknown as AgentsService);
    const { context } = httpContext({ authorization: `bearer ${TOKEN}` });

    await expect(guard.canActivate(context)).resolves.toBe(true);
  });
});

describe('AgentTasksController', () => {
  it('creates an EXPLORATION task for the calling agent', async () => {
    const agent = makeAgent();
    const created = { id: 'task_1', createdByAgentId: agent.id };
    const tasks = {
      createAndAssignForAgent: jest.fn().mockResolvedValue(created),
    };
    const controller = new AgentTasksController(
      tasks as unknown as ExplorationTasksService,
    );

    const result = await controller.explore(agent, {
      startUrl: 'https://example.com/docs',
      scope: { allowedDomains: ['example.com'], maxPages: 10, maxDepth: 2 },
    });

    expect(result).toEqual({ task: created });
    expect(tasks.createAndAssignForAgent).toHaveBeenCalledWith(agent, {
      startUrl: 'https://example.com/docs',
      jobType: 'EXPLORATION',
      name: undefined,
      scope: { allowedDomains: ['example.com'], maxPages: 10, maxDepth: 2 },
      maxAttempts: undefined,
    });
  });

  it('cannot name a different agent: the caller is the only assignee', async () => {
    const agent = makeAgent();
    const tasks = { createAndAssignForAgent: jest.fn().mockResolvedValue({ id: 'task_1' }) };
    const controller = new AgentTasksController(
      tasks as unknown as ExplorationTasksService,
    );

    // A hostile body asking for another agent is not part of the DTO; only the
    // authenticated agent reaches the service.
    await controller.explore(agent, {
      startUrl: 'https://example.com/',
      agentId: 'agent_other',
    } as never);

    expect(tasks.createAndAssignForAgent.mock.calls[0]?.[0]).toBe(agent);
  });
});
