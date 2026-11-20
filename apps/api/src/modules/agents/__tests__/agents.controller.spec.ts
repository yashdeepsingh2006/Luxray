import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { WorkspaceRole } from '@luxray/shared';
import { AgentsController } from '../controllers/agents.controller';
import { AgentsService } from '../services/agents.service';
import { AgentCryptoService } from '../services/agent-crypto.service';
import { InMemoryAgentRepository } from '../storage/in-memory-agent.repository';
import { InMemoryIdentityRepository } from '../../identity/in-memory-identity.repository';
import { JwtService } from '../../identity/jwt.service';
import { WorkspaceAccessGuard } from '../../identity/workspace-access.guard';
import { MIN_ROLE_KEY } from '../../identity/min-role.decorator';
import type { AuthenticatedPrincipal } from '../../identity/domain';
import { testConfig, testJwtConfig } from '../../../test-support/test-config';

const WORKSPACE = 'ws_alpha';
const OTHER_WORKSPACE = 'ws_victim';
const USER = 'usr_alpha';

interface RequestStub {
  params: Record<string, string>;
  headers: Record<string, string | undefined>;
  principal?: AuthenticatedPrincipal;
}

function createContext(
  req: RequestStub,
  minRole?: WorkspaceRole,
): ExecutionContext {
  const handler = function handlerStub(): void {};
  if (minRole) {
    Reflect.defineMetadata(MIN_ROLE_KEY, minRole, handler);
  }

  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => handler,
    getClass: () => class ControllerStub {},
  } as unknown as ExecutionContext;
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

describe('WorkspaceAccessGuard', () => {
  let identity: InMemoryIdentityRepository;
  let jwt: JwtService;
  let guard: WorkspaceAccessGuard;

  beforeEach(async () => {
    identity = new InMemoryIdentityRepository();
    jwt = new JwtService(testJwtConfig());
    guard = new WorkspaceAccessGuard(jwt, new Reflector(), identity);

    await identity.createUser({
      id: USER,
      email: 'alpha@example.com',
      passwordHash: 'irrelevant',
      createdAt: Date.now(),
      disabledAt: null,
    });
    await identity.createWorkspace({
      id: WORKSPACE,
      name: 'Alpha',
      createdAt: Date.now(),
    });
    await identity.createWorkspace({
      id: OTHER_WORKSPACE,
      name: 'Victim',
      createdAt: Date.now(),
    });
  });

  async function grant(role: WorkspaceRole): Promise<void> {
    await identity.addMembership({
      workspaceId: WORKSPACE,
      userId: USER,
      role,
      createdAt: Date.now(),
    });
  }

  it('rejects a request with no bearer token', async () => {
    const ctx = createContext({ params: { workspaceId: WORKSPACE }, headers: {} });
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a junk bearer token', async () => {
    const ctx = createContext({
      params: { workspaceId: WORKSPACE },
      headers: bearer('literally-anything'),
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a token signed with a foreign secret', async () => {
    const attacker = new JwtService(testJwtConfig({ secret: 'x'.repeat(48) }));
    const ctx = createContext({
      params: { workspaceId: WORKSPACE },
      headers: bearer(attacker.sign({ id: USER, email: 'alpha@example.com' })),
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  // Regression for audit finding C-1: headers must never assert identity or role.
  it('ignores spoofed x-user-id and x-user-role headers', async () => {
    const ctx = createContext({
      params: { workspaceId: OTHER_WORKSPACE },
      headers: {
        'x-user-id': 'total-stranger',
        'x-user-role': 'owner',
        'x-user-workspaces': OTHER_WORKSPACE,
      },
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it('denies a valid token for a workspace the user does not belong to', async () => {
    await grant('owner');
    const ctx = createContext({
      params: { workspaceId: OTHER_WORKSPACE },
      headers: bearer(jwt.sign({ id: USER, email: 'alpha@example.com' })),
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });

  it('denies a workspace member whose role is below the requirement', async () => {
    await grant('viewer');
    const ctx = createContext(
      {
        params: { workspaceId: WORKSPACE },
        headers: bearer(jwt.sign({ id: USER, email: 'alpha@example.com' })),
      },
      'admin',
    );
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });

  it('admits a member at the required role and exposes the resolved principal', async () => {
    await grant('member');
    const req: RequestStub = {
      params: { workspaceId: WORKSPACE },
      headers: bearer(jwt.sign({ id: USER, email: 'alpha@example.com' })),
    };

    await expect(guard.canActivate(createContext(req, 'member'))).resolves.toBe(true);
    expect(req.principal).toEqual({
      id: USER,
      email: 'alpha@example.com',
      workspaceId: WORKSPACE,
      role: 'member',
    });
  });

  it('admits an admin through an admin gate and a viewer through the default gate', async () => {
    await grant('admin');
    const token = jwt.sign({ id: USER, email: 'alpha@example.com' });
    await expect(
      guard.canActivate(createContext({ params: { workspaceId: WORKSPACE }, headers: bearer(token) }, 'admin')),
    ).resolves.toBe(true);

    await identity.addMembership({
      workspaceId: OTHER_WORKSPACE,
      userId: USER,
      role: 'viewer',
      createdAt: Date.now(),
    });
    await expect(
      guard.canActivate(createContext({ params: { workspaceId: OTHER_WORKSPACE }, headers: bearer(token) })),
    ).resolves.toBe(true);
  });

  it('denies a token whose subject has no membership anywhere in the target workspace', async () => {
    const ctx = createContext({
      params: { workspaceId: WORKSPACE },
      headers: bearer(jwt.sign({ id: 'usr_deleted', email: 'gone@example.com' })),
    });
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });
});

describe('AgentsController', () => {
  let controller: AgentsController;
  let service: AgentsService;
  let repository: InMemoryAgentRepository;

  beforeEach(() => {
    repository = new InMemoryAgentRepository();
    service = new AgentsService(repository, new AgentCryptoService(), testConfig());
    controller = new AgentsController(service);
  });

  function principal(role: WorkspaceRole): AuthenticatedPrincipal {
    return { id: USER, email: 'alpha@example.com', workspaceId: WORKSPACE, role };
  }

  it('registers into the path workspace and attributes it to the token subject', async () => {
    const response = await controller.register(
      WORKSPACE,
      { name: 'Laptop', platform: 'linux', arch: 'x64', version: '0.1.0' },
      principal('member'),
    );

    expect(response.agent.workspaceId).toBe(WORKSPACE);
    expect(response.agent.userId).toBe(USER);
    expect(response.token).toMatch(/^lux_agt_/);
  });

  it('lists only the requested workspace', async () => {
    await service.registerAgent(
      { workspaceId: WORKSPACE, name: 'mine', platform: 'linux', arch: 'x64', version: '1.0.0' },
      USER,
    );
    await service.registerAgent(
      { workspaceId: 'ws_other', name: 'theirs', platform: 'linux', arch: 'x64', version: '1.0.0' },
      USER,
    );

    const { agents } = await controller.list(WORKSPACE);
    expect(agents.map((agent) => agent.name)).toEqual(['mine']);
  });

  it('revokes an agent in the workspace', async () => {
    const { agent } = await service.registerAgent(
      { workspaceId: WORKSPACE, name: 'Laptop', platform: 'linux', arch: 'x64', version: '1.0.0' },
      USER,
    );

    const response = await controller.revoke(WORKSPACE, agent.id, principal('admin'));
    expect(response.agent.status).toBe('REVOKED');
  });
});
