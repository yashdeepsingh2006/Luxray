import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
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

  it('serves the OpenAPI metadata and the raw documents', async () => {
    const { controller, service, agents } = build();
    const agent = new AgentEntity({
      id: 'agent_openapi',
      workspaceId: WORKSPACE,
      userId: USER,
      name: 'Agent',
      platform: 'linux',
      arch: 'x64',
      version: '0.1.0',
      status: 'CONNECTED',
      tokenHash: 'hash-openapi',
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

    // A task that has not completed has no specification to offer.
    await expect(controller.openApi(WORKSPACE, created.task.id)).resolves.toEqual({
      spec: null,
    });

    const assigned = await controller.assign(
      WORKSPACE,
      created.task.id,
      { agentId: agent.id },
      principal('member'),
    );
    const leaseId = assigned.task.leaseId!;
    await service.acknowledgeTask(WORKSPACE, agent.id, created.task.id, leaseId);

    const json = '{"openapi":"3.1.0","paths":{}}';
    const yaml = 'openapi: 3.1.0\npaths: {}\n';
    const report = {
      version: 1 as const,
      taskId: created.task.id,
      attempt: 1,
      outcome: 'completed' as const,
      startUrl: created.task.startUrl,
      startedAt: 1_000,
      finishedAt: 2_000,
      durationMs: 1_000,
      truncatedByLimit: false,
      limits: {
        maxPages: 25,
        maxDepth: 2,
        pageTimeoutMs: 20_000,
        settleTimeoutMs: 3_000,
        maxDurationMs: 480_000,
        checkpointEveryPages: 5,
      },
      totals: {
        pagesVisited: 1,
        pagesFailed: 0,
        duplicatePages: 0,
        authRequiredPages: 0,
        transactionsCaptured: 1,
        linksDiscovered: 0,
        frontierRemaining: 0,
      },
      authentication: null,
      pageCount: 1,
      pageDigest: `sha256:${'a'.repeat(64)}`,
      artifactDir: '/var/lib/luxray/artifacts/task',
    };
    const spec = {
      version: 1 as const,
      taskId: created.task.id,
      attempt: 1,
      summary: {
        version: '3.1.0' as const,
        endpointCount: 1,
        schemaCount: 0,
        relationshipCount: 0,
        sourceTransactions: 1,
        generatedAt: 1_700_000_000_000,
        jsonBytes: Buffer.byteLength(json, 'utf8'),
        yamlBytes: Buffer.byteLength(yaml, 'utf8'),
        omission: null,
      },
      json: {
        format: 'json' as const,
        contentType: 'application/json' as const,
        byteLength: Buffer.byteLength(json, 'utf8'),
        content: json,
      },
      yaml: {
        format: 'yaml' as const,
        contentType: 'application/yaml' as const,
        byteLength: Buffer.byteLength(yaml, 'utf8'),
        content: yaml,
      },
    };

    await service.reportAgentStatus(
      WORKSPACE,
      agent.id,
      created.task.id,
      leaseId,
      'COMPLETED',
      undefined,
      undefined,
      report,
      spec,
    );

    const metadata = await controller.openApi(WORKSPACE, created.task.id);
    expect(metadata.spec).toMatchObject({
      taskId: created.task.id,
      attempt: 1,
      summary: { endpointCount: 1, jsonBytes: spec.summary.jsonBytes },
    });

    const response = { setHeader: jest.fn() } as unknown as Parameters<
      ExplorationTasksController['openApiDocument']
    >[3];
    const content = await controller.openApiDocument(
      WORKSPACE,
      created.task.id,
      'json',
      response,
    );
    expect(content).toBe(json);
    expect(response.setHeader).toHaveBeenCalledWith(
      'Content-Type',
      'application/json; charset=utf-8',
    );
    expect(response.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      'attachment; filename="openapi.json"',
    );

    await expect(
      controller.openApiDocument(WORKSPACE, created.task.id, 'xml', response),
    ).rejects.toBeInstanceOf(BadRequestException);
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
