import { Inject, Injectable } from '@nestjs/common';
import { CONFIG, type AppConfig } from '../../config/app-config';

const WINDOW_MS = 60 * 60 * 1000;
/** Bounds memory: an attacker rotating source addresses cannot grow the map forever. */
const MAX_TRACKED_CLIENTS = 10_000;

/**
 * Fixed-window, in-process cap on account creation per client address.
 *
 * This is not a substitute for a reverse-proxy limiter, and it resets when the
 * process restarts or when several API instances run behind a load balancer.
 * It exists so a single client cannot mint accounts in a loop, which is the
 * cheapest abuse of an open signup endpoint.
 */
@Injectable()
export class RegistrationRateLimiter {
  private readonly attempts = new Map<string, { count: number; resetAt: number }>();

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  /** Returns false when this client has exhausted its hourly allowance. */
  public consume(clientKey: string, now: number = Date.now()): boolean {
    this.pruneIfNeeded(now);

    const entry = this.attempts.get(clientKey);
    if (!entry || entry.resetAt <= now) {
      this.attempts.set(clientKey, { count: 1, resetAt: now + WINDOW_MS });
      return true;
    }

    if (entry.count >= this.config.registrationLimitPerHour) {
      return false;
    }

    entry.count += 1;
    return true;
  }

  /** Milliseconds until the client's window resets, or 0 when it has none. */
  public retryAfterMs(clientKey: string, now: number = Date.now()): number {
    const entry = this.attempts.get(clientKey);
    if (!entry || entry.resetAt <= now) return 0;
    return entry.resetAt - now;
  }

  private pruneIfNeeded(now: number): void {
    if (this.attempts.size < MAX_TRACKED_CLIENTS) return;

    for (const [key, entry] of this.attempts) {
      if (entry.resetAt <= now) this.attempts.delete(key);
    }
    // Still full: every tracked client is inside its window. Dropping the map
    // is preferable to unbounded growth; the cost is a reset allowance.
    if (this.attempts.size >= MAX_TRACKED_CLIENTS) this.attempts.clear();
  }
}
