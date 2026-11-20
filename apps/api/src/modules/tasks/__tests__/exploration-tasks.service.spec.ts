import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { CrawlPageResult, ExplorationReport } from '@luxray/shared';
import { AgentEntity } from '../../agents/domain/agent.entity';
import { InMemoryAgentRepository } from '../../agents/storage/in-memory-agent.repository';
import { testConfig } from '../../../test-support/test-config';
import { ExplorationTasksService, type CreateTaskOptions } from '../services/exploration-tasks.service';
import { InMemoryTaskRepository } from '../storage/in-memory-task.repository';

const WS = 'ws_1';
const OTHER_WS = 'ws_2';
const USER = 'usr_1';
const TTL_SECONDS = 300;

function build(overrides: Parameters<typeof testConfig>[0] = {}) {
  const repository = new InMemoryTaskRepository();
  const agents = new InMemoryAgentRepository();
  const config = testConfig({ taskLeaseTtlSeconds: TTL_SECONDS, ...overrides });
  const service = new ExplorationTasksService(repository, agents, config);
  return { repository, agents, service, config };
}

async function seedAgent(
  agents: InMemoryAgentRepository,
  workspaceId = WS,
  overrides: Partial<ConstructorParameters<typeof AgentEntity>[0]> = {},
): Promise<AgentEntity> {
  const agent = new AgentEntity({
    id: `agent_${Math.random().toString(36).slice(2, 12)}`,
    workspaceId,
    userId: USER,
    name: 'Test Agent',
    platform: 'linux',
    arch: 'x64',
    version: '0.1.0',
    status: 'CONNECTED',
    tokenHash: Math.random().toString(36).slice(2),
    keyPrefix: 'lux_agt_test',
    registeredAt: Date.now(),
    ...overrides,
  });
  await agents.create(agent);
  return agent;
}

function create(service: ExplorationTasksService, options: Partial<CreateTaskOptions> = {}) {
  return service.createTask(WS, USER, {
    startUrl: 'https://example.com/docs',
    ...options,
  });
}

async function assignFresh(service: ExplorationTasksService, agents: InMemoryAgentRepository) {
  const agent = await seedAgent(agents);
  const task = await create(service);
  const assigned = await service.assignTask(WS, USER, task.id, agent.id);
  return { agent, task, assigned };
}

