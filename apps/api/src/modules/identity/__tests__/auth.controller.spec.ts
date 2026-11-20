import { HttpException, HttpStatus } from '@nestjs/common';
import type { RegisterRequest, RegisterResponse } from '@luxray/shared';
import { AuthController } from '../auth.controller';
import { AuthService } from '../auth.service';
import { RegistrationRateLimiter } from '../registration-rate-limiter';
import { testConfig } from '../../../test-support/test-config';

const response: RegisterResponse = {
  accessToken: 'a.b.c',
  expiresAt: 1,
  user: { id: 'usr_1', email: 'new@example.com', isAdmin: false },
  workspaces: [{ id: 'ws_1', name: 'W', role: 'owner' }],
};

function build(registrationLimitPerHour = 10) {
  const register = jest.fn<Promise<RegisterResponse>, [RegisterRequest]>(async () => response);
  const currentUser = jest.fn((user: { id: string; email: string }) => ({
    user: { id: user.id, email: user.email, isAdmin: false },
  }));
  const authService = { register, currentUser } as unknown as AuthService;
  const limiter = new RegistrationRateLimiter(testConfig({ registrationLimitPerHour }));
  return { controller: new AuthController(authService, limiter), register, currentUser };
}

describe('AuthController.register', () => {
  it('returns the session created for the new account', async () => {
    const { controller, register } = build();

    const result = await controller.register(
      { email: 'new@example.com', password: 'correct-horse-battery' },
      '127.0.0.1',
    );

    expect(result).toEqual(response);
    expect(register).toHaveBeenCalledWith({
      email: 'new@example.com',
      password: 'correct-horse-battery',
      workspaceName: undefined,
    });
  });

  it('answers 429 once the address exhausts its allowance', async () => {
    const { controller, register } = build(1);
    const body = { email: 'new@example.com', password: 'correct-horse-battery' };

    await controller.register(body, '127.0.0.1');

    await expect(controller.register(body, '127.0.0.1')).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
    // The second call must not reach account creation.
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('includes a retry delay in the 429 payload', async () => {
    const { controller } = build(1);
    const body = { email: 'new@example.com', password: 'correct-horse-battery' };
    await controller.register(body, '203.0.113.9');

    try {
      await controller.register(body, '203.0.113.9');
      throw new Error('expected a rate-limit error');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      const payload = (error as HttpException).getResponse() as { retryAfterSeconds: number };
      expect(payload.retryAfterSeconds).toBeGreaterThan(0);
    }
  });
});

describe('AuthController.me', () => {
  it('returns the identity established by the guard', () => {
    const { controller, currentUser } = build();

    const result = controller.me({
      id: 'usr_1',
      email: 'new@example.com',
      workspaceId: '',
      role: 'viewer',
    });

    expect(result.user).toEqual({ id: 'usr_1', email: 'new@example.com', isAdmin: false });
    expect(currentUser).toHaveBeenCalledWith(expect.objectContaining({ id: 'usr_1' }));
  });
});
