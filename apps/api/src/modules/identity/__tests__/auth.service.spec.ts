import { ConflictException, ForbiddenException } from '@nestjs/common';
import { AuthService } from '../auth.service';
import { InMemoryIdentityRepository } from '../in-memory-identity.repository';
import { JwtService } from '../jwt.service';
import { PasswordService } from '../password.service';
import { testConfig, testJwtConfig } from '../../../test-support/test-config';

function build(overrides: Parameters<typeof testConfig>[0] = {}) {
  const identity = new InMemoryIdentityRepository();
  const passwords = new PasswordService();
  const config = testConfig(overrides);
  const service = new AuthService(identity, new JwtService(testJwtConfig()), passwords, config);
  return { identity, passwords, service, config };
}

describe('AuthService.register', () => {
  it('creates the account, its workspace, and an owner membership', async () => {
    const { identity, service } = build();

    const result = await service.register({
      email: 'New.User@Example.com',
      password: 'correct-horse-battery',
    });

    expect(result.user.email).toBe('new.user@example.com');
    expect(result.workspaces).toEqual([
      { id: expect.stringMatching(/^ws_/), name: "New.user's workspace", role: 'owner' },
    ]);
    expect(result.accessToken.split('.')).toHaveLength(3);
    expect(result.expiresAt).toBeGreaterThan(Date.now());

    const stored = await identity.findUserByEmail('new.user@example.com');
    expect(stored?.id).toBe(result.user.id);
    expect(await identity.getMembership(result.workspaces[0]!.id, result.user.id)).toMatchObject({
      role: 'owner',
    });
  });

  it('stores a hash, never the plaintext password', async () => {
    const { identity, service, passwords } = build();

    await service.register({ email: 'hash@example.com', password: 'plaintext-secret' });

    const stored = await identity.findUserByEmail('hash@example.com');
    expect(stored?.passwordHash).not.toContain('plaintext-secret');
    expect(await passwords.verify('plaintext-secret', stored!.passwordHash)).toBe(true);
  });

  it('accepts a workspace name and trims it', async () => {
    const { service } = build();
    const result = await service.register({
      email: 'named@example.com',
      password: 'correct-horse-battery',
      workspaceName: '  Research Lab  ',
    });
    expect(result.workspaces[0]?.name).toBe('Research Lab');
  });

  it('signs the new account in immediately', async () => {
    const { service } = build();
    await service.register({ email: 'again@example.com', password: 'correct-horse-battery' });

    const login = await service.login({
      email: 'AGAIN@example.com',
      password: 'correct-horse-battery',
    });
    expect(login.workspaces.map((workspace) => workspace.role)).toEqual(['owner']);
  });

  it('rejects a duplicate email case-insensitively', async () => {
    const { service } = build();
    await service.register({ email: 'taken@example.com', password: 'correct-horse-battery' });

    await expect(
      service.register({ email: 'TAKEN@example.com', password: 'another-password' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses when registration is disabled', async () => {
    const { identity, service } = build({ allowRegistration: false });

    await expect(
      service.register({ email: 'closed@example.com', password: 'correct-horse-battery' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Nothing may be persisted when the feature is off.
    expect(await identity.findUserByEmail('closed@example.com')).toBeNull();
  });
});
