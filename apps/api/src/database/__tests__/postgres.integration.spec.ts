import * as crypto from 'node:crypto';
import type { ExplorationReport } from '@luxray/shared';
import { DatabaseService } from '../database.service';
import { PostgresIdentityRepository } from '../../modules/identity/postgres-identity.repository';
import { EmailAlreadyRegisteredError } from '../../modules/identity/domain';
import { PostgresAgentRepository } from '../../modules/agents/storage/postgres-agent.repository';
import { AgentEntity } from '../../modules/agents/domain/agent.entity';
import { PostgresTaskRepository } from '../../modules/tasks/storage/postgres-task.repository';
import { ExplorationTaskEntity } from '../../modules/tasks/domain/exploration-task.entity';
import { PostgresAdminRepository } from '../../modules/admin/postgres-admin.repository';
import { testConfig } from '../../test-support/test-config';

/**
 * These tests exercise the real PostgreSQL adapters. They are skipped unless
 * TEST_DATABASE_URL is set to a database dedicated to testing, because the
 * suite truncates every table it uses.
 *
 * Requiring a separate variable is deliberate: pointing DATABASE_URL at a
 * development or staging database and running the suite would delete its
 * contents. Never reuse the application's database here.
 *
 *   $env:TEST_DATABASE_URL = 'postgres://luxray:luxray@localhost:5433/luxray_test'
 *   npx jest --testPathPatterns postgres.integration
 */
const databaseUrl = process.env.TEST_DATABASE_URL;

if (databaseUrl && databaseUrl === process.env.DATABASE_URL) {
  throw new Error(
    'TEST_DATABASE_URL must not equal DATABASE_URL: the integration suite truncates tables.',
  );
}