describe('ExplorationTasksService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  /* -------------------------------------------------------------------- */
  /* Creation                                                              */
  /* -------------------------------------------------------------------- */

  describe('createTask', () => {
    it('creates a queued task with normalized input and a CREATED event', async () => {
      const { service, repository } = build();

      const task = await service.createTask(WS, USER, {
        startUrl: 'https://Example.com/docs#installation',
      });

      expect(task.id).toMatch(/^task_[0-9a-f-]{36}$/);
      expect(task.workspaceId).toBe(WS);
      expect(task.createdByUserId).toBe(USER);
      expect(task.startUrl).toBe('https://example.com/docs');
      expect(task.name).toBe('example.com/docs');
      expect(task.scope).toEqual({
        allowedDomains: ['example.com'],
        maxDepth: 3,
        maxPages: 1000,
        includeSubdomains: false,
      });
      expect(task.explorationStatus).toBe('QUEUED');
      expect(task.processingStatus).toBe('NOT_STARTED');
      expect(task.attempts).toBe(0);
      expect(task.maxAttempts).toBe(3);
      expect(task.assignedAgentId).toBeNull();
      expect(task.leaseId).toBeNull();

      const events = await repository.listEvents(WS, task.id, 10);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: 'CREATED',
        fromStatus: null,
        toStatus: 'QUEUED',
        actorUserId: USER,
      });
    });

    it('accepts an explicit name and crawl scope', async () => {
      const { service } = build();

      const task = await create(service, {
        name: '  Docs crawl  ',
        scope: {
          allowedDomains: ['B.example.com', 'a.example.com', 'a.example.com'],
          maxDepth: 5,
          maxPages: 250,
          includeSubdomains: true,
        },
      });

      expect(task.name).toBe('Docs crawl');
      expect(task.scope).toEqual({
        allowedDomains: ['a.example.com', 'b.example.com'],
        maxDepth: 5,
        maxPages: 250,
        includeSubdomains: true,
      });
    });

    it.each([
      ['relative path', '/docs'],
      ['non-http scheme', 'ftp://example.com/file'],
      ['javascript scheme', 'javascript:alert(1)'],
      ['embedded credentials', 'https://user:secret@example.com/'],
    ])('rejects a %s start URL', async (_label, startUrl) => {
      const { service } = build();
      await expect(create(service, { startUrl })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a start URL over the length cap', async () => {
      const { service } = build();
      await expect(
        create(service, { startUrl: `https://example.com/${'a'.repeat(2100)}` }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects unknown or malformed scope fields instead of ignoring them', async () => {
      const { service } = build();

      await expect(
        create(service, { scope: { maxDepth: 0 } }),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        create(service, { scope: { maxpages: 10 } as never }),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        create(service, { scope: { allowedDomains: ['https://example.com'] } }),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        create(service, { scope: { includeSubdomains: 'yes' } as never }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects an out-of-range retry budget', async () => {
      const { service } = build();
      for (const maxAttempts of [0, 11, 2.5]) {
        await expect(create(service, { maxAttempts })).rejects.toBeInstanceOf(
          BadRequestException,
        );
      }
    });

    it('replays an Idempotency-Key without duplicating the task', async () => {
      const { service, repository } = build();

      const first = await create(service, { idempotencyKey: 'create-1' });
      const second = await create(service, { idempotencyKey: 'create-1' });

      expect(second.id).toBe(first.id);
      expect(await repository.list({ workspaceId: WS, limit: 10 })).toMatchObject({
        tasks: [expect.objectContaining({ id: first.id })],
      });
      const events = await repository.listEvents(WS, first.id, 10);
      expect(events.filter((event) => event.type === 'CREATED')).toHaveLength(1);
    });

    it('scopes idempotency keys to the workspace', async () => {
      const { service } = build();

      const mine = await create(service, { idempotencyKey: 'shared-key' });
      const theirs = await service.createTask(OTHER_WS, USER, {
        startUrl: 'https://example.com/docs',
        idempotencyKey: 'shared-key',
      });

      expect(theirs.id).not.toBe(mine.id);
      expect(theirs.workspaceId).toBe(OTHER_WS);
    });

    it('rejects reusing a key with a different task definition', async () => {
      const { service } = build();
      await create(service, { idempotencyKey: 'create-2' });

      await expect(
        create(service, {
          idempotencyKey: 'create-2',
          startUrl: 'https://example.com/other',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects a malformed Idempotency-Key', async () => {
      const { service } = build();
      await expect(
        create(service, { idempotencyKey: 'bad key\nwith newline' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  /* -------------------------------------------------------------------- */
  /* Reads                                                                 */
  /* -------------------------------------------------------------------- */

  describe('listTasks', () => {
    it('paginates newest first with an opaque cursor and no duplicates', async () => {
      const { service } = build();
      const ids: string[] = [];
      for (let index = 0; index < 3; index += 1) {
        const task = await create(service, {
          name: `Task ${index}`,
          startUrl: `https://example.com/page-${index}`,
        });
        ids.push(task.id);
        await new Promise((resolve) => setTimeout(resolve, 2));
      }

      const firstPage = await service.listTasks(WS, { limit: 2 });
      expect(firstPage.tasks.map((task) => task.id)).toEqual([ids[2], ids[1]]);
      expect(firstPage.nextCursor).toEqual(expect.any(String));

      const secondPage = await service.listTasks(WS, {
        limit: 2,
        cursor: firstPage.nextCursor,
      });
      expect(secondPage.tasks.map((task) => task.id)).toEqual([ids[0]]);
      expect(secondPage.nextCursor).toBeNull();
    });

    it('filters by status and by assigned agent', async () => {
      const { service, agents } = build();
      const queued = await create(service, { name: 'Queued' });
      const { agent, assigned } = await assignFresh(service, agents);

      expect((await service.listTasks(WS, { status: 'queued' })).tasks.map((t) => t.id)).toEqual([
        queued.id,
      ]);
      expect((await service.listTasks(WS, { agentId: agent.id })).tasks.map((t) => t.id)).toEqual([
        assigned.id,
      ]);
      expect(await service.listTasks(WS, { status: 'RUNNING' })).toMatchObject({ tasks: [] });
    });

    it('rejects an unknown status filter and a corrupt cursor', async () => {
      const { service } = build();
      await expect(service.listTasks(WS, { status: 'EXPLODING' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(service.listTasks(WS, { cursor: 'not-a-cursor' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(service.listTasks(WS, { limit: 0 })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('never returns another workspace’s task', async () => {
      const { service } = build();
      const mine = await create(service);
      const theirs = await service.createTask(OTHER_WS, USER, {
        startUrl: 'https://other.example.com/',
      });

      expect((await service.listTasks(WS, {})).tasks.map((task) => task.id)).toEqual([mine.id]);
      await expect(service.getTaskDetail(WS, theirs.id)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(
        service.cancelTask(WS, USER, theirs.id),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  /* -------------------------------------------------------------------- */
  /* Cancellation, pause/resume, retry                                     */
  /* -------------------------------------------------------------------- */

  describe('cancelTask', () => {
    it('cancels a queued task and records the event', async () => {
      const { service, repository } = build();
      const task = await create(service);

      const cancelled = await service.cancelTask(WS, USER, task.id);

      expect(cancelled.explorationStatus).toBe('CANCELLED');
      expect(cancelled.cancelledAt).toBeGreaterThan(0);
      const events = await repository.listEvents(WS, task.id, 10);
      expect(events[0]).toMatchObject({
        type: 'CANCELLED',
        fromStatus: 'QUEUED',
        toStatus: 'CANCELLED',
        actorUserId: USER,
      });
    });

    it('is idempotent and does not append a second event', async () => {
      const { service, repository } = build();
      const task = await create(service);

      await service.cancelTask(WS, USER, task.id);
      const again = await service.cancelTask(WS, USER, task.id);

      expect(again.explorationStatus).toBe('CANCELLED');
      const events = await repository.listEvents(WS, task.id, 10);
      expect(events.filter((event) => event.type === 'CANCELLED')).toHaveLength(1);
    });

    it('releases the lease and fences out the previous agent', async () => {
      const { service, agents } = build();
      const { task, assigned } = await assignFresh(service, agents);

      const cancelled = await service.cancelTask(WS, USER, task.id);
      expect(cancelled.leaseId).toBeNull();
      expect(cancelled.assignedAgentId).toBeNull();

      // The old lease token no longer renews or checkpoints.
      await expect(
        service.renewTaskLease(WS, task.id, assigned.leaseId!),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('pause and resume', () => {
    it('pauses a running task, releases the lease, and resumes to QUEUED', async () => {
      const { service, agents } = build();
      const { agent, task } = await assignFresh(service, agents);

      const paused = await service.pauseTask(WS, USER, task.id);
      expect(paused.explorationStatus).toBe('PAUSED');
      expect(paused.leaseId).toBeNull();
      expect(paused.leaseExpiresAt).toBeNull();
      // The agent stays visible as history for the operator.
      expect(paused.assignedAgentId).toBe(agent.id);
      expect(paused.pausedAt).toBeGreaterThan(0);

      const resumed = await service.resumeTask(WS, USER, task.id);
      expect(resumed.explorationStatus).toBe('QUEUED');
      expect(resumed.assignedAgentId).toBeNull();
      expect(resumed.pausedAt).toBeNull();
    });

    it('treats a repeated pause or resume as a no-op', async () => {
      const { service, agents } = build();
      const { task } = await assignFresh(service, agents);

      await service.pauseTask(WS, USER, task.id);
      expect((await service.pauseTask(WS, USER, task.id)).explorationStatus).toBe('PAUSED');

      await service.resumeTask(WS, USER, task.id);
      expect((await service.resumeTask(WS, USER, task.id)).explorationStatus).toBe('QUEUED');
    });

    it('refuses to resume a task that was never paused', async () => {
      const { service, agents } = build();
      const task = await create(service);
      // QUEUED is a valid resume no-op.
      expect((await service.resumeTask(WS, USER, task.id)).explorationStatus).toBe('QUEUED');

      const running = await assignFresh(service, agents);
      await expect(
        service.resumeTask(WS, USER, running.task.id),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuses to pause a completed task', async () => {
      const { service, agents } = build();
      const { task, assigned } = await assignFresh(service, agents);
      await service.reportStatus(WS, USER, task.id, {
        status: 'RUNNING',
        leaseId: assigned.leaseId,
      });
      await service.reportStatus(WS, USER, task.id, {
        status: 'COMPLETED',
        leaseId: assigned.leaseId,
      });

      await expect(service.pauseTask(WS, USER, task.id)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  /* -------------------------------------------------------------------- */
  /* Assignment and leases                                                 */
  /* -------------------------------------------------------------------- */

  describe('assignTask', () => {
    it('issues a lease and consumes one attempt', async () => {
      const { service, agents } = build();
      const agent = await seedAgent(agents);
      const task = await create(service);
      const before = Date.now();

      const assigned = await service.assignTask(WS, USER, task.id, agent.id);

      expect(assigned.explorationStatus).toBe('INITIALIZING');
      expect(assigned.assignedAgentId).toBe(agent.id);
      expect(assigned.leaseId).toMatch(/^lease_/);
      expect(assigned.leaseExpiresAt).toBeGreaterThanOrEqual(
        before + TTL_SECONDS * 1000,
      );
      expect(assigned.attempts).toBe(1);
      expect(assigned.startedAt).toBeGreaterThan(0);
    });

    it('fails when the task is not queued', async () => {
      const { service, agents } = build();
      const { task, agent } = await assignFresh(service, agents);

      await expect(
        service.assignTask(WS, USER, task.id, agent.id),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuses a revoked agent and an agent from another workspace', async () => {
      const { service, agents } = build();
      const task = await create(service);
      const revoked = await seedAgent(agents, WS, { status: 'REVOKED' });
      const foreign = await seedAgent(agents, OTHER_WS);

      await expect(
        service.assignTask(WS, USER, task.id, revoked.id),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        service.assignTask(WS, USER, task.id, foreign.id),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('does not assign past the retry budget', async () => {
      const { service, agents } = build();
      const agent = await seedAgent(agents);
      const task = await create(service, { maxAttempts: 1 });

      const assigned = await service.assignTask(WS, USER, task.id, agent.id);
      await service.reportStatus(WS, USER, task.id, {
        status: 'FAILED',
        error: 'navigation crashed',
        leaseId: assigned.leaseId,
      });

      await expect(
        service.retryTask(WS, USER, task.id),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        service.assignTask(WS, USER, task.id, agent.id),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('renewTaskLease', () => {
    it('extends a current lease', async () => {
      const { service, agents } = build();
      const { task, assigned } = await assignFresh(service, agents);

      const renewed = await service.renewTaskLease(WS, task.id, assigned.leaseId!);

      expect(renewed.leaseExpiresAt).toBeGreaterThanOrEqual(assigned.leaseExpiresAt!);
      expect(renewed.assignedAgentId).toBe(assigned.assignedAgentId);
    });

    it('rejects a stale or missing token and an expired lease', async () => {
      const { service, agents } = build();
      const { task, assigned } = await assignFresh(service, agents);

      await expect(
        service.renewTaskLease(WS, task.id, 'lease_someone_else'),
      ).rejects.toBeInstanceOf(ConflictException);

      const task2 = await create(service);
      await expect(
        service.renewTaskLease(WS, task2.id, 'lease_anything'),
      ).rejects.toBeInstanceOf(ConflictException);

      jest
        .spyOn(Date, 'now')
        .mockReturnValue(assigned.leaseExpiresAt! + 1);
      await expect(
        service.renewTaskLease(WS, task.id, assigned.leaseId!),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('sweepExpiredLeases', () => {
    it('returns an expired lease to the queue and clears the binding', async () => {
      const { service, agents, repository } = build();
      const { task, assigned } = await assignFresh(service, agents);

      const reclaimed = await service.sweepExpiredLeases(assigned.leaseExpiresAt! + 1);
      expect(reclaimed).toBe(1);

      const detail = await service.getTaskDetail(WS, task.id);
      expect(detail.task.explorationStatus).toBe('QUEUED');
      expect(detail.task.leaseId).toBeNull();
      expect(detail.task.assignedAgentId).toBeNull();
      expect(detail.events[0]).toMatchObject({
        type: 'LEASE_EXPIRED',
        toStatus: 'QUEUED',
      });

      // A second sweep has nothing left to do.
      expect(await service.sweepExpiredLeases(assigned.leaseExpiresAt! + 1)).toBe(0);
      expect(await repository.list({ workspaceId: WS, limit: 10 })).toMatchObject({
        tasks: [expect.objectContaining({ attempts: 1 })],
      });
    });

    it('fails the task when the retry budget is already spent', async () => {
      const { service, agents } = build();
      const agent = await seedAgent(agents);
      const task = await create(service, { maxAttempts: 1 });
      const assigned = await service.assignTask(WS, USER, task.id, agent.id);

      expect(await service.sweepExpiredLeases(assigned.leaseExpiresAt! + 1)).toBe(1);

      const detail = await service.getTaskDetail(WS, task.id);
      expect(detail.task.explorationStatus).toBe('FAILED');
      expect(detail.task.lastError).toContain('1/1');
      expect(detail.task.leaseId).toBeNull();
    });

    it('does not steal a lease that was renewed in the meantime', async () => {
      const { service, agents } = build();
      const { task, assigned } = await assignFresh(service, agents);
      const originalExpiry = assigned.leaseExpiresAt!;

      // Renew before the original expiry, as a live agent would. Moving the
      // clock makes the extension observable regardless of scheduler timing.
      jest.spyOn(Date, 'now').mockReturnValue(originalExpiry - 1000);
      await service.renewTaskLease(WS, task.id, assigned.leaseId!);

      expect(await service.sweepExpiredLeases(originalExpiry + 1)).toBe(0);
      const detail = await service.getTaskDetail(WS, task.id);
      expect(detail.task.explorationStatus).toBe('INITIALIZING');
    });
  });

  /* -------------------------------------------------------------------- */
  /* Execution reports                                                     */
  /* -------------------------------------------------------------------- */

  describe('reportStatus', () => {
    it('walks INITIALIZING to RUNNING to COMPLETED and releases the lease', async () => {
      const { service, agents } = build();
      const { task, assigned } = await assignFresh(service, agents);

      const running = await service.reportStatus(WS, USER, task.id, {
        status: 'RUNNING',
        leaseId: assigned.leaseId,
      });
      expect(running.explorationStatus).toBe('RUNNING');
      expect(running.leaseId).toBe(assigned.leaseId);

      const waiting = await service.reportStatus(WS, USER, task.id, {
        status: 'WAITING_FOR_AUTHENTICATION',
        leaseId: assigned.leaseId,
      });
      expect(waiting.explorationStatus).toBe('WAITING_FOR_AUTHENTICATION');

      const resumed = await service.reportStatus(WS, USER, task.id, {
        status: 'RUNNING',
        leaseId: assigned.leaseId,
      });
      expect(resumed.explorationStatus).toBe('RUNNING');

      const completed = await service.reportStatus(WS, USER, task.id, {
        status: 'COMPLETED',
        leaseId: assigned.leaseId,
      });
      expect(completed.explorationStatus).toBe('COMPLETED');
      expect(completed.leaseId).toBeNull();
      expect(completed.completedAt).toBeGreaterThan(0);
    });

    it('requires the current lease token while leased', async () => {
      const { service, agents } = build();
      const { task } = await assignFresh(service, agents);

      await expect(
        service.reportStatus(WS, USER, task.id, { status: 'RUNNING' }),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        service.reportStatus(WS, USER, task.id, {
          status: 'RUNNING',
          leaseId: 'lease_superseded',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('requires a reason for FAILED and rejects control-plane statuses', async () => {
      const { service, agents } = build();
      const { task, assigned } = await assignFresh(service, agents);

      await expect(
        service.reportStatus(WS, USER, task.id, {
          status: 'FAILED',
          leaseId: assigned.leaseId,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.reportStatus(WS, USER, task.id, {
          status: 'PAUSED' as never,
          leaseId: assigned.leaseId,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      const failed = await service.reportStatus(WS, USER, task.id, {
        status: 'FAILED',
        error: '  Authentication wall blocked the crawl  ',
        leaseId: assigned.leaseId,
      });
      expect(failed.lastError).toBe('Authentication wall blocked the crawl');
      expect(failed.leaseId).toBeNull();
    });

    it('ignores a repeated report of the same status', async () => {
      const { service, agents, repository } = build();
      const { task, assigned } = await assignFresh(service, agents);

      await service.reportStatus(WS, USER, task.id, {
        status: 'RUNNING',
        leaseId: assigned.leaseId,
      });
      const again = await service.reportStatus(WS, USER, task.id, {
        status: 'RUNNING',
        leaseId: assigned.leaseId,
      });
      expect(again.explorationStatus).toBe('RUNNING');

      const statusEvents = (await repository.listEvents(WS, task.id, 10)).filter(
        (event) => event.type === 'STATUS_CHANGED',
      );
      expect(statusEvents).toHaveLength(1);
    });

    it('rejects an illegal jump such as INITIALIZING to COMPLETED', async () => {
      const { service, agents } = build();
      const { task, assigned } = await assignFresh(service, agents);

      await expect(
        service.reportStatus(WS, USER, task.id, {
          status: 'COMPLETED',
          leaseId: assigned.leaseId,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  /* -------------------------------------------------------------------- */
  /* Checkpoints                                                           */
  /* -------------------------------------------------------------------- */

  describe('checkpoints', () => {
    it('appends monotonically ordered checkpoints under a matching lease', async () => {
      const { service, agents } = build();
      const { task, assigned } = await assignFresh(service, agents);
      await service.reportStatus(WS, USER, task.id, {
        status: 'RUNNING',
        leaseId: assigned.leaseId,
      });

      const first = await service.recordCheckpoint(WS, USER, task.id, {
        label: 'frontier',
        state: { visited: ['https://example.com/docs'] },
        leaseId: assigned.leaseId,
      });
      const second = await service.recordCheckpoint(WS, USER, task.id, {
        label: 'frontier',
        state: { visited: ['https://example.com/docs', 'https://example.com/api'] },
        leaseId: assigned.leaseId,
      });

      expect([first.sequence, second.sequence]).toEqual([1, 2]);

      const all = await service.listTaskCheckpoints(WS, task.id);
      expect(all.map((checkpoint) => checkpoint.sequence)).toEqual([2, 1]);

      const detail = await service.getTaskDetail(WS, task.id);
      expect(detail.task.lastCheckpointAt).toBeGreaterThan(0);
    });

    it('fences out a superseded agent', async () => {
      const { service, agents } = build();
      const { task } = await assignFresh(service, agents);

      await expect(
        service.recordCheckpoint(WS, USER, task.id, {
          label: 'frontier',
          state: { visited: [] },
          leaseId: 'lease_stale',
        }),
      ).rejects.toBeInstanceOf(ConflictException);

      await expect(
        service.recordCheckpoint(WS, USER, task.id, {
          label: 'frontier',
          state: { visited: [] },
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects checkpoints for a terminal task', async () => {
      const { service, agents } = build();
      const { task, assigned } = await assignFresh(service, agents);
      await service.reportStatus(WS, USER, task.id, {
        status: 'RUNNING',
        leaseId: assigned.leaseId,
      });
      await service.reportStatus(WS, USER, task.id, {
        status: 'COMPLETED',
        leaseId: assigned.leaseId,
      });

      await expect(
        service.recordCheckpoint(WS, USER, task.id, {
          label: 'late',
          state: { visited: [] },
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('validates labels, state shape, and size', async () => {
      const { service, agents } = build();
      const { task, assigned } = await assignFresh(service, agents);

      await expect(
        service.recordCheckpoint(WS, USER, task.id, {
          label: '',
          state: {},
          leaseId: assigned.leaseId,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.recordCheckpoint(WS, USER, task.id, {
          label: 'bad',
          state: [] as never,
          leaseId: assigned.leaseId,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.recordCheckpoint(WS, USER, task.id, {
          label: 'huge',
          state: { blob: 'x'.repeat(300 * 1024) },
          leaseId: assigned.leaseId,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('allows a checkpoint on a paused task without a lease token', async () => {
      const { service, agents } = build();
      const { task } = await assignFresh(service, agents);
      await service.pauseTask(WS, USER, task.id);

      const checkpoint = await service.recordCheckpoint(WS, USER, task.id, {
        label: 'paused-state',
        state: { frontierSize: 12 },
      });
      expect(checkpoint.sequence).toBe(1);
    });
  });

  /* -------------------------------------------------------------------- */
  /* Processing is independent of exploration                              */
  /* -------------------------------------------------------------------- */

  describe('processing status', () => {
    it('requires a completed exploration before processing starts', async () => {
      const { service } = build();
      const task = await create(service);

      await expect(
        service.updateProcessingStatus(WS, USER, task.id, 'QUEUED'),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('retries a failed pipeline without re-queuing the exploration', async () => {
      const { service, agents } = build();
      const { task, assigned } = await assignFresh(service, agents);
      await service.reportStatus(WS, USER, task.id, {
        status: 'RUNNING',
        leaseId: assigned.leaseId,
      });
      await service.reportStatus(WS, USER, task.id, {
        status: 'COMPLETED',
        leaseId: assigned.leaseId,
      });

      const queued = await service.updateProcessingStatus(WS, USER, task.id, 'QUEUED');
      expect(queued.processingStatus).toBe('QUEUED');
      expect(queued.explorationStatus).toBe('COMPLETED');

      await service.updateProcessingStatus(WS, USER, task.id, 'PROCESSING');
      await service.updateProcessingStatus(WS, USER, task.id, 'FAILED');
      const retried = await service.updateProcessingStatus(WS, USER, task.id, 'QUEUED');

      // This is the property Milestone 2 exists to guarantee.
      expect(retried.explorationStatus).toBe('COMPLETED');
      expect(retried.processingStatus).toBe('QUEUED');
    });

    it('rejects an invalid processing transition or unknown status', async () => {
      const { service, agents } = build();
      const { task, assigned } = await assignFresh(service, agents);
      await service.reportStatus(WS, USER, task.id, {
        status: 'RUNNING',
        leaseId: assigned.leaseId,
      });
      await service.reportStatus(WS, USER, task.id, {
        status: 'COMPLETED',
        leaseId: assigned.leaseId,
      });

      await expect(
        service.updateProcessingStatus(WS, USER, task.id, 'PROCESSING'),
      ).rejects.toBeInstanceOf(ConflictException);

      await expect(
        service.updateProcessingStatus(WS, USER, task.id, 'DONE' as never),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});

describe('ExplorationTasksService agent execution channel', () => {
  it('creates a TEST job without a URL and rejects an EXPLORATION job without one', async () => {
    const { service } = build();

    const testJob = await service.createTask(WS, USER, { jobType: 'TEST' });
    expect(testJob.jobType).toBe('TEST');
    expect(testJob.startUrl).toBe('https://test-job.luxray.invalid/');

    await expect(
      service.createTask(WS, USER, { jobType: 'EXPLORATION' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('acknowledges a lease once, moves to RUNNING, and stops offering it', async () => {
    const { service, agents, repository } = build();
    const { agent, assigned } = await assignFresh(service, agents);
    const leaseId = assigned.leaseId;
    expect(leaseId).not.toBeNull();

    expect(await service.listPendingAssignments(WS, agent.id)).toHaveLength(1);

    const acked = await service.acknowledgeTask(WS, agent.id, assigned.id, leaseId!);
    expect(acked.explorationStatus).toBe('RUNNING');
    expect(acked.acknowledgedAt).not.toBeNull();

    const replayed = await service.acknowledgeTask(WS, agent.id, assigned.id, leaseId!);
    expect(replayed.explorationStatus).toBe('RUNNING');

    const events = await repository.listEvents(WS, assigned.id, 20);
    expect(events.filter((event) => event.type === 'ACKNOWLEDGED')).toHaveLength(1);
    expect(await service.listPendingAssignments(WS, agent.id)).toHaveLength(0);
  });

  it('stores progress and extends the lease in the same update', async () => {
    const { service, agents, repository } = build();
    const { agent, assigned } = await assignFresh(service, agents);
    const acked = await service.acknowledgeTask(WS, agent.id, assigned.id, assigned.leaseId!);

    const progress = await service.reportAgentProgress(
      WS,
      agent.id,
      assigned.id,
      assigned.leaseId!,
      { percent: 42, message: 'halfway' },
    );

    expect(progress.progress).toEqual({
      percent: 42,
      message: 'halfway',
      updatedAt: expect.any(Number),
    });
    expect(progress.leaseExpiresAt).toBeGreaterThanOrEqual(acked.leaseExpiresAt!);
    expect(progress.acknowledgedAt).not.toBeNull();

    const events = await repository.listEvents(WS, assigned.id, 20);
    expect(events.filter((event) => event.type === 'PROGRESS_REPORTED')).toHaveLength(1);
  });

  it('rejects progress or acknowledgement from a stale lease or another agent', async () => {
    const { service, agents } = build();
    const { agent, assigned } = await assignFresh(service, agents);
    const otherAgent = await seedAgent(agents, WS);

    await expect(
      service.acknowledgeTask(WS, otherAgent.id, assigned.id, assigned.leaseId!),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      service.acknowledgeTask(WS, agent.id, assigned.id, 'lease_forged'),
    ).rejects.toBeInstanceOf(ConflictException);

    await service.acknowledgeTask(WS, agent.id, assigned.id, assigned.leaseId!);

    await expect(
      service.reportAgentProgress(WS, agent.id, assigned.id, 'lease_forged', {
        percent: 10,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      service.reportAgentProgress(WS, agent.id, assigned.id, assigned.leaseId!, {
        percent: 101,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('completes and fails only through the owning lease', async () => {
    const { service, agents } = build();
    const { agent, assigned } = await assignFresh(service, agents);
    await service.acknowledgeTask(WS, agent.id, assigned.id, assigned.leaseId!);

    const completed = await service.reportAgentStatus(
      WS,
      agent.id,
      assigned.id,
      assigned.leaseId!,
      'COMPLETED',
    );
    expect(completed.explorationStatus).toBe('COMPLETED');
    expect(completed.leaseId).toBeNull();
    expect(completed.acknowledgedAt).toBeNull();
    expect(completed.progress?.percent).toBe(100);
    expect(completed.processingStatus).toBe('NOT_STARTED');

    const other = await assignFresh(service, agents);
    await expect(
      service.reportAgentStatus(
        WS,
        agent.id,
        other.assigned.id,
        other.assigned.leaseId!,
        'FAILED',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('emits a control event before the lease is cleared on cancel and pause', async () => {
    const { service, agents } = build();
    const controls: Array<{ type: string; agentId: string; leaseId: string | null }> = [];
    service.onControl((event) => {
      controls.push({ type: event.type, agentId: event.agentId, leaseId: event.leaseId });
    });

    const first = await assignFresh(service, agents);
    await service.cancelTask(WS, USER, first.assigned.id);

    const second = await assignFresh(service, agents);
    await service.pauseTask(WS, USER, second.assigned.id);

    expect(controls).toEqual([
      { type: 'CANCELLED', agentId: first.agent.id, leaseId: first.assigned.leaseId },
      { type: 'PAUSED', agentId: second.agent.id, leaseId: second.assigned.leaseId },
    ]);
  });

  it('attributes a terminal report to the executing agent', async () => {
    const { service, agents, repository } = build();
    const { agent, assigned } = await assignFresh(service, agents);
    await service.acknowledgeTask(WS, agent.id, assigned.id, assigned.leaseId!);
    await service.reportAgentStatus(WS, agent.id, assigned.id, assigned.leaseId!, 'COMPLETED');

    const events = await repository.listEvents(WS, assigned.id, 20);
    const completed = events.find(
      (event) => event.type === 'STATUS_CHANGED' && event.toStatus === 'COMPLETED',
    );
    expect(completed?.actorAgentId).toBe(agent.id);
    expect(completed?.actorUserId).toBeNull();
  });

  it('clears acknowledgement and progress when an expired lease is reclaimed', async () => {
    const { service, agents } = build();
    const { agent, assigned } = await assignFresh(service, agents);
    const acked = await service.acknowledgeTask(WS, agent.id, assigned.id, assigned.leaseId!);
    await service.reportAgentProgress(WS, agent.id, assigned.id, assigned.leaseId!, {
      percent: 50,
    });

    const reclaimed = await service.sweepExpiredLeases(acked.leaseExpiresAt! + 1);
    expect(reclaimed).toBe(1);

    const task = await service.getTaskDetail(WS, assigned.id);
    expect(task.task.explorationStatus).toBe('QUEUED');
    expect(task.task.acknowledgedAt).toBeNull();
    expect(task.task.progress).toBeNull();
    expect(task.task.assignedAgentId).toBeNull();
    expect(task.task.leaseId).toBeNull();
  });

  /* -------------------------------------------------------------------- */
  /* Structured reports and page fencing                                   */
  /* -------------------------------------------------------------------- */

  describe('structured crawl reports', () => {
    function crawlReport(
      task: { id: string; startUrl: string; attempts: number },
      overrides: Partial<ExplorationReport> = {},
    ): ExplorationReport {
      return {
        version: 1,
        taskId: task.id,
        attempt: task.attempts,
        outcome: 'completed',
        startUrl: task.startUrl,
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
          pagesVisited: 3,
          pagesFailed: 0,
          duplicatePages: 0,
          authRequiredPages: 0,
          transactionsCaptured: 4,
          linksDiscovered: 6,
          frontierRemaining: 0,
        },
        authentication: null,
        pageCount: 3,
        pageDigest: `sha256:${'a'.repeat(64)}`,
        artifactDir: '/var/lib/luxray/artifacts/task',
        ...overrides,
      };
    }

    function page(
      taskId: string,
      sequence: number,
      attempt: number,
      overrides: Partial<CrawlPageResult> = {},
    ): CrawlPageResult {
      return {
        taskId,
        attempt,
        sequence,
        url: `https://example.com/page-${sequence}`,
        depth: 1,
        httpStatus: 200,
        title: `Page ${sequence}`,
        fingerprint: `fp_${sequence}`,
        duplicateOf: null,
        linksFound: 2,
        transactions: 0,
        durationMs: 20,
        observedAt: 1_700_000_000_000 + sequence,
        error: null,
        authRequired: false,
        ...overrides,
      };
    }

    it('stores the report in the same transition that completes the task', async () => {
      const { service, agents } = build();
      const { agent, assigned } = await assignFresh(service, agents);
      await service.acknowledgeTask(WS, agent.id, assigned.id, assigned.leaseId!);
      const report = crawlReport(assigned);

      const completed = await service.reportAgentStatus(
        WS,
        agent.id,
        assigned.id,
        assigned.leaseId!,
        'COMPLETED',
        undefined,
        { pagesVisited: 3 },
        report,
      );

      expect(completed.explorationStatus).toBe('COMPLETED');
      const stored = await service.getTaskReport(WS, assigned.id);
      expect(stored).toMatchObject({
        taskId: assigned.id,
        attempt: 1,
        agentId: agent.id,
        pageCount: 3,
        pageDigest: report.pageDigest,
      });
      expect(stored?.report).toEqual(report);
    });

    it('rejects a report whose attempt is not the current one', async () => {
      const { service, agents } = build();
      const { agent, assigned } = await assignFresh(service, agents);

      await expect(
        service.reportAgentStatus(
          WS,
          agent.id,
          assigned.id,
          assigned.leaseId!,
          'COMPLETED',
          undefined,
          undefined,
          crawlReport(assigned, { attempt: 2 }),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect((await service.getTaskDetail(WS, assigned.id)).task.explorationStatus).toBe(
        'INITIALIZING',
      );
      expect(await service.getTaskReport(WS, assigned.id)).toBeNull();
    });

    it('rejects a report on a non-completed status', async () => {
      const { service, agents } = build();
      const { agent, assigned } = await assignFresh(service, agents);

      await expect(
        service.reportAgentStatus(
          WS,
          agent.id,
          assigned.id,
          assigned.leaseId!,
          'FAILED',
          'crashed',
          undefined,
          crawlReport(assigned),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(await service.getTaskReport(WS, assigned.id)).toBeNull();
    });

    it('is idempotent for a redelivered report and refuses a different one', async () => {
      const { service, agents } = build();
      const { agent, assigned } = await assignFresh(service, agents);
      await service.acknowledgeTask(WS, agent.id, assigned.id, assigned.leaseId!);
      const report = crawlReport(assigned);

      const complete = (value: ExplorationReport) =>
        service.reportAgentStatus(
          WS,
          agent.id,
          assigned.id,
          assigned.leaseId!,
          'COMPLETED',
          undefined,
          undefined,
          value,
        );

      await complete(report);
      const first = await service.getTaskReport(WS, assigned.id);
      await complete(report);
      const replayed = await service.getTaskReport(WS, assigned.id);
      expect(replayed?.receivedAt).toBe(first?.receivedAt);

      await expect(
        complete(crawlReport(assigned, { pageDigest: `sha256:${'b'.repeat(64)}` })),
      ).rejects.toBeInstanceOf(ConflictException);

      const stored = await service.getTaskReport(WS, assigned.id);
      expect(stored?.pageDigest).toBe(report.pageDigest);
    });

    it('refuses credential-shaped fields and URLs that embed credentials', async () => {
      const { service, agents } = build();
      const first = await assignFresh(service, agents);
      await service.acknowledgeTask(WS, first.agent.id, first.assigned.id, first.assigned.leaseId!);

      await expect(
        service.reportAgentStatus(
          WS,
          first.agent.id,
          first.assigned.id,
          first.assigned.leaseId!,
          'COMPLETED',
          undefined,
          undefined,
          { ...crawlReport(first.assigned), password: 'hunter2' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      const second = await assignFresh(service, agents);
      await service.acknowledgeTask(WS, second.agent.id, second.assigned.id, second.assigned.leaseId!);

      const leaky = crawlReport(second.assigned, {
        authentication: {
          strategy: 'form',
          loginUrl: 'https://ada:hunter2@example.com/login',
          finalUrl: 'https://example.com/',
          cookies: 3,
          headers: 0,
        },
      });
      await expect(
        service.reportAgentStatus(
          WS,
          second.agent.id,
          second.assigned.id,
          second.assigned.leaseId!,
          'COMPLETED',
          undefined,
          undefined,
          leaky,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('accepts an authentication summary with counts only', async () => {
      const { service, agents } = build();
      const { agent, assigned } = await assignFresh(service, agents);
      await service.acknowledgeTask(WS, agent.id, assigned.id, assigned.leaseId!);
      const report = crawlReport(assigned, {
        totals: {
          pagesVisited: 3,
          pagesFailed: 0,
          duplicatePages: 1,
          authRequiredPages: 1,
          transactionsCaptured: 4,
          linksDiscovered: 6,
          frontierRemaining: 0,
        },
        authentication: {
          strategy: 'headers',
          loginUrl: null,
          finalUrl: null,
          cookies: null,
          headers: 1,
        },
      });

      await service.reportAgentStatus(
        WS,
        agent.id,
        assigned.id,
        assigned.leaseId!,
        'COMPLETED',
        undefined,
        undefined,
        report,
      );

      expect((await service.getTaskReport(WS, assigned.id))?.report.authentication).toEqual({
        strategy: 'headers',
        loginUrl: null,
        finalUrl: null,
        cookies: null,
        headers: 1,
      });
    });

    it('fences pages by agent, attempt and active status and upserts re-observations', async () => {
      const { service, agents } = build();
      const { agent, assigned } = await assignFresh(service, agents);
      await service.acknowledgeTask(WS, agent.id, assigned.id, assigned.leaseId!);

      expect(
        await service.recordCrawlPages(WS, agent.id, assigned.id, [page(assigned.id, 1, 1)]),
      ).toBe(1);
      // Identical redelivery writes nothing.
      expect(
        await service.recordCrawlPages(WS, agent.id, assigned.id, [page(assigned.id, 1, 1)]),
      ).toBe(0);
      // A later observation of the same URL supersedes the earlier row.
      expect(
        await service.recordCrawlPages(WS, agent.id, assigned.id, [
          page(assigned.id, 1, 1, { title: 'Renamed' }),
        ]),
      ).toBe(1);
      // Another agent cannot write to this task.
      expect(
        await service.recordCrawlPages(WS, 'agent_intruder', assigned.id, [page(assigned.id, 2, 1)]),
      ).toBe(0);
      // A superseded attempt cannot write either.
      expect(
        await service.recordCrawlPages(WS, agent.id, assigned.id, [page(assigned.id, 2, 2)]),
      ).toBe(0);

      const pages = await service.listTaskPages(WS, assigned.id);
      expect(pages).toHaveLength(1);
      expect(pages[0]?.title).toBe('Renamed');

      await service.reportAgentStatus(
        WS,
        agent.id,
        assigned.id,
        assigned.leaseId!,
        'COMPLETED',
      );
      // A page that arrives after completion must not mutate a finished run.
      expect(
        await service.recordCrawlPages(WS, agent.id, assigned.id, [page(assigned.id, 3, 1)]),
      ).toBe(0);
      expect(await service.listTaskPages(WS, assigned.id)).toHaveLength(1);
    });
  });

  /* -------------------------------------------------------------------- */
  /* Terminal-first task creation (an agent asks for its own work)         */
  /* -------------------------------------------------------------------- */

  describe('createAndAssignForAgent', () => {
    it('creates, assigns to the requesting agent, and records the agent as origin', async () => {
      const { service, agents, repository } = build();
      const agent = await seedAgent(agents);

      const task = await service.createAndAssignForAgent(agent, {
        startUrl: 'https://example.com/docs',
        jobType: 'EXPLORATION',
      });

      expect(task.createdByUserId).toBeNull();
      expect(task.createdByAgentId).toBe(agent.id);
      expect(task.assignedAgentId).toBe(agent.id);
      expect(task.leaseId).toMatch(/^lease_/);
      expect(task.attempts).toBe(1);
      expect(task.explorationStatus).toBe('INITIALIZING');

      const events = await repository.listEvents(WS, task.id, 10);
      const created = events.find((event) => event.type === 'CREATED');
      expect(created).toMatchObject({
        actorUserId: null,
        actorAgentId: agent.id,
        toStatus: 'QUEUED',
      });
      const assigned = events.find((event) => event.type === 'ASSIGNED');
      expect(assigned).toMatchObject({ actorUserId: null, actorAgentId: agent.id });
    });

    it('emits the assignment so the dispatcher can offer it immediately', async () => {
      const { service, agents } = build();
      const agent = await seedAgent(agents);
      const offered: string[] = [];
      service.onAssignment((task) => offered.push(task.id));

      const task = await service.createAndAssignForAgent(agent, {
        startUrl: 'https://example.com/docs',
      });

      expect(offered).toEqual([task.id]);
    });

    it('cancels the task instead of leaving it orphaned when assignment fails', async () => {
      const { service, agents, repository } = build();
      const agent = await seedAgent(agents, WS, { status: 'REVOKED' });

      let createdId = '';
      const originalCreate = repository.create.bind(repository);
      jest.spyOn(repository, 'create').mockImplementation(async (input) => {
        createdId = input.task.id;
        return originalCreate(input);
      });

      await expect(
        service.createAndAssignForAgent(agent, { startUrl: 'https://example.com/docs' }),
      ).rejects.toBeInstanceOf(ConflictException);

      const orphan = await repository.findById(WS, createdId);
      expect(orphan?.explorationStatus).toBe('CANCELLED');
    });

    it('records the completion summary on the terminal status event', async () => {
      const { service, agents, repository } = build();
      const agent = await seedAgent(agents);
      const task = await service.createAndAssignForAgent(agent, {
        startUrl: 'https://example.com/docs',
      });
      await service.acknowledgeTask(WS, agent.id, task.id, task.leaseId!);

      await service.reportAgentStatus(
        WS,
        agent.id,
        task.id,
        task.leaseId!,
        'COMPLETED',
        undefined,
        { pagesVisited: 4, transactionsCaptured: 12 },
      );

      const events = await repository.listEvents(WS, task.id, 20);
      const completed = events.find(
        (event) => event.type === 'STATUS_CHANGED' && event.toStatus === 'COMPLETED',
      );
      expect(completed?.metadata).toMatchObject({
        summary: { pagesVisited: 4, transactionsCaptured: 12 },
      });
      expect(completed?.actorAgentId).toBe(agent.id);
    });

    it('rejects a summary large enough to bloat the event log', async () => {
      const { service, agents } = build();
      const agent = await seedAgent(agents);
      const task = await service.createAndAssignForAgent(agent, {
        startUrl: 'https://example.com/docs',
      });
      await service.acknowledgeTask(WS, agent.id, task.id, task.leaseId!);

      await expect(
        service.reportAgentStatus(WS, agent.id, task.id, task.leaseId!, 'COMPLETED', undefined, {
          blob: 'x'.repeat(17 * 1024),
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  /* -------------------------------------------------------------------- */
  /* Generated OpenAPI specifications                                      */
  /* -------------------------------------------------------------------- */

  describe('OpenAPI specifications', () => {
    const JSON_CONTENT = '{"openapi":"3.1.0","paths":{"/v1/health":{"get":{}}}}';
    const YAML_CONTENT = 'openapi: 3.1.0\npaths:\n  /v1/health:\n    get: {}\n';

    function document(format: 'json' | 'yaml', content: string) {
      return {
        format,
        contentType: format === 'json' ? 'application/json' : 'application/yaml',
        byteLength: Buffer.byteLength(content, 'utf8'),
        content,
      };
    }

    function openApiSpec(
      task: { id: string; attempts: number },
      options: {
        readonly jsonContent?: string;
        readonly yamlContent?: string;
        /** Reported counts, for a spec whose content was omitted. */
        readonly sizes?: { readonly jsonBytes: number; readonly yamlBytes: number };
        readonly omission?: {
          readonly reason: 'too-large';
          readonly limitBytes: number;
          readonly byteLength: number;
        };
      } = {},
    ) {
      const jsonContent = options.jsonContent ?? JSON_CONTENT;
      const yamlContent = options.yamlContent ?? YAML_CONTENT;
      const json = document('json', jsonContent);
      const yaml = document('yaml', yamlContent);

      return {
        version: 1,
        taskId: task.id,
        attempt: task.attempts,
        summary: {
          version: '3.1.0',
          endpointCount: 1,
          schemaCount: 0,
          relationshipCount: 0,
          sourceTransactions: 1,
          generatedAt: 1_700_000_000_000,
          jsonBytes: options.sizes?.jsonBytes ?? json.byteLength,
          yamlBytes: options.sizes?.yamlBytes ?? yaml.byteLength,
          omission: options.omission ?? null,
        },
        json: options.omission ? null : json,
        yaml: options.omission ? null : yaml,
      };
    }

    function crawlReport(task: { id: string; startUrl: string; attempts: number }) {
      return {
        version: 1,
        taskId: task.id,
        attempt: task.attempts,
        outcome: 'completed' as const,
        startUrl: task.startUrl,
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
    }

    async function running() {
      const { service, agents } = build();
      const { agent, assigned } = await assignFresh(service, agents);
      await service.acknowledgeTask(WS, agent.id, assigned.id, assigned.leaseId!);
      return { service, agent, assigned };
    }

    it('stores the documents in the same transition that completes the task', async () => {
      const { service, agent, assigned } = await running();
      const report = crawlReport(assigned);
      const spec = openApiSpec(assigned);

      const completed = await service.reportAgentStatus(
        WS,
        agent.id,
        assigned.id,
        assigned.leaseId!,
        'COMPLETED',
        undefined,
        { pagesVisited: 1 },
        report,
        spec,
      );

      expect(completed.explorationStatus).toBe('COMPLETED');

      const metadata = await service.getTaskOpenApi(WS, assigned.id);
      expect(metadata).toMatchObject({
        taskId: assigned.id,
        attempt: 1,
        agentId: agent.id,
        summary: { endpointCount: 1, omission: null },
      });
      // Metadata only: the documents do not ride along with the listing.
      expect(metadata).not.toHaveProperty('json');
      expect(metadata).not.toHaveProperty('yaml');

      const json = await service.getTaskOpenApiDocument(WS, assigned.id, 'json');
      expect(json).toEqual(document('json', JSON_CONTENT));
      const yaml = await service.getTaskOpenApiDocument(WS, assigned.id, 'yaml');
      expect(yaml).toEqual(document('yaml', YAML_CONTENT));
    });

    it('returns null metadata when the crawl observed no API traffic', async () => {
      const { service, agent, assigned } = await running();

      await service.reportAgentStatus(
        WS,
        agent.id,
        assigned.id,
        assigned.leaseId!,
        'COMPLETED',
        undefined,
        undefined,
        crawlReport(assigned),
      );

      expect(await service.getTaskOpenApi(WS, assigned.id)).toBeNull();
      await expect(
        service.getTaskOpenApiDocument(WS, assigned.id, 'json'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('requires the crawl report of the same attempt', async () => {
      const { service, agent, assigned } = await running();

      await expect(
        service.reportAgentStatus(
          WS,
          agent.id,
          assigned.id,
          assigned.leaseId!,
          'COMPLETED',
          undefined,
          undefined,
          undefined,
          openApiSpec(assigned),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(await service.getTaskOpenApi(WS, assigned.id)).toBeNull();
    });

    it('rejects a spec whose byte count does not match its content', async () => {
      const { service, agent, assigned } = await running();
      const spec = openApiSpec(assigned);
      const mismatched = {
        ...spec,
        summary: { ...spec.summary, jsonBytes: spec.summary.jsonBytes + 1 },
      };

      await expect(
        service.reportAgentStatus(
          WS,
          agent.id,
          assigned.id,
          assigned.leaseId!,
          'COMPLETED',
          undefined,
          undefined,
          crawlReport(assigned),
          mismatched,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects JSON content that is not an OpenAPI 3.1.0 document', async () => {
      const { service, agent, assigned } = await running();

      await expect(
        service.reportAgentStatus(
          WS,
          agent.id,
          assigned.id,
          assigned.leaseId!,
          'COMPLETED',
          undefined,
          undefined,
          crawlReport(assigned),
          openApiSpec(assigned, {
            jsonContent: '{"openapi":"3.0.3","paths":{}}',
          }),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('is idempotent for a redelivery and refuses different content', async () => {
      const { service, agent, assigned } = await running();
      const report = crawlReport(assigned);
      const spec = openApiSpec(assigned);

      const complete = (value: unknown) =>
        service.reportAgentStatus(
          WS,
          agent.id,
          assigned.id,
          assigned.leaseId!,
          'COMPLETED',
          undefined,
          undefined,
          report,
          value,
        );

      await complete(spec);
      const first = await service.getTaskOpenApi(WS, assigned.id);
      await complete(spec);
      const replayed = await service.getTaskOpenApi(WS, assigned.id);
      expect(replayed?.receivedAt).toBe(first?.receivedAt);

      await expect(
        complete(
          openApiSpec(assigned, {
            jsonContent: '{"openapi":"3.1.0","paths":{"/v2":{"get":{}}}}',
          }),
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      const stored = await service.getTaskOpenApiDocument(WS, assigned.id, 'json');
      expect(stored.content).toBe(JSON_CONTENT);
    });

    it('records an oversized spec as metadata and refuses a partial download', async () => {
      const { service, agent, assigned } = await running();
      const spec = openApiSpec(assigned);
      const byteLength = spec.summary.jsonBytes + spec.summary.yamlBytes;

      await service.reportAgentStatus(
        WS,
        agent.id,
        assigned.id,
        assigned.leaseId!,
        'COMPLETED',
        undefined,
        undefined,
        crawlReport(assigned),
        openApiSpec(assigned, {
          omission: { reason: 'too-large', limitBytes: 1, byteLength },
        }),
      );

      const metadata = await service.getTaskOpenApi(WS, assigned.id);
      expect(metadata?.summary.omission).toEqual({
        reason: 'too-large',
        limitBytes: 1,
        byteLength,
      });

      // The generation happened; only the bytes are absent. That is a conflict,
      // not a 404, and the message says where the files are.
      const failure = service.getTaskOpenApiDocument(WS, assigned.id, 'json');
      await expect(failure).rejects.toBeInstanceOf(ConflictException);
      await expect(failure).rejects.toThrow(/transport budget/);
    });

    it('accepts a genuinely oversized omitted spec instead of rejecting the completion', async () => {
      const { service, agent, assigned } = await running();

      // 680 KiB of JSON and 531 KiB of YAML: over the agent's 768 KiB transport
      // budget (so the documents are omitted) and over the 1 MiB in-frame total,
      // which must not apply to metadata that never travelled.
      const jsonBytes = 680_279;
      const yamlBytes = 543_527;
      const byteLength = jsonBytes + yamlBytes;

      const completed = await service.reportAgentStatus(
        WS,
        agent.id,
        assigned.id,
        assigned.leaseId!,
        'COMPLETED',
        undefined,
        undefined,
        crawlReport(assigned),
        openApiSpec(assigned, {
          sizes: { jsonBytes, yamlBytes },
          omission: { reason: 'too-large', limitBytes: 768 * 1024, byteLength },
        }),
      );

      expect(completed.explorationStatus).toBe('COMPLETED');

      const metadata = await service.getTaskOpenApi(WS, assigned.id);
      expect(metadata?.summary.jsonBytes).toBe(jsonBytes);
      expect(metadata?.summary.yamlBytes).toBe(yamlBytes);
      expect(metadata?.summary.omission).toEqual({
        reason: 'too-large',
        limitBytes: 768 * 1024,
        byteLength,
      });
    });

    it('accepts a multi-megabyte omitted spec, which is still only metadata', async () => {
      const { service, agent, assigned } = await running();

      // A crawl of a large API can produce a spec far beyond any in-frame
      // budget. Omission exists for exactly that case, so the counts must be
      // accepted up to what the storage columns can represent; capping them at
      // a multiple of the transport budget would reject the completion and
      // leave the task RUNNING until its lease expired.
      const jsonBytes = 12_000_000;
      const yamlBytes = 9_500_000;
      const byteLength = jsonBytes + yamlBytes;

      const completed = await service.reportAgentStatus(
        WS,
        agent.id,
        assigned.id,
        assigned.leaseId!,
        'COMPLETED',
        undefined,
        undefined,
        crawlReport(assigned),
        openApiSpec(assigned, {
          sizes: { jsonBytes, yamlBytes },
          omission: { reason: 'too-large', limitBytes: 768 * 1024, byteLength },
        }),
      );

      expect(completed.explorationStatus).toBe('COMPLETED');

      const metadata = await service.getTaskOpenApi(WS, assigned.id);
      expect(metadata?.summary.jsonBytes).toBe(jsonBytes);
      expect(metadata?.summary.yamlBytes).toBe(yamlBytes);
      expect(metadata?.summary.omission?.byteLength).toBe(byteLength);
    });

    it('is not readable from another workspace', async () => {
      const { service, agent, assigned } = await running();
      await service.reportAgentStatus(
        WS,
        agent.id,
        assigned.id,
        assigned.leaseId!,
        'COMPLETED',
        undefined,
        undefined,
        crawlReport(assigned),
        openApiSpec(assigned),
      );

      await expect(service.getTaskOpenApi(OTHER_WS, assigned.id)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});

