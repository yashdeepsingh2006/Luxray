import 'reflect-metadata';
import type { WorkspaceRole } from '@luxray/shared';
import { AgentEntity } from '../../agents/domain/agent.entity';
import { InMemoryAgentRepository } from '../../agents/storage/in-memory-agent.repository';
import type { AuthenticatedPrincipal } from '../../identity/domain';
import { MIN_ROLE_KEY } from '../../identity/min-role.decorator';
import { testConfig } from '../../../test-support/test-config';
import { ExplorationTasksController } from '../controllers/exploration-tasks.controller';
import { ExplorationTasksService } from '../services/exploration-tasks.service';
import { InMemoryTaskRepository } from '../storage/in-memory-task.repository';

const WORKSPACE = 'ws_alpha';
const OTHER_WORKSPACE = 'ws_victim';
const USER = 'usr_alpha';

function principal(role: WorkspaceRole = 'owner'): AuthenticatedPrincipal {
  return { id: USER, email: 'alpha@example.com', workspaceId: WORKSPACE, role };
}

function build() {
  const repository = new InMemoryTaskRepository();
  const agents = new InMemoryAgentRepository();
  const service = new ExplorationTasksService(
    repository,
    agents,
    testConfig({ taskLeaseTtlSeconds: 300 }),
  );
  const controller = new ExplorationTasksController(service);
  return { repository, agents, service, controller };
}

function minRoleOf(handler: (...args: never[]) => unknown): WorkspaceRole | undefined {
  return Reflect.getMetadata(MIN_ROLE_KEY, handler);
}

