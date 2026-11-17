import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AgentsService } from '../services/agents.service';
import { AgentCryptoService } from '../services/agent-crypto.service';
import { InMemoryAgentRepository } from '../storage/in-memory-agent.repository';
import { testConfig } from '../../../test-support/test-config';

const WORKSPACE = 'ws_test_1';
const USER = 'usr_test_1';

function registration(overrides: Record<string, unknown> = {}) {
  return {
    workspaceId: WORKSPACE,
    name: 'Developer Laptop',
    platform: 'darwin',
    arch: 'arm64',
    version: '0.1.0',
    ...overrides,
  } as never;
}

describe('AgentsService', () => {
  let service: AgentsService;
  let repository: InMemoryAgentRepository;
  let cryptoService: AgentCryptoService;

  beforeEach(() => {
    repository = new InMemoryAgentRepository();
    cryptoService = new AgentCryptoService();
    service = new AgentsService(repository, cryptoService, testConfig());
  });

  describe('Registration & credentials', () => {
    it('registers an agent and returns a safe DTO plus the one-time token', async () => {
      const result = await service.registerAgent(registration(), USER);

      expect(result.token).toMatch(/^lux_agt_[a-f0-9]{64}$/);
      expect(result.agent.id).toBeTruthy();
      expect(result.agent.status).toBe('REGISTERED');
      expect(result.agent.workspaceId).toBe(WORKSPACE);
      expect(result.agent.userId).toBe(USER);
      expect(result.agent.credential.keyPrefix).toBe(result.token.slice(0, 16));
    });

    it('never exposes the token or its hash on the serialized agent', async () => {
      const result = await service.registerAgent(registration(), USER);
      const serialized = JSON.stringify(result.agent);

      expect(serialized).not.toContain(result.token);
      expect(serialized.toLowerCase()).not.toContain('tokenhash');
    });

    it('stores only the hash of the token', async () => {
      const result = await service.registerAgent(registration(), USER);
      const stored = await repository.findById(result.agent.id);

      expect(stored?.tokenHash).toBe(cryptoService.hashToken(result.token));
      expect(stored?.tokenHash).not.toBe(result.token);
    });

    it('rejects a non-string name instead of throwing a TypeError', async () => {
      await expect(service.registerAgent(registration({ name: 123 }), USER)).rejects.toThrow(
        ConflictException,
      );
    });

    it('rejects an over-long name', async () => {
      await expect(
        service.registerAgent(registration({ name: 'x'.repeat(101) }), USER),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects oversized metadata', async () => {
      await expect(
        service.registerAgent(
          registration({ metadata: { blob: 'x'.repeat(5000) } }),
          USER,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('enforces the per-workspace agent cap', async () => {
      const limited = new AgentsService(repository, cryptoService, testConfig({ maxAgentsPerWorkspace: 2 }));
      await limited.registerAgent(registration({ name: 'one' }), USER);
      await limited.registerAgent(registration({ name: 'two' }), USER);

      await expect(limited.registerAgent(registration({ name: 'three' }), USER)).rejects.toThrow(
        ConflictException,
      );
    });
  });

  describe('authenticateToken', () => {
    it('accepts a valid token and rejects a malformed one', async () => {
      const { agent, token } = await service.registerAgent(registration(), USER);

      const authenticated = await service.authenticateToken(token);
      expect(authenticated.id).toBe(agent.id);

      await expect(service.authenticateToken('lux_agt_deadbeef')).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('rejects a revoked agent even with a previously valid token', async () => {
      const { agent, token } = await service.registerAgent(registration(), USER);
      await service.revokeAgent(WORKSPACE, agent.id, USER);

      await expect(service.authenticateToken(token)).rejects.toThrow(ForbiddenException);
    });
  });

  describe('connection state fencing', () => {
    it('marks the agent CONNECTED on connection', async () => {
      const { agent } = await service.registerAgent(registration(), USER);
      const connected = await service.recordConnection(agent.id, 'conn_1');

      expect(connected.status).toBe('CONNECTED');
      expect(connected.activeConnectionId).toBe('conn_1');
      expect(connected.activeConnectionGeneration).toBe(1);
    });

    it('fences out heartbeats from a superseded connection', async () => {
      const { agent } = await service.registerAgent(registration(), USER);
      await service.recordConnection(agent.id, 'conn_1');
      await service.recordConnection(agent.id, 'conn_2');
      await service.recordDisconnection(agent.id, 'conn_2');

      await expect(service.recordHeartbeat(agent.id, 'conn_1')).rejects.toThrow(
        ForbiddenException,
      );

      const stored = await repository.findById(agent.id);
      expect(stored?.status).toBe('DISCONNECTED');
      expect(stored?.activeConnectionId).toBeNull();
    });

    it('accepts heartbeats from the active connection', async () => {
      const { agent } = await service.registerAgent(registration(), USER);
      await service.recordConnection(agent.id, 'conn_1');

      const heartbeat = await service.recordHeartbeat(agent.id, 'conn_1');
      expect(heartbeat.status).toBe('CONNECTED');
    });

    it('ignores a disconnect for a connection that is no longer active', async () => {
      const { agent } = await service.registerAgent(registration(), USER);
      await service.recordConnection(agent.id, 'conn_1');
      await service.recordConnection(agent.id, 'conn_2');

      const result = await service.recordDisconnection(agent.id, 'conn_1');
      expect(result).toBeNull();

      const stored = await repository.findById(agent.id);
      expect(stored?.status).toBe('CONNECTED');
      expect(stored?.activeConnectionId).toBe('conn_2');
    });
  });

  describe('restart reconciliation', () => {
    it('clears CONNECTED status and active connection ids at startup', async () => {
      const { agent } = await service.registerAgent(registration(), USER);
      await service.recordConnection(agent.id, 'conn_1');

      await service.reconcileServerRestart();

      const stored = await repository.findById(agent.id);
      expect(stored?.status).toBe('DISCONNECTED');
      expect(stored?.activeConnectionId).toBeNull();
    });

    it('does not touch revoked agents', async () => {
      const { agent } = await service.registerAgent(registration(), USER);
      await service.recordConnection(agent.id, 'conn_1');
      await service.revokeAgent(WORKSPACE, agent.id, USER);

      await service.reconcileServerRestart();

      const stored = await repository.findById(agent.id);
      expect(stored?.status).toBe('REVOKED');
    });
  });

  describe('credential rotation', () => {
    it('issues a new token, invalidates the old one, and drops the live binding', async () => {
      const { agent, token } = await service.registerAgent(registration(), USER);
      await service.recordConnection(agent.id, 'conn_1');

      const rotated = await service.rotateCredentials(WORKSPACE, agent.id, USER);
      expect(rotated.token).not.toBe(token);
      expect(rotated.agent.status).toBe('DISCONNECTED');

      await expect(service.authenticateToken(token)).rejects.toThrow(ForbiddenException);
      const authenticated = await service.authenticateToken(rotated.token);
      expect(authenticated.id).toBe(agent.id);

      const stored = await repository.findById(agent.id);
      expect(stored?.activeConnectionId).toBeNull();
      expect(stored?.status).toBe('DISCONNECTED');
    });

    it('refuses to rotate a revoked agent', async () => {
      const { agent } = await service.registerAgent(registration(), USER);
      await service.revokeAgent(WORKSPACE, agent.id, USER);

      await expect(service.rotateCredentials(WORKSPACE, agent.id, USER)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('notifies rotation listeners', async () => {
      const { agent } = await service.registerAgent(registration(), USER);
      const seen: string[] = [];
      service.onRotate((id) => seen.push(id));

      await service.rotateCredentials(WORKSPACE, agent.id, USER);
      expect(seen).toEqual([agent.id]);
    });
  });

  describe('revocation', () => {
    it('revokes once, notifies listeners, and is idempotent', async () => {
      const { agent } = await service.registerAgent(registration(), USER);
      const seen: string[] = [];
      service.onRevoke((id) => seen.push(id));

      const first = await service.revokeAgent(WORKSPACE, agent.id, USER);
      expect(first.status).toBe('REVOKED');
      expect(first.revokedAt).toBeDefined();

      const second = await service.revokeAgent(WORKSPACE, agent.id, USER);
      expect(second.status).toBe('REVOKED');
      expect(seen).toEqual([agent.id]);
    });

    it('does not revoke an agent from another workspace', async () => {
      const { agent } = await service.registerAgent(registration(), USER);

      await expect(service.revokeAgent('ws_other', agent.id, USER)).rejects.toThrow(
        NotFoundException,
      );

      const stored = await repository.findById(agent.id);
      expect(stored?.status).not.toBe('REVOKED');
    });
  });

  describe('queries', () => {
    it('lists only agents belonging to the requested workspace', async () => {
      await service.registerAgent(registration({ name: 'mine' }), USER);
      await service.registerAgent(registration({ workspaceId: 'ws_other', name: 'theirs' }), USER);

      const agents = await service.listAgents(WORKSPACE);
      expect(agents.map((a) => a.name)).toEqual(['mine']);
    });

    it('throws NotFoundException for an unknown agent', async () => {
      await expect(service.getAgent(WORKSPACE, 'missing')).rejects.toThrow(NotFoundException);
    });
  });
});