const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase('PostgreSQL adapters (integration)', () => {
  let db: DatabaseService;
  let identity: PostgresIdentityRepository;
  let agents: PostgresAgentRepository;
  let tasks: PostgresTaskRepository;
  let admin: PostgresAdminRepository;

  beforeAll(async () => {
    db = new DatabaseService(testConfig({ databaseUrl }));
    await db.migrate();
  });

  afterAll(async () => {
    if (db) await db.onModuleDestroy();
  });

  beforeEach(async () => {
    identity = new PostgresIdentityRepository(db);
    agents = new PostgresAgentRepository(db);
    tasks = new PostgresTaskRepository(db);
    admin = new PostgresAdminRepository(db);

    await db.query(
      'TRUNCATE platform_notifications, exploration_task_events, exploration_task_checkpoints, exploration_tasks, agents, workspace_members, workspaces, users CASCADE',
    );
  });

  async function seedUser(id = 'usr_1'): Promise<void> {
    await identity.createUser({
      id,
      email: `${id}@example.com`,
      passwordHash: 'scrypt$placeholder',
      createdAt: Date.now(),
      disabledAt: null,
    });
  }

  async function seedWorkspace(id = 'ws_1'): Promise<void> {
    await identity.createWorkspace({ id, name: `Workspace ${id}`, createdAt: Date.now() });
  }

  function makeAgent(overrides: Partial<ConstructorParameters<typeof AgentEntity>[0]> = {}): AgentEntity {
    return new AgentEntity({
      id: crypto.randomUUID(),
      workspaceId: 'ws_1',
      userId: 'usr_1',
      name: 'Integration Agent',
      platform: 'linux',
      arch: 'x64',
      version: '0.1.0',
      status: 'REGISTERED',
      tokenHash: crypto.randomUUID(),
      keyPrefix: 'lux_agt_00000000',
      registeredAt: Date.now(),
      ...overrides,
    });
  }

  async function seedGraph(): Promise<void> {
    await seedUser();
    await seedWorkspace();
    await identity.addMembership({
      workspaceId: 'ws_1',
      userId: 'usr_1',
      role: 'owner',
      createdAt: Date.now(),
    });
  }

  describe('PostgresIdentityRepository', () => {
    it('round-trips users, workspaces, and memberships', async () => {
      await seedGraph();

      expect((await identity.findUserByEmail('USR_1@example.com'))?.id).toBe('usr_1');
      expect((await identity.findUserById('usr_1'))?.email).toBe('usr_1@example.com');
      expect((await identity.findWorkspaceById('ws_1'))?.name).toBe('Workspace ws_1');

      const membership = await identity.getMembership('ws_1', 'usr_1');
      expect(membership?.role).toBe('owner');

      const memberships = await identity.listMembershipsForUser('usr_1');
      expect(memberships.map((m) => m.workspaceId)).toEqual(['ws_1']);
    });

    it('rejects duplicate emails case-insensitively', async () => {
      await seedUser('usr_1');
      await expect(
        identity.createUser({
          id: 'usr_2',
          email: 'USR_1@example.com',
          passwordHash: 'x',
          createdAt: Date.now(),
          disabledAt: null,
        }),
      ).rejects.toThrow();
    });

    it('rejects an unknown workspace role via the CHECK constraint', async () => {
      await seedGraph();
      await expect(
        identity.addMembership({
          workspaceId: 'ws_1',
          userId: 'usr_1',
          role: 'superuser' as never,
          createdAt: Date.now(),
        }),
      ).rejects.toThrow();
    });

    it('creates an account graph atomically and rolls back on conflict', async () => {
      await seedUser('usr_1');

      await expect(
        identity.createAccount({
          user: { id: 'usr_2', email: 'USR_1@example.com', passwordHash: 'h', createdAt: 1, disabledAt: null },
          workspace: { id: 'ws_2', name: 'Orphan Check', createdAt: 1 },
          membership: { workspaceId: 'ws_2', userId: 'usr_2', role: 'owner', createdAt: 1 },
        }),
      ).rejects.toBeInstanceOf(EmailAlreadyRegisteredError);

      // The transaction must leave no half-created workspace behind.
      expect(await identity.findWorkspaceById('ws_2')).toBeNull();
      expect(await identity.findUserById('usr_2')).toBeNull();
    });

    it('creates the owner membership for a new account', async () => {
      await identity.createAccount({
        user: { id: 'usr_3', email: 'new@example.com', passwordHash: 'h', createdAt: 1, disabledAt: null },
        workspace: { id: 'ws_3', name: 'New Workspace', createdAt: 1 },
        membership: { workspaceId: 'ws_3', userId: 'usr_3', role: 'owner', createdAt: 1 },
      });

      expect((await identity.getMembership('ws_3', 'usr_3'))?.role).toBe('owner');
      expect((await identity.listMembershipsForUser('usr_3')).map((m) => m.workspaceId)).toEqual([
        'ws_3',
      ]);
    });

    it('returns null for a user with no membership in a workspace', async () => {
      await seedGraph();
      await seedUser('usr_2');
      expect(await identity.getMembership('ws_1', 'usr_2')).toBeNull();
    });
  });

  describe('PostgresAdminRepository', () => {
    beforeEach(async () => {
      await seedGraph();
    });

    it('lists accounts with their workspace count and filters by email', async () => {
      await seedUser('usr_2');
      await seedWorkspace('ws_2');
      await identity.addMembership({
        workspaceId: 'ws_2',
        userId: 'usr_2',
        role: 'member',
        createdAt: Date.now(),
      });

      const all = await admin.listUsers({ search: null, limit: 25, offset: 0 });
      expect(all.total).toBe(2);
      expect(all.users.map((user) => user.id).sort()).toEqual(['usr_1', 'usr_2']);

      const filtered = await admin.listUsers({ search: 'USR_1@', limit: 25, offset: 0 });
      expect(filtered.total).toBe(1);
      expect(filtered.users[0]).toMatchObject({
        id: 'usr_1',
        workspaceCount: 1,
        disabledAt: null,
      });
    });

    it('persists a disabled account so every replica sees it', async () => {
      const disabledAt = Date.now();
      const updated = await admin.setUserDisabled('usr_1', disabledAt);

      expect(updated).toMatchObject({ id: 'usr_1', disabledAt, workspaceCount: 1 });
      expect((await identity.findUserById('usr_1'))?.disabledAt).toBe(disabledAt);

      const enabled = await admin.setUserDisabled('usr_1', null);
      expect(enabled?.disabledAt).toBeNull();
      expect(await admin.setUserDisabled('usr_missing', disabledAt)).toBeNull();
    });

    it('round-trips a notification and applies its visibility window', async () => {
      const now = Date.now();
      const created = await admin.createNotification(
        {
          id: 'ntf_1',
          title: 'Scheduled maintenance',
          body: 'The API restarts at 22:00 UTC.',
          tone: 'warning',
          isActive: true,
          startsAt: now - 1_000,
          endsAt: now + 60_000,
          createdAt: now,
          updatedAt: now,
        },
        'usr_1',
      );

      expect(created).toMatchObject({ id: 'ntf_1', tone: 'warning' });
      expect((await admin.listNotifications()).map((item) => item.id)).toEqual(['ntf_1']);
      expect((await admin.listActiveNotifications(now)).map((item) => item.id)).toEqual(['ntf_1']);
      expect(await admin.listActiveNotifications(now + 120_000)).toEqual([]);

      const updated = await admin.updateNotification('ntf_1', { isActive: false });
      expect(updated?.isActive).toBe(false);

      expect(await admin.deleteNotification('ntf_1')).toBe(true);
      expect(await admin.findNotificationById('ntf_1')).toBeNull();
    });

    it('enforces the notification window CHECK constraint', async () => {
      const now = Date.now();
      await expect(
        admin.createNotification(
          {
            id: 'ntf_bad',
            title: 'Bad window',
            body: 'Never valid.',
            tone: 'info',
            isActive: true,
            startsAt: now,
            endsAt: now,
            createdAt: now,
            updatedAt: now,
          },
          'usr_1',
        ),
      ).rejects.toThrow();
    });

    it('aggregates an empty report without inventing rows', async () => {
      const from = Date.UTC(2026, 0, 1);
      const to = Date.UTC(2026, 0, 31, 23, 59, 59);

      const report = await admin.getBusinessReport(from, to);

      expect(report.totals).toMatchObject({
        users: 1,
        workspaces: 1,
        tasks: 0,
        pagesObserved: 0,
        transactions: 0,
        openApiSpecs: 0,
      });
      expect(report.taskStatusBreakdown).toEqual([]);
      expect(report.dailyTasks).toEqual([]);
      expect(report.topWorkspaces).toEqual([]);
    });
  });

  describe('PostgresAgentRepository', () => {
    beforeEach(async () => {
      await seedGraph();
    });

    it('persists an agent so a second replica can read it', async () => {
      const agent = makeAgent();
      await agents.create(agent);

      // A fresh DatabaseService simulates an independent API replica.
      const otherDb = new DatabaseService(testConfig({ databaseUrl }));
      try {
        const otherRepo = new PostgresAgentRepository(otherDb);
        const loaded = await otherRepo.findById(agent.id);
        expect(loaded?.name).toBe(agent.name);
        expect(loaded?.tokenHash).toBe(agent.tokenHash);
      } finally {
        await otherDb.onModuleDestroy();
      }
    });

    it('fences heartbeats and disconnects from superseded connections', async () => {
      const agent = makeAgent();
      await agents.create(agent);

      const connected = await agents.markConnected(agent.id, 'conn_1', Date.now());
      expect(connected?.status).toBe('CONNECTED');
      expect(connected?.activeConnectionGeneration).toBe(1);

      const superseded = await agents.markConnected(agent.id, 'conn_2', Date.now());
      expect(superseded?.activeConnectionId).toBe('conn_2');
      expect(superseded?.activeConnectionGeneration).toBe(2);

      expect(await agents.touchHeartbeat(agent.id, 'conn_1', Date.now())).toBeNull();
      expect(await agents.markDisconnected(agent.id, 'conn_1')).toBeNull();

      const stillConnected = await agents.findById(agent.id);
      expect(stillConnected?.status).toBe('CONNECTED');
      expect(stillConnected?.activeConnectionId).toBe('conn_2');

      const disconnected = await agents.markDisconnected(agent.id, 'conn_2');
      expect(disconnected?.status).toBe('DISCONNECTED');
      expect(disconnected?.activeConnectionId).toBeNull();
    });

    it('clears stale CONNECTED state on restart but leaves REVOKED alone', async () => {
      const connected = makeAgent();
      const revoked = makeAgent({ status: 'REVOKED', revokedAt: Date.now() });
      await agents.create(connected);
      await agents.create(revoked);
      await agents.markConnected(connected.id, 'conn_1', Date.now());

      const cleared = await agents.reconcileConnectedStates();
      expect(cleared).toBe(1);

      expect((await agents.findById(connected.id))?.status).toBe('DISCONNECTED');
      expect((await agents.findById(connected.id))?.activeConnectionId).toBeNull();
      expect((await agents.findById(revoked.id))?.status).toBe('REVOKED');
    });

    it('revocation is durable across replicas and idempotent', async () => {
      const agent = makeAgent();
      await agents.create(agent);
      await agents.markConnected(agent.id, 'conn_1', Date.now());

      const revoked = await agents.revoke('ws_1', agent.id, Date.now());
      expect(revoked?.status).toBe('REVOKED');
      expect(revoked?.activeConnectionId).toBeNull();

      expect(await agents.revoke('ws_1', agent.id, Date.now())).toBeNull();

      const otherDb = new DatabaseService(testConfig({ databaseUrl }));
      try {
        const loaded = await new PostgresAgentRepository(otherDb).findByTokenHash(agent.tokenHash);
        expect(loaded?.status).toBe('REVOKED');
      } finally {
        await otherDb.onModuleDestroy();
      }
    });

    it('scopes revocation and rotation to the owning workspace', async () => {
      await seedWorkspace('ws_2');
      const agent = makeAgent();
      await agents.create(agent);

      expect(await agents.revoke('ws_2', agent.id, Date.now())).toBeNull();
      expect(
        await agents.rotateToken('ws_2', agent.id, crypto.randomUUID(), 'lux_agt_ffffffff'),
      ).toBeNull();

      const unchanged = await agents.findById(agent.id);
      expect(unchanged?.status).toBe('REGISTERED');
    });

    it('rotation replaces the hash and drops the live binding', async () => {
      const agent = makeAgent();
      await agents.create(agent);
      await agents.markConnected(agent.id, 'conn_1', Date.now());

      const newHash = crypto.randomUUID();
      const rotated = await agents.rotateToken('ws_1', agent.id, newHash, 'lux_agt_aaaaaaaa');

      expect(rotated?.tokenHash).toBe(newHash);
      expect(rotated?.keyPrefix).toBe('lux_agt_aaaaaaaa');
      expect(rotated?.status).toBe('DISCONNECTED');
      expect(rotated?.activeConnectionId).toBeNull();

      expect(await agents.findByTokenHash(agent.tokenHash)).toBeNull();
      expect((await agents.findByTokenHash(newHash))?.id).toBe(agent.id);
    });

    it('enforces a unique token hash', async () => {
      const hash = crypto.randomUUID();
      await agents.create(makeAgent({ tokenHash: hash }));
      await expect(agents.create(makeAgent({ tokenHash: hash }))).rejects.toThrow();
    });

    it('lists and counts agents per workspace', async () => {
      await seedWorkspace('ws_2');
      await agents.create(makeAgent({ workspaceId: 'ws_1' }));
      await agents.create(makeAgent({ workspaceId: 'ws_1' }));
      await agents.create(makeAgent({ workspaceId: 'ws_2' }));

      expect(await agents.countByWorkspace('ws_1')).toBe(2);
      expect(await agents.findByWorkspace('ws_1')).toHaveLength(2);
      expect(await agents.findByWorkspace('ws_2')).toHaveLength(1);
    });

    it('enforces the status CHECK constraint', async () => {
      await expect(agents.create(makeAgent({ status: 'BOGUS' as never }))).rejects.toThrow();
    });

    it('deletes an agent scoped to its workspace', async () => {
      await seedWorkspace('ws_2');
      const agent = makeAgent();
      await agents.create(agent);

      expect(await agents.delete('ws_2', agent.id)).toBe(false);
      expect(await agents.delete('ws_1', agent.id)).toBe(true);
      expect(await agents.findById(agent.id)).toBeNull();
    });
  });

  /* ==================================================================== */
  /* Exploration tasks                                                     */
  /* ==================================================================== */

  describe('PostgresTaskRepository', () => {
    beforeEach(async () => {
      await seedGraph();
    });

    function makeTask(
      overrides: Partial<ConstructorParameters<typeof ExplorationTaskEntity>[0]> = {},
    ): ExplorationTaskEntity {
      const now = Date.now();
      return new ExplorationTaskEntity({
        id: `task_${crypto.randomUUID()}`,
        workspaceId: 'ws_1',
        createdByUserId: 'usr_1',
        name: 'Integration Task',
        startUrl: 'https://example.com/',
        scope: {
          allowedDomains: ['example.com'],
          maxDepth: 3,
          maxPages: 100,
          includeSubdomains: false,
        },
        explorationStatus: 'QUEUED',
        processingStatus: 'NOT_STARTED',
        attempts: 0,
        maxAttempts: 3,
        createdAt: now,
        updatedAt: now,
        ...overrides,
      });
    }

    async function createTask(
      overrides: Partial<ConstructorParameters<typeof ExplorationTaskEntity>[0]> = {},
    ): Promise<{ task: ExplorationTaskEntity; replayed: boolean }> {
      const task = makeTask(overrides);
      return tasks.create({
        task,
        event: {
          type: 'CREATED',
          fromStatus: null,
          toStatus: task.explorationStatus,
          actorUserId: task.createdByUserId,
          createdAt: task.createdAt,
        },
      });
    }

    function event(
      type: Parameters<typeof tasks.transition>[2]['event']['type'],
      fromStatus: ExplorationTaskEntity['explorationStatus'] | null,
      toStatus: ExplorationTaskEntity['explorationStatus'] | null,
      createdAt: number,
      metadata?: Record<string, unknown>,
    ) {
      return {
        type,
        fromStatus,
        toStatus,
        actorUserId: 'usr_1',
        metadata,
        createdAt,
      };
    }

    it('persists a task with its CREATED event for another replica', async () => {
      const { task, replayed } = await createTask();
      expect(replayed).toBe(false);
      const otherDb = new DatabaseService(testConfig({ databaseUrl }));
      try {
        const other = new PostgresTaskRepository(otherDb);
        const loaded = await other.findById('ws_1', task.id);
        expect(loaded?.startUrl).toBe('https://example.com/');
        expect(loaded?.explorationStatus).toBe('QUEUED');

        const events = await other.listEvents('ws_1', task.id, 10);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
          type: 'CREATED',
          sequence: 1,
          toStatus: 'QUEUED',
        });
      } finally {
        await otherDb.onModuleDestroy();
      }
    });

    it('persists an agent-originated task with no user creator', async () => {
      const agent = makeAgent();
      await agents.create(agent);

      const { task } = await createTask({
        createdByUserId: null,
        createdByAgentId: agent.id,
      });

      const loaded = await tasks.findById('ws_1', task.id);
      expect(loaded?.createdByUserId).toBeNull();
      expect(loaded?.createdByAgentId).toBe(agent.id);

      const events = await tasks.listEvents('ws_1', task.id, 10);
      expect(events[0]?.actorUserId).toBeNull();
    });

    it('rejects a task that records neither an operator nor an agent origin', async () => {
      await expect(
        createTask({ createdByUserId: null, createdByAgentId: null }),
      ).rejects.toThrow(/origin_chk/);
    });

    it('replays an idempotency key without a second row or event', async () => {
      const key = 'integration-key';
      const first = await createTask({ idempotencyKey: key, requestFingerprint: 'fp' });
      const second = await createTask({ idempotencyKey: key, requestFingerprint: 'fp' });

      expect(first.replayed).toBe(false);
      expect(second.replayed).toBe(true);
      expect(second.task.id).toBe(first.task.id);

      const count = await db.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM exploration_tasks WHERE workspace_id = $1',
        ['ws_1'],
      );
      expect(Number(count.rows[0]?.count)).toBe(1);

      const events = await tasks.listEvents('ws_1', first.task.id, 10);
      expect(events.filter((entry) => entry.type === 'CREATED')).toHaveLength(1);
    });

    it('writes a report with the completion and fences pages by agent and attempt', async () => {
      const agent = makeAgent();
      await agents.create(agent);
      const { task } = await createTask();
      const now = Date.now();

      const assigned = await tasks.transition('ws_1', task.id, {
        from: ['QUEUED'],
        to: 'INITIALIZING',
        at: now,
        patch: {
          assignedAgentId: agent.id,
          leaseId: 'lease_1',
          leaseExpiresAt: now + 60_000,
          incrementAttempts: true,
        },
        event: event('ASSIGNED', 'QUEUED', 'INITIALIZING', now),
      });
      expect(assigned?.attempts).toBe(1);

      const page = {
        taskId: task.id,
        attempt: 1,
        sequence: 1,
        url: 'https://example.com/a',
        depth: 0,
        httpStatus: 200,
        title: 'A',
        fingerprint: 'sha256:a',
        duplicateOf: null,
        linksFound: 0,
        transactions: 0,
        durationMs: 10,
        observedAt: now,
        error: null,
        authRequired: false,
      };

      const input = { workspaceId: 'ws_1', taskId: task.id, agentId: agent.id };
      expect(await tasks.appendPages({ ...input, pages: [page] })).toBe(1);
      // Identical Kafka redelivery writes nothing.
      expect(await tasks.appendPages({ ...input, pages: [page] })).toBe(0);
      // Another agent and another attempt are both fenced out.
      expect(
        await tasks.appendPages({ ...input, agentId: 'agent_intruder', pages: [page] }),
      ).toBe(0);
      expect(
        await tasks.appendPages({ ...input, pages: [{ ...page, attempt: 2 }] }),
      ).toBe(0);

      const digest = `sha256:${crypto.createHash('sha256').update('1:https://example.com/a\n').digest('hex')}`;
      const report: ExplorationReport = {
        version: 1,
        taskId: task.id,
        attempt: 1,
        outcome: 'completed',
        startUrl: task.startUrl,
        startedAt: now,
        finishedAt: now + 10,
        durationMs: 10,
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
          transactionsCaptured: 0,
          linksDiscovered: 0,
          frontierRemaining: 0,
        },
        authentication: null,
        pageCount: 1,
        pageDigest: digest,
        artifactDir: null,
      };

      const completed = await tasks.transition('ws_1', task.id, {
        from: ['INITIALIZING'],
        to: 'COMPLETED',
        at: now + 20,
        expectAttempt: 1,
        patch: { completedAt: now + 20, leaseId: null, leaseExpiresAt: null },
        report: {
          attempt: 1,
          agentId: agent.id,
          pageCount: 1,
          pageDigest: digest,
          report,
          receivedAt: now + 20,
        },
        event: event('STATUS_CHANGED', 'INITIALIZING', 'COMPLETED', now + 20),
      });

      expect(completed?.explorationStatus).toBe('COMPLETED');
      const stored = await tasks.findReport('ws_1', task.id);
      expect(stored?.pageDigest).toBe(digest);
      expect(stored?.report.totals.pagesVisited).toBe(1);

      // A page that arrives after the completion cannot mutate the finished run.
      expect(
        await tasks.appendPages({
          ...input,
          pages: [{ ...page, sequence: 2, url: 'https://example.com/b' }],
        }),
      ).toBe(0);
      const pages = await tasks.listPages('ws_1', task.id, 10);
      expect(pages.map((entry) => entry.url)).toEqual(['https://example.com/a']);
    });

    it('stores the OpenAPI documents in the same completion transaction', async () => {
      const agent = makeAgent();
      await agents.create(agent);
      const { task } = await createTask();
      const now = Date.now();

      const assigned = await tasks.transition('ws_1', task.id, {
        from: ['QUEUED'],
        to: 'INITIALIZING',
        at: now,
        patch: {
          assignedAgentId: agent.id,
          leaseId: 'lease_spec',
          leaseExpiresAt: now + 60_000,
          incrementAttempts: true,
        },
        event: event('ASSIGNED', 'QUEUED', 'INITIALIZING', now),
      });
      expect(assigned?.attempts).toBe(1);

      const digest = `sha256:${crypto.createHash('sha256').update('1:https://example.com/a\n').digest('hex')}`;
      const report: ExplorationReport = {
        version: 1,
        taskId: task.id,
        attempt: 1,
        outcome: 'completed',
        startUrl: task.startUrl,
        startedAt: now,
        finishedAt: now + 10,
        durationMs: 10,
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
          transactionsCaptured: 2,
          linksDiscovered: 0,
          frontierRemaining: 0,
        },
        authentication: null,
        pageCount: 1,
        pageDigest: digest,
        artifactDir: '/var/lib/luxray/artifacts/task',
      };

      const jsonContent = '{"openapi":"3.1.0","paths":{"/v1/users":{"get":{}}}}';
      const yamlContent = 'openapi: 3.1.0\npaths:\n  /v1/users:\n    get: {}\n';
      const openApi = {
        attempt: 1,
        agentId: agent.id,
        summary: {
          version: '3.1.0' as const,
          endpointCount: 1,
          schemaCount: 1,
          relationshipCount: 0,
          sourceTransactions: 2,
          generatedAt: now,
          jsonBytes: Buffer.byteLength(jsonContent, 'utf8'),
          yamlBytes: Buffer.byteLength(yamlContent, 'utf8'),
          omission: null,
        },
        json: {
          content: jsonContent,
          digest: `sha256:${crypto.createHash('sha256').update(jsonContent).digest('hex')}`,
          byteLength: Buffer.byteLength(jsonContent, 'utf8'),
        },
        yaml: {
          content: yamlContent,
          digest: `sha256:${crypto.createHash('sha256').update(yamlContent).digest('hex')}`,
          byteLength: Buffer.byteLength(yamlContent, 'utf8'),
        },
        receivedAt: now + 20,
      };

      const completed = await tasks.transition('ws_1', task.id, {
        from: ['INITIALIZING'],
        to: 'COMPLETED',
        at: now + 20,
        expectAttempt: 1,
        patch: { completedAt: now + 20, leaseId: null, leaseExpiresAt: null },
        report: {
          attempt: 1,
          agentId: agent.id,
          pageCount: 1,
          pageDigest: digest,
          report,
          receivedAt: now + 20,
        },
        openApi,
        event: event('STATUS_CHANGED', 'INITIALIZING', 'COMPLETED', now + 20),
      });

      expect(completed?.explorationStatus).toBe('COMPLETED');
      const stored = await tasks.findOpenApi('ws_1', task.id);
      expect(stored?.attempt).toBe(1);
      expect(stored?.summary.endpointCount).toBe(1);
      expect(stored?.summary.omission).toBeNull();
      expect(stored?.json?.content).toBe(jsonContent);
      expect(stored?.json?.byteLength).toBe(Buffer.byteLength(jsonContent, 'utf8'));
      expect(stored?.yaml?.content).toBe(yamlContent);

      // The workspace predicate is part of the read, not a caller convention.
      expect(await tasks.findOpenApi('ws_2', task.id)).toBeNull();
    });

    it('stores an oversized specification as metadata when it was omitted', async () => {
      const agent = makeAgent();
      await agents.create(agent);
      const { task } = await createTask();
      const now = Date.now();

      await tasks.transition('ws_1', task.id, {
        from: ['QUEUED'],
        to: 'INITIALIZING',
        at: now,
        patch: {
          assignedAgentId: agent.id,
          leaseId: 'lease_omitted_spec',
          leaseExpiresAt: now + 60_000,
          incrementAttempts: true,
        },
        event: event('ASSIGNED', 'QUEUED', 'INITIALIZING', now),
      });

      const digest = `sha256:${crypto.createHash('sha256').update('1:https://example.com/a\n').digest('hex')}`;
      const report: ExplorationReport = {
        version: 1,
        taskId: task.id,
        attempt: 1,
        outcome: 'completed',
        startUrl: task.startUrl,
        startedAt: now,
        finishedAt: now + 10,
        durationMs: 10,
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
        pageDigest: digest,
        artifactDir: '/var/lib/luxray/artifacts/task',
      };

      // A real crawl of an API host: 633 KiB of JSON plus 506 KiB of YAML
      // exceeds the agent's 768 KiB transport budget, so neither document was
      // sent. The counts are still metadata the dashboard reports, and the
      // CHECK constraint requires the total to sit above the limit.
      const jsonBytes = 633_136;
      const yamlBytes = 506_323;
      const omissionBytes = jsonBytes + yamlBytes;
      const limitBytes = 768 * 1024;

      const completed = await tasks.transition('ws_1', task.id, {
        from: ['INITIALIZING'],
        to: 'COMPLETED',
        at: now + 10,
        expectAttempt: 1,
        patch: { completedAt: now + 10, leaseId: null, leaseExpiresAt: null },
        report: {
          attempt: 1,
          agentId: agent.id,
          pageCount: 1,
          pageDigest: digest,
          report,
          receivedAt: now + 10,
        },
        openApi: {
          attempt: 1,
          agentId: agent.id,
          summary: {
            version: '3.1.0',
            endpointCount: 25,
            schemaCount: 25,
            relationshipCount: 8,
            sourceTransactions: 25,
            generatedAt: now,
            jsonBytes,
            yamlBytes,
            omission: {
              reason: 'too-large',
              limitBytes,
              byteLength: omissionBytes,
            },
          },
          json: null,
          yaml: null,
          receivedAt: now + 10,
        },
        event: event('STATUS_CHANGED', 'INITIALIZING', 'COMPLETED', now + 10),
      });

      expect(completed?.explorationStatus).toBe('COMPLETED');

      const stored = await tasks.findOpenApi('ws_1', task.id);
      expect(stored?.summary.jsonBytes).toBe(jsonBytes);
      expect(stored?.summary.yamlBytes).toBe(yamlBytes);
      expect(stored?.summary.omission).toEqual({
        reason: 'too-large',
        limitBytes,
        byteLength: omissionBytes,
      });
      // Absent by design, not an empty document: there is nothing to download.
      expect(stored?.json).toBeNull();
      expect(stored?.yaml).toBeNull();
    });

    it('rolls the completion back when the specification row is invalid', async () => {
      const agent = makeAgent();
      await agents.create(agent);
      const { task } = await createTask();
      const now = Date.now();

      await tasks.transition('ws_1', task.id, {
        from: ['QUEUED'],
        to: 'INITIALIZING',
        at: now,
        patch: {
          assignedAgentId: agent.id,
          leaseId: 'lease_bad_spec',
          leaseExpiresAt: now + 60_000,
          incrementAttempts: true,
        },
        event: event('ASSIGNED', 'QUEUED', 'INITIALIZING', now),
      });

      // The CHECK constraint rejects an omission whose size is not above the
      // limit. The guarded UPDATE already ran in this transaction, so a failed
      // insert must undo it: a task cannot be COMPLETED without its documents.
      await expect(
        tasks.transition('ws_1', task.id, {
          from: ['INITIALIZING'],
          to: 'COMPLETED',
          at: now + 10,
          expectAttempt: 1,
          patch: { completedAt: now + 10, leaseId: null, leaseExpiresAt: null },
          openApi: {
            attempt: 1,
            agentId: agent.id,
            summary: {
              version: '3.1.0',
              endpointCount: 0,
              schemaCount: 0,
              relationshipCount: 0,
              sourceTransactions: 1,
              generatedAt: now,
              jsonBytes: 10,
              yamlBytes: 10,
              omission: { reason: 'too-large', limitBytes: 100, byteLength: 20 },
            },
            json: null,
            yaml: null,
            receivedAt: now + 10,
          },
          event: event('STATUS_CHANGED', 'INITIALIZING', 'COMPLETED', now + 10),
        }),
      ).rejects.toThrow();

      const current = await tasks.findById('ws_1', task.id);
      expect(current?.explorationStatus).toBe('INITIALIZING');
      expect(await tasks.findOpenApi('ws_1', task.id)).toBeNull();
    });

    it('scopes an idempotency key to its workspace', async () => {
      await seedWorkspace('ws_2');
      const key = 'shared-key';
      const mine = await createTask({ idempotencyKey: key, requestFingerprint: 'fp' });
      const theirs = await createTask({
        workspaceId: 'ws_2',
        idempotencyKey: key,
        requestFingerprint: 'fp',
      });

      expect(theirs.replayed).toBe(false);
      expect(theirs.task.id).not.toBe(mine.task.id);
      expect(theirs.task.workspaceId).toBe('ws_2');
    });

    it('serializes concurrent creates that share an idempotency key', async () => {
      const key = 'race-key';
      const [a, b] = await Promise.all([
        createTask({ idempotencyKey: key, requestFingerprint: 'fp' }),
        createTask({ idempotencyKey: key, requestFingerprint: 'fp' }),
      ]);

      expect(a.task.id).toBe(b.task.id);
      expect([a.replayed, b.replayed].filter(Boolean)).toHaveLength(1);

      const count = await db.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM exploration_tasks',
      );
      expect(Number(count.rows[0]?.count)).toBe(1);

      const events = await tasks.listEvents('ws_1', a.task.id, 10);
      expect(events.filter((entry) => entry.type === 'CREATED')).toHaveLength(1);
    });

    it('applies exactly one of two concurrent guarded transitions', async () => {
      const { task } = await createTask();
      const at = Date.now();

      const results = await Promise.all([
        tasks.transition('ws_1', task.id, {
          from: ['QUEUED'],
          to: 'INITIALIZING',
          at,
          event: event('ASSIGNED', 'QUEUED', 'INITIALIZING', at),
        }),
        tasks.transition('ws_1', task.id, {
          from: ['QUEUED'],
          to: 'PAUSED',
          at,
          patch: { pausedAt: at },
          event: event('PAUSED', 'QUEUED', 'PAUSED', at),
        }),
      ]);

      const winners = results.filter((row) => row !== null);
      expect(winners).toHaveLength(1);

      const stored = await tasks.findById('ws_1', task.id);
      expect(stored?.explorationStatus).toBe(winners[0]?.explorationStatus);
    });

    it('orders history by sequence when events share a timestamp', async () => {
      const at = 1_700_000_000_000;
      const { task } = await createTask({ createdAt: at, updatedAt: at });

      await tasks.transition('ws_1', task.id, {
        from: ['QUEUED'],
        to: 'INITIALIZING',
        at,
        event: event('ASSIGNED', 'QUEUED', 'INITIALIZING', at),
      });
      await tasks.transition('ws_1', task.id, {
        from: ['INITIALIZING'],
        to: 'RUNNING',
        at,
        event: event('STATUS_CHANGED', 'INITIALIZING', 'RUNNING', at),
      });

      const events = await tasks.listEvents('ws_1', task.id, 10);
      expect(events.map((entry) => entry.type)).toEqual([
        'STATUS_CHANGED',
        'ASSIGNED',
        'CREATED',
      ]);
      // A timestamp tie cannot reorder history: the sequence is authoritative.
      expect(events.map((entry) => entry.sequence)).toEqual([3, 2, 1]);
    });

    it('fences lease reclamation on the exact token and expiry', async () => {
      const t0 = 1_000_000;
      const { task } = await createTask({ createdAt: t0, updatedAt: t0 });
      const leaseId = 'lease_1';
      const expiresAt = t0 + 60_000;

      const assigned = await tasks.transition('ws_1', task.id, {
        from: ['QUEUED'],
        to: 'INITIALIZING',
        at: t0,
        patch: { leaseId, leaseExpiresAt: expiresAt, incrementAttempts: true },
        event: event('ASSIGNED', 'QUEUED', 'INITIALIZING', t0),
      });
      expect(assigned?.attempts).toBe(1);
      expect(assigned?.leaseExpiresAt).toBe(expiresAt);

      // A stale token matches nothing.
      expect(
        await tasks.transition('ws_1', task.id, {
          from: ['INITIALIZING'],
          to: 'QUEUED',
          at: expiresAt + 1,
          expectLease: { leaseId: 'lease_other', expiresAt },
          patch: { leaseId: null, leaseExpiresAt: null },
          event: event('LEASE_EXPIRED', 'INITIALIZING', 'QUEUED', expiresAt + 1),
        }),
      ).toBeNull();

      // A renewal moves the expiry forward.
      const renewed = await tasks.renewLease('ws_1', task.id, leaseId, expiresAt + 60_000, {
        type: 'LEASE_RENEWED',
        fromStatus: null,
        toStatus: null,
        actorAgentId: null,
        createdAt: t0 + 30_000,
      });
      expect(renewed?.leaseExpiresAt).toBe(expiresAt + 60_000);

      // The original expiry is now stale even though the token still matches.
      expect(
        await tasks.transition('ws_1', task.id, {
          from: ['INITIALIZING'],
          to: 'QUEUED',
          at: expiresAt + 60_001,
          expectLease: { leaseId, expiresAt },
          patch: { leaseId: null, leaseExpiresAt: null },
          event: event('LEASE_EXPIRED', 'INITIALIZING', 'QUEUED', expiresAt + 60_001),
        }),
      ).toBeNull();

      // The current expiry and token do reclaim.
      const reclaimed = await tasks.transition('ws_1', task.id, {
        from: ['INITIALIZING'],
        to: 'QUEUED',
        at: expiresAt + 60_001,
        expectLease: { leaseId, expiresAt: expiresAt + 60_000 },
        patch: { assignedAgentId: null, leaseId: null, leaseExpiresAt: null },
        event: event('LEASE_EXPIRED', 'INITIALIZING', 'QUEUED', expiresAt + 60_001),
      });
      expect(reclaimed?.explorationStatus).toBe('QUEUED');
      expect(reclaimed?.leaseId).toBeNull();
      expect(reclaimed?.leaseExpiresAt).toBeNull();
    });

    it('paginates newest-first without gaps or duplicates', async () => {
      const ids: string[] = [];
      for (let index = 0; index < 5; index += 1) {
        const { task } = await createTask({
          createdAt: 1000 + index,
          updatedAt: 1000 + index,
          name: `Task ${index}`,
        });
        ids.push(task.id);
      }

      const seen: string[] = [];
      let cursor: { createdAt: number; id: string } | null = null;
      for (let page = 0; page < 5; page += 1) {
        const result = await tasks.list({ workspaceId: 'ws_1', limit: 2, cursor });
        seen.push(...result.tasks.map((entry) => entry.id));
        cursor = result.nextCursor;
        if (!cursor) break;
      }

      expect(seen).toEqual([...ids].reverse());
      expect(new Set(seen).size).toBe(ids.length);
    });

    it('assigns distinct monotonic sequences to concurrent checkpoints', async () => {
      const t0 = 2_000_000;
      const { task } = await createTask({ createdAt: t0, updatedAt: t0 });
      const leaseId = 'lease_ckpt';

      await tasks.transition('ws_1', task.id, {
        from: ['QUEUED'],
        to: 'INITIALIZING',
        at: t0,
        patch: { leaseId, leaseExpiresAt: t0 + 60_000, incrementAttempts: true },
        event: event('ASSIGNED', 'QUEUED', 'INITIALIZING', t0),
      });
      await tasks.transition('ws_1', task.id, {
        from: ['INITIALIZING'],
        to: 'RUNNING',
        at: t0 + 1,
        event: event('STATUS_CHANGED', 'INITIALIZING', 'RUNNING', t0 + 1),
      });

      const results = await Promise.all(
        Array.from({ length: 5 }, (_, index) =>
          tasks.appendCheckpoint({
            id: `ckpt_${index}`,
            workspaceId: 'ws_1',
            taskId: task.id,
            label: `frontier-${index}`,
            state: { index },
            at: t0 + 10 + index,
            leaseId,
            actorUserId: 'usr_1',
          }),
        ),
      );

      expect(results.filter((result) => result === null)).toHaveLength(0);

      const sequences = results
        .map((result) => result?.checkpoint.sequence ?? -1)
        .sort((a, b) => a - b);
      expect(sequences).toEqual([1, 2, 3, 4, 5]);

      const stored = await tasks.listCheckpoints('ws_1', task.id, 10);
      expect(stored.map((checkpoint) => checkpoint.sequence)).toEqual([5, 4, 3, 2, 1]);
    });

    it('rejects states and budgets the schema does not allow', async () => {
      await expect(createTask({ explorationStatus: 'EXPLODING' as never })).rejects.toThrow();
      await expect(createTask({ processingStatus: 'DONE' as never })).rejects.toThrow();
      await expect(createTask({ maxAttempts: 0 })).rejects.toThrow();
      await expect(createTask({ attempts: 5, maxAttempts: 3 })).rejects.toThrow();
    });

    it('never exposes a task across workspace boundaries', async () => {
      await seedWorkspace('ws_2');
      const { task } = await createTask();
      const at = Date.now();

      expect(await tasks.findById('ws_2', task.id)).toBeNull();
      expect((await tasks.list({ workspaceId: 'ws_2', limit: 10 })).tasks).toHaveLength(0);

      expect(
        await tasks.transition('ws_2', task.id, {
          from: ['QUEUED'],
          to: 'CANCELLED',
          at,
          patch: { cancelledAt: at },
          event: event('CANCELLED', 'QUEUED', 'CANCELLED', at),
        }),
      ).toBeNull();

      expect((await tasks.findById('ws_1', task.id))?.explorationStatus).toBe('QUEUED');
    });

    it('cascades events and checkpoints when a task is deleted', async () => {
      const { task } = await createTask();
      const at = Date.now();

      await tasks.transition('ws_1', task.id, {
        from: ['QUEUED'],
        to: 'PAUSED',
        at,
        patch: { pausedAt: at },
        event: event('PAUSED', 'QUEUED', 'PAUSED', at),
      });
      const checkpoint = await tasks.appendCheckpoint({
        id: 'ckpt_cascade',
        workspaceId: 'ws_1',
        taskId: task.id,
        label: 'paused',
        state: { frontier: [] },
        at: at + 1,
        actorUserId: 'usr_1',
      });
      expect(checkpoint).not.toBeNull();

      await db.query('DELETE FROM exploration_tasks WHERE workspace_id = $1 AND id = $2', [
        'ws_1',
        task.id,
      ]);

      const events = await db.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM exploration_task_events WHERE task_id = $1',
        [task.id],
      );
      const checkpoints = await db.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM exploration_task_checkpoints WHERE task_id = $1',
        [task.id],
      );
      expect(Number(events.rows[0]?.count)).toBe(0);
      expect(Number(checkpoints.rows[0]?.count)).toBe(0);
    });

    it('finds only active tasks whose lease has expired', async () => {
      const t0 = 3_000_000;
      const running = await createTask({ createdAt: t0, updatedAt: t0 });
      const queued = await createTask({ createdAt: t0 + 1, updatedAt: t0 + 1 });

      await tasks.transition('ws_1', running.task.id, {
        from: ['QUEUED'],
        to: 'INITIALIZING',
        at: t0,
        patch: { leaseId: 'lease_1', leaseExpiresAt: t0 + 1000, incrementAttempts: true },
        event: event('ASSIGNED', 'QUEUED', 'INITIALIZING', t0),
      });

      expect(await tasks.findExpiredLeases(t0 + 999, 10)).toHaveLength(0);

      const expired = await tasks.findExpiredLeases(t0 + 1000, 10);
      expect(expired.map((entry) => entry.id)).toEqual([running.task.id]);
      expect(expired[0]?.workspaceId).toBe('ws_1');
      expect(expired.map((entry) => entry.id)).not.toContain(queued.task.id);
    });

    it('moves processing status without touching exploration', async () => {
      const { task } = await createTask({ explorationStatus: 'COMPLETED' });
      const t0 = Date.now();

      const queued = await tasks.transitionProcessing('ws_1', task.id, {
        from: ['NOT_STARTED'],
        to: 'QUEUED',
        at: t0,
        event: event('PROCESSING_STATUS_CHANGED', null, null, t0, { to: 'QUEUED' }),
      });
      expect(queued?.processingStatus).toBe('QUEUED');
      expect(queued?.explorationStatus).toBe('COMPLETED');

      const failed = await tasks.transitionProcessing('ws_1', task.id, {
        from: ['QUEUED'],
        to: 'FAILED',
        at: t0 + 1,
        event: event('PROCESSING_STATUS_CHANGED', null, null, t0 + 1, { to: 'FAILED' }),
      });
      expect(failed?.processingStatus).toBe('FAILED');

      const retried = await tasks.transitionProcessing('ws_1', task.id, {
        from: ['FAILED'],
        to: 'QUEUED',
        at: t0 + 2,
        event: event('PROCESSING_STATUS_CHANGED', null, null, t0 + 2, { to: 'QUEUED' }),
      });
      expect(retried?.processingStatus).toBe('QUEUED');
      // The whole point of the split: retrying the pipeline never re-queues
      // the exploration.
      expect(retried?.explorationStatus).toBe('COMPLETED');

      expect(
        await tasks.transitionProcessing('ws_1', task.id, {
          from: ['NOT_STARTED'],
          to: 'QUEUED',
          at: t0 + 3,
          event: event('PROCESSING_STATUS_CHANGED', null, null, t0 + 3, { to: 'QUEUED' }),
        }),
      ).toBeNull();
    });

    it('persists job type, acknowledgement, progress, and pending dispatch for another replica', async () => {
      const t0 = 2_000_000;
      const agent = await agents.create(makeAgent());
      const { task } = await createTask({
        jobType: 'TEST',
        startUrl: 'https://test-job.luxray.invalid/',
        createdAt: t0,
        updatedAt: t0,
      });
      const leaseId = 'lease_m3';
      const expiresAt = t0 + 60_000;

      const assigned = await tasks.transition('ws_1', task.id, {
        from: ['QUEUED'],
        to: 'INITIALIZING',
        at: t0,
        patch: {
          assignedAgentId: agent.id,
          leaseId,
          leaseExpiresAt: expiresAt,
          acknowledgedAt: null,
          progress: null,
          incrementAttempts: true,
          startedAt: t0,
        },
        event: event('ASSIGNED', 'QUEUED', 'INITIALIZING', t0, { agentId: agent.id }),
      });

      expect(assigned?.jobType).toBe('TEST');
      expect(assigned?.acknowledgedAt).toBeNull();
      expect(assigned?.progress).toBeNull();

      const pending = await tasks.findPendingAssignments(agent.id, t0 + 1, 10);
      expect(pending.map((entry) => entry.id)).toEqual([task.id]);

      // A stale token cannot acknowledge or write progress.
      expect(
        await tasks.acknowledgeLease('ws_1', task.id, 'lease_other', t0 + 2, {
          type: 'ACKNOWLEDGED',
          fromStatus: 'INITIALIZING',
          toStatus: 'RUNNING',
          createdAt: t0 + 2,
        }),
      ).toBeNull();

      const acknowledged = await tasks.acknowledgeLease('ws_1', task.id, leaseId, t0 + 2, {
        type: 'ACKNOWLEDGED',
        fromStatus: 'INITIALIZING',
        toStatus: 'RUNNING',
        createdAt: t0 + 2,
      });
      expect(acknowledged?.explorationStatus).toBe('RUNNING');
      expect(acknowledged?.acknowledgedAt).toBe(t0 + 2);

      // Acknowledged work is no longer replayed on reconnect.
      expect(await tasks.findPendingAssignments(agent.id, t0 + 3, 10)).toHaveLength(0);

      const progress = { percent: 55, message: 'halfway', updatedAt: t0 + 5 };
      const progressed = await tasks.updateProgress(
        'ws_1',
        task.id,
        leaseId,
        progress,
        expiresAt + 30_000,
        {
          type: 'PROGRESS_REPORTED',
          fromStatus: null,
          toStatus: null,
          createdAt: t0 + 5,
        },
      );
      expect(progressed?.progress).toEqual(progress);
      expect(progressed?.leaseExpiresAt).toBe(expiresAt + 30_000);

      const otherDb = new DatabaseService(testConfig({ databaseUrl }));
      try {
        const other = new PostgresTaskRepository(otherDb);
        const loaded = await other.findById('ws_1', task.id);
        expect(loaded?.jobType).toBe('TEST');
        expect(loaded?.acknowledgedAt).toBe(t0 + 2);
        expect(loaded?.progress).toEqual(progress);
      } finally {
        await otherDb.onModuleDestroy();
      }
    });
  });
});
