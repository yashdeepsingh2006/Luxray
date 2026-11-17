import { RegistrationRateLimiter } from '../registration-rate-limiter';
import { testConfig } from '../../../test-support/test-config';

describe('RegistrationRateLimiter', () => {
  it('allows exactly the configured number of attempts per window', () => {
    const limiter = new RegistrationRateLimiter(testConfig({ registrationLimitPerHour: 3 }));
    const now = 1_700_000_000_000;

    expect(limiter.consume('1.2.3.4', now)).toBe(true);
    expect(limiter.consume('1.2.3.4', now)).toBe(true);
    expect(limiter.consume('1.2.3.4', now)).toBe(true);
    expect(limiter.consume('1.2.3.4', now)).toBe(false);
    expect(limiter.consume('1.2.3.4', now)).toBe(false);
  });

  it('tracks clients independently', () => {
    const limiter = new RegistrationRateLimiter(testConfig({ registrationLimitPerHour: 1 }));
    const now = 1_700_000_000_000;

    expect(limiter.consume('10.0.0.1', now)).toBe(true);
    expect(limiter.consume('10.0.0.1', now)).toBe(false);
    expect(limiter.consume('10.0.0.2', now)).toBe(true);
  });

  it('resets after the window elapses', () => {
    const limiter = new RegistrationRateLimiter(testConfig({ registrationLimitPerHour: 1 }));
    const start = 1_700_000_000_000;

    expect(limiter.consume('client', start)).toBe(true);
    expect(limiter.consume('client', start + 60_000)).toBe(false);
    expect(limiter.consume('client', start + 60 * 60 * 1000 + 1)).toBe(true);
  });

  it('reports the remaining wait for a blocked client', () => {
    const limiter = new RegistrationRateLimiter(testConfig({ registrationLimitPerHour: 1 }));
    const start = 1_700_000_000_000;

    limiter.consume('client', start);
    expect(limiter.retryAfterMs('client', start + 1000)).toBe(60 * 60 * 1000 - 1000);
    expect(limiter.retryAfterMs('unseen', start)).toBe(0);
  });
});
