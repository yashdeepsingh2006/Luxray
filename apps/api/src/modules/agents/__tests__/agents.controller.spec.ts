import { UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { AgentsController } from '../controllers/agents.controller';
import { AgentsService } from '../services/agents.service';
import { AgentCryptoService } from '../services/agent-crypto.service';
import { InMemoryAgentRepository } from '../storage/in-memory-agent.repository';
import { TenantAuthGuard } from '../guards/tenant-auth.guard';

describe('AgentsController & TenantAuthGuard', () => {
  let controller: AgentsController;
  let service: AgentsService;
  let guard: TenantAuthGuard;

  beforeEach(() => {
    const repo = new InMemoryAgentRepository();
    const cryptoService = new AgentCryptoService();
    service = new AgentsService(repo, cryptoService);
    controller = new AgentsController(service);
    guard = new TenantAuthGuard();
  });

  function createMockExecutionContext(
    method: string,
    path: string,
    params: Record<string, string>,
    headers: Record<string, string>,
  ) {
    const req: any = {
      method,
      path,
      params,
      headers,
    };
    return {
      switchToHttp: () => ({
        getRequest: () => req,
      }),
    } as any;
  }

  describe('TenantAuthGuard Authorization', () => {
    it('should reject unauthenticated requests with 401 Unauthorized', () => {
      const ctx = createMockExecutionContext(
        'GET',
        '/v1/workspaces/ws_alpha/agents',
        { workspaceId: 'ws_alpha' },
        {},
      );

      expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
    });

    it('should reject cross-tenant access with 403 Forbidden', () => {
      // User belongs only to ws_beta, attempting to access ws_alpha
      const ctx = createMockExecutionContext(
        'GET',
        '/v1/workspaces/ws_alpha/agents',
        { workspaceId: 'ws_alpha' },
        {
          'x-user-id': 'usr_intruder',
          'x-user-workspaces': 'ws_beta,ws_gamma',
        },
      );

      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    });

    it('should reject viewer role from registering an agent (403 Forbidden)', () => {
      const ctx = createMockExecutionContext(
        'POST',
        '/v1/workspaces/ws_alpha/agents/register',
        { workspaceId: 'ws_alpha' },
        {
          'x-user-id': 'usr_viewer',
          'x-user-workspaces': 'ws_alpha',
          'x-user-role': 'viewer',
        },
      );

      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    });

    it('should reject viewer role from revoking an agent (403 Forbidden)', () => {
      const ctx = createMockExecutionContext(
        'DELETE',
        '/v1/workspaces/ws_alpha/agents/agent_123',
        { workspaceId: 'ws_alpha', agentId: 'agent_123' },
        {
          'x-user-id': 'usr_viewer',
          'x-user-workspaces': 'ws_alpha',
          'x-user-role': 'viewer',
        },
      );

      expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    });

    it('should allow admin role to register and revoke agents', () => {
      const ctxPost = createMockExecutionContext(
        'POST',
        '/v1/workspaces/ws_alpha/agents/register',
        { workspaceId: 'ws_alpha' },
        {
          'x-user-id': 'usr_admin',
          'x-user-workspaces': 'ws_alpha',
          'x-user-role': 'admin',
        },
      );
      expect(guard.canActivate(ctxPost)).toBe(true);

      const ctxDelete = createMockExecutionContext(
        'DELETE',
        '/v1/workspaces/ws_alpha/agents/agent_123',
        { workspaceId: 'ws_alpha', agentId: 'agent_123' },
        {
          'x-user-id': 'usr_admin',
          'x-user-workspaces': 'ws_alpha',
          'x-user-role': 'admin',
        },
      );
      expect(guard.canActivate(ctxDelete)).toBe(true);
    });
  });

  describe('Controller Operations', () => {
    it('should register and rotate credentials through controller', async () => {
      const mockReq: any = {
        headers: { 'x-user-id': 'usr_admin' },
        user: { id: 'usr_admin', role: 'admin', workspaceId: 'ws_test' },
      };

      const reg = await controller.register(
        'ws_test',
        {
          name: 'Controller Device',
          platform: 'darwin',
          arch: 'arm64',
          version: '0.1.0',
        },
        mockReq,
      );

      expect(reg.agent.id).toBeDefined();
      expect(reg.token).toBeDefined();

      // Rotate credentials
      const rotated = await controller.rotateCredentials('ws_test', reg.agent.id, mockReq);
      expect(rotated.agent.id).toBe(reg.agent.id);
      expect(rotated.token).toBeDefined();
      expect(rotated.token).not.toBe(reg.token);

      // Verify listing returns agent
      const list = await controller.list('ws_test');
      expect(list.agents.length).toBe(1);
      expect(list.agents[0]?.id).toBe(reg.agent.id);

      // Revoke agent
      const revoked = await controller.revoke('ws_test', reg.agent.id, mockReq);
      expect(revoked.agent.status).toBe('REVOKED');
    });
  });
});
