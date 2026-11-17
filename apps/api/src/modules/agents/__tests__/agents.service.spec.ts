import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AgentsService } from '../services/agents.service';
import { AgentCryptoService } from '../services/agent-crypto.service';
import { InMemoryAgentRepository } from '../storage/in-memory-agent.repository';

describe('AgentsService', () => {
  let service: AgentsService;
  let repository: InMemoryAgentRepository;
  let cryptoService: AgentCryptoService;

  beforeEach(() => {
    repository = new InMemoryAgentRepository();
    cryptoService = new AgentCryptoService();
    service = new AgentsService(repository, cryptoService);
  });

  describe('Registration & Credentials', () => {
    it('should register a new agent and return safe DTO + secret token', async () => {
      const res = await service.registerAgent(
        {
          workspaceId: 'ws_test_1',
          name: 'Developer Laptop',
          platform: 'darwin',
          arch: 'arm64',
          version: '0.1.0',
        },
        'user_123',
      );

      expect(res.agent).toBeDefined();
      expect(res.agent.id).toBeDefined();
      expect(res.agent.name).toBe('Developer Laptop');
      expect(res.agent.workspaceId).toBe('ws_test_1');
      expect(res.agent.userId).toBe('user_123');
      expect(res.agent.status).toBe('REGISTERED');
      expect(res.token).toMatch(/^lux_agt_[a-f0-9]{64}$/);
      expect((res.agent as any).tokenHash).toBeUndefined();
    });

    it('should reject registration if workspaceId or name is missing', async () => {
      await expect(
        service.registerAgent(
          {
            workspaceId: '',
            name: 'Device',
            platform: 'linux',
            arch: 'x64',
            version: '0.1.0',
          },
          'user_123',
        ),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('Authentication & Token Verification', () => {
    it('should authenticate with a valid secret token', async () => {
      const reg = await service.registerAgent(
        {
          workspaceId: 'ws_test_1',
          name: 'Device 1',
          platform: 'darwin',
          arch: 'arm64',
          version: '0.1.0',
        },
        'user_123',
      );

      const agent = await service.authenticateToken(reg.token);
      expect(agent).toBeDefined();
      expect(agent.id).toBe(reg.agent.id);
    });

    it('should reject authentication with malformed or invalid token length', async () => {
      await expect(
        service.authenticateToken('lux_agt_invalid_short'),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        service.authenticateToken('wrong_prefix_' + 'a'.repeat(64)),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        service.authenticateToken('lux_agt_' + 'z'.repeat(64)), // non-hex
      ).rejects.toThrow(ForbiddenException);
    });

    it('should reject authentication with empty token', async () => {
      await expect(service.authenticateToken('')).rejects.toThrow(ForbiddenException);
    });
  });

  describe('Credential Rotation', () => {
    it('should rotate credentials, invalidate the old token, and authenticate with the new token', async () => {
      const reg = await service.registerAgent(
        { workspaceId: 'ws_rot', name: 'Rotating Device', platform: 'linux', arch: 'x64', version: '0.1.0' },
        'user_1',
      );

      const oldToken = reg.token;
      const initialAuth = await service.authenticateToken(oldToken);
      expect(initialAuth.id).toBe(reg.agent.id);

      // Rotate credentials
      const rotated = await service.rotateCredentials('ws_rot', reg.agent.id, 'user_1');
      expect(rotated.token).not.toBe(oldToken);
      expect(rotated.agent.id).toBe(reg.agent.id);

      // Old token must now fail
      await expect(service.authenticateToken(oldToken)).rejects.toThrow(ForbiddenException);

      // New token must authenticate successfully
      const newAuth = await service.authenticateToken(rotated.token);
      expect(newAuth.id).toBe(reg.agent.id);
    });

    it('should reject credential rotation for a revoked agent', async () => {
      const reg = await service.registerAgent(
        { workspaceId: 'ws_rot', name: 'Revoked Device', platform: 'linux', arch: 'x64', version: '0.1.0' },
        'user_1',
      );

      await service.revokeAgent('ws_rot', reg.agent.id, 'admin');

      await expect(
        service.rotateCredentials('ws_rot', reg.agent.id, 'admin'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('Connection Fencing & Stale Callback Protection', () => {
    it('should ignore stale disconnection event when newer connection exists', async () => {
      const reg = await service.registerAgent(
        { workspaceId: 'ws_fence', name: 'Fenced Device', platform: 'darwin', arch: 'arm64', version: '0.1.0' },
        'user_1',
      );

      // Connect session 1
      await service.recordConnection(reg.agent.id, 'conn_session_1');
      let agent = await repository.findById(reg.agent.id);
      expect(agent?.status).toBe('CONNECTED');
      expect(agent?.activeConnectionId).toBe('conn_session_1');

      // Rapidly reconnect with session 2
      await service.recordConnection(reg.agent.id, 'conn_session_2');
      agent = await repository.findById(reg.agent.id);
      expect(agent?.status).toBe('CONNECTED');
      expect(agent?.activeConnectionId).toBe('conn_session_2');

      // Stale close event for session 1 arrives
      await service.recordDisconnection(reg.agent.id, 'conn_session_1');
      agent = await repository.findById(reg.agent.id);
      // Status must remain CONNECTED because session 2 is active!
      expect(agent?.status).toBe('CONNECTED');
      expect(agent?.activeConnectionId).toBe('conn_session_2');

      // Close event for session 2 arrives
      await service.recordDisconnection(reg.agent.id, 'conn_session_2');
      agent = await repository.findById(reg.agent.id);
      expect(agent?.status).toBe('DISCONNECTED');
      expect(agent?.activeConnectionId).toBeNull();
    });
  });

  describe('Tenant Isolation & Revocation', () => {
    it('should list only agents within the requested workspace', async () => {
      await service.registerAgent(
        { workspaceId: 'ws_A', name: 'Agent A1', platform: 'linux', arch: 'x64', version: '0.1.0' },
        'user_1',
      );
      await service.registerAgent(
        { workspaceId: 'ws_A', name: 'Agent A2', platform: 'linux', arch: 'x64', version: '0.1.0' },
        'user_1',
      );
      await service.registerAgent(
        { workspaceId: 'ws_B', name: 'Agent B1', platform: 'win32', arch: 'x64', version: '0.1.0' },
        'user_2',
      );

      const agentsA = await service.listAgents('ws_A');
      const agentsB = await service.listAgents('ws_B');

      expect(agentsA.length).toBe(2);
      expect(agentsB.length).toBe(1);
    });

    it('should prevent cross-tenant agent retrieval and revocation', async () => {
      const regA = await service.registerAgent(
        { workspaceId: 'ws_A', name: 'Agent A', platform: 'darwin', arch: 'arm64', version: '0.1.0' },
        'user_1',
      );

      await expect(service.getAgent('ws_B', regA.agent.id)).rejects.toThrow(NotFoundException);
      await expect(service.revokeAgent('ws_B', regA.agent.id, 'user_2')).rejects.toThrow(NotFoundException);
    });

    it('should immediately disallow authentication when agent is revoked', async () => {
      const reg = await service.registerAgent(
        { workspaceId: 'ws_A', name: 'Agent A', platform: 'darwin', arch: 'arm64', version: '0.1.0' },
        'user_1',
      );

      await service.revokeAgent('ws_A', reg.agent.id, 'admin');

      await expect(service.authenticateToken(reg.token)).rejects.toThrow(ForbiddenException);
    });
  });
});
