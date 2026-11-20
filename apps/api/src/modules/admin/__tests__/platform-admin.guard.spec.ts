import { NotFoundException, type ExecutionContext } from '@nestjs/common';
import { testConfig, testJwtConfig } from '../../../test-support/test-config';
import { InMemoryIdentityRepository } from '../../identity/in-memory-identity.repository';
import { JwtService } from '../../identity/jwt.service';
import { PlatformAdminGuard } from '../platform-admin.guard';

interface FakeRequest {
  headers: Record<string, string | undefined>;
  params: Record<string, string | undefined>;
  principal?: unknown;
  user?: unknown;
}

function build() {
  const identity = new InMemoryIdentityRepository();
  const jwt = new JwtService(testJwtConfig());
  const config = testConfig({ adminEmails: ['admin@example.com'] });
  const guard = new PlatformAdminGuard(jwt, identity, config);
  return { identity, jwt, guard };
}

function contextFor(authorization?: string): { context: ExecutionContext; request: FakeRequest } {
  const request: FakeRequest = {
    headers: authorization ? { authorization } : {},
    params: {},
  };
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { context, request };
}

async function seedUser(
  identity: InMemoryIdentityRepository,
  id: string,
  email: string,
  disabledAt: number | null = null,
): Promise<void> {
  await identity.createUser({
    id,
    email,
    passwordHash: 'irrelevant',
    createdAt: Date.now(),
    disabledAt,
  });
}

describe('PlatformAdminGuard', () => {
  it('answers 404 without a bearer token', async () => {
    const { guard } = build();
    const { context } = contextFor();

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers 404 for an invalid token', async () => {
    const { guard } = build();
    const { context } = contextFor('Bearer not.a.token');

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers 404 for an account that is not a configured administrator', async () => {
    const { identity, jwt, guard } = build();
    await seedUser(identity, 'usr_member', 'member@example.com');
    const token = jwt.sign({ id: 'usr_member', email: 'member@example.com' });
    const { context } = contextFor(`Bearer ${token}`);

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers 404 for a disabled administrator', async () => {
    const { identity, jwt, guard } = build();
    await seedUser(identity, 'usr_admin', 'admin@example.com', Date.now());
    const token = jwt.sign({ id: 'usr_admin', email: 'admin@example.com' });
    const { context } = contextFor(`Bearer ${token}`);

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('admits a configured administrator and exposes the principal', async () => {
    const { identity, jwt, guard } = build();
    await seedUser(identity, 'usr_admin', 'Admin@Example.com');
    const token = jwt.sign({ id: 'usr_admin', email: 'Admin@Example.com' });
    const { context, request } = contextFor(`Bearer ${token}`);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.principal).toEqual({
      id: 'usr_admin',
      email: 'Admin@Example.com',
      workspaceId: '',
      role: 'viewer',
    });
  });
});