describe('ExplorationTasksController', () => {
  it('creates into the path workspace and attributes the task to the token subject', async () => {
    const { controller } = build();

    const response = await controller.create(
      WORKSPACE,
      {
        startUrl: 'https://example.com/',
        name: 'Docs',
        scope: { maxDepth: 2 },
        maxAttempts: 2,
      },
      principal('member'),
      undefined,
    );

    expect(response.task.workspaceId).toBe(WORKSPACE);
    expect(response.task.createdByUserId).toBe(USER);
    expect(response.task.name).toBe('Docs');
    expect(response.task.scope).toMatchObject({ maxDepth: 2 });
    expect(response.task.maxAttempts).toBe(2);
  });

  it('replays the same Idempotency-Key through the HTTP boundary', async () => {
    const { controller } = build();
    const body = { startUrl: 'https://example.com/' };

    const first = await controller.create(WORKSPACE, body, principal('member'), 'key-1');
    const second = await controller.create(WORKSPACE, body, principal('member'), 'key-1');

    expect(second.task.id).toBe(first.task.id);
  });

  it('lists with a numeric limit and returns an opaque cursor', async () => {
    const { controller } = build();
    for (let index = 0; index < 3; index += 1) {
      await controller.create(
        WORKSPACE,
        { startUrl: `https://example.com/${index}` },
        principal('member'),
        `task-${index}`,
      );
      await new Promise((resolve) => setTimeout(resolve, 2));
    }

    const first = await controller.list(WORKSPACE, { limit: '2' });
    expect(first.tasks).toHaveLength(2);
    expect(first.nextCursor).toEqual(expect.any(String));

    const second = await controller.list(WORKSPACE, {
      limit: '2',
      cursor: first.nextCursor ?? undefined,
    });
    expect(second.tasks).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.tasks, ...second.tasks].map((task) => task.id)).size).toBe(3);
  });

  it('returns the detail with its event history', async () => {
    const { controller } = build();
    const created = await controller.create(
      WORKSPACE,
      { startUrl: 'https://example.com/' },
      principal('member'),
      undefined,
    );

    const detail = await controller.getOne(WORKSPACE, created.task.id);
    expect(detail.task.id).toBe(created.task.id);
    expect(detail.events.map((event) => event.type)).toContain('CREATED');
  });

  it('returns null for a task that completed without a report', async () => {
    const { controller } = build();
    const created = await controller.create(
      WORKSPACE,
      { startUrl: 'https://example.com/' },
      principal('member'),
      undefined,
    );

    await expect(controller.report(WORKSPACE, created.task.id)).resolves.toEqual({
      report: null,
    });
  });

  it('assigns, reports progress, and cancels through the controller', async () => {
    const { controller, agents } = build();
    const agent = new AgentEntity({
      id: 'agent_1',
      workspaceId: WORKSPACE,
      userId: USER,
      name: 'Agent',
      platform: 'linux',
      arch: 'x64',
      version: '0.1.0',
      status: 'CONNECTED',
      tokenHash: 'hash-1',
      keyPrefix: 'lux_agt_test',
      registeredAt: Date.now(),
    });
    await agents.create(agent);

    const created = await controller.create(
      WORKSPACE,
      { startUrl: 'https://example.com/' },
      principal('member'),
      undefined,
    );

    const assigned = await controller.assign(
      WORKSPACE,
      created.task.id,
      { agentId: agent.id },
      principal('member'),
    );
    expect(assigned.task.explorationStatus).toBe('INITIALIZING');
    const leaseId = assigned.task.leaseId;
    expect(leaseId).toEqual(expect.any(String));

    const running = await controller.reportStatus(
      WORKSPACE,
      created.task.id,
      { status: 'RUNNING', leaseId: leaseId ?? undefined },
      principal('member'),
    );
    expect(running.task.explorationStatus).toBe('RUNNING');

    const cancelled = await controller.cancel(
      WORKSPACE,
      created.task.id,
      principal('member'),
    );
    expect(cancelled.task.explorationStatus).toBe('CANCELLED');
  });

  it('moves processing status without touching the exploration', async () => {
    const { controller, agents } = build();
    const agent = new AgentEntity({
      id: 'agent_2',
      workspaceId: WORKSPACE,
      userId: USER,
      name: 'Agent',
      platform: 'linux',
      arch: 'x64',
      version: '0.1.0',
      status: 'DISCONNECTED',
      tokenHash: 'hash-2',
      keyPrefix: 'lux_agt_test',
      registeredAt: Date.now(),
    });
    await agents.create(agent);

    const created = await controller.create(
      WORKSPACE,
      { startUrl: 'https://example.com/' },
      principal('member'),
      undefined,
    );
    const assigned = await controller.assign(
      WORKSPACE,
      created.task.id,
      { agentId: agent.id },
      principal('member'),
    );
    await controller.reportStatus(
      WORKSPACE,
      created.task.id,
      { status: 'RUNNING', leaseId: assigned.task.leaseId ?? undefined },
      principal('member'),
    );
    await controller.reportStatus(
      WORKSPACE,
      created.task.id,
      { status: 'COMPLETED', leaseId: assigned.task.leaseId ?? undefined },
      principal('member'),
    );

    const queued = await controller.updateProcessingStatus(
      WORKSPACE,
      created.task.id,
      { status: 'QUEUED' },
      principal('admin'),
    );
    expect(queued.task.processingStatus).toBe('QUEUED');
    expect(queued.task.explorationStatus).toBe('COMPLETED');
  });

  it('exposes mutations at member level and pipeline/checkpoint writes at admin level', () => {
    const prototype = ExplorationTasksController.prototype;
    expect(minRoleOf(prototype.create)).toBe('member');
    expect(minRoleOf(prototype.cancel)).toBe('member');
    expect(minRoleOf(prototype.pause)).toBe('member');
    expect(minRoleOf(prototype.resume)).toBe('member');
    expect(minRoleOf(prototype.retry)).toBe('member');
    expect(minRoleOf(prototype.assign)).toBe('member');
    expect(minRoleOf(prototype.renewLease)).toBe('member');
    expect(minRoleOf(prototype.reportStatus)).toBe('member');

    expect(minRoleOf(prototype.recordCheckpoint)).toBe('admin');
    expect(minRoleOf(prototype.updateProcessingStatus)).toBe('admin');

    // Reads fall back to the guard's default ('viewer').
    expect(minRoleOf(prototype.list)).toBeUndefined();
    expect(minRoleOf(prototype.getOne)).toBeUndefined();
    expect(minRoleOf(prototype.events)).toBeUndefined();
    expect(minRoleOf(prototype.checkpoints)).toBeUndefined();
  });
});
