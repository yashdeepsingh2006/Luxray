import * as crypto from 'node:crypto';
import { DatabaseService } from '../database.service';
import { PostgresIdentityRepository } from '../../modules/identity/postgres-identity.repository';
import { EmailAlreadyRegisteredError } from '../../modules/identity/domain';
import { PostgresAgentRepository } from '../../modules/agents/storage/postgres-agent.repository';
import { AgentEntity } from '../../modules/agents/domain/agent.entity';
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

    await db.query('TRUNCATE agents, workspace_members, workspaces, users CASCADE');
  });

  async function seedUser(id = 'usr_1'): Promise<void> {
    await identity.createUser({
      id,
      email: `${id}@example.com`,
      passwordHash: 'scrypt$placeholder',
      createdAt: Date.now(),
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
          user: { id: 'usr_2', email: 'USR_1@example.com', passwordHash: 'h', createdAt: 1 },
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
        user: { id: 'usr_3', email: 'new@example.com', passwordHash: 'h', createdAt: 1 },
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
});
