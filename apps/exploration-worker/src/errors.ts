/** Raised when the run was stopped on purpose (cancel, pause, shutdown). */
export class ExplorationAbortedError extends Error {
  public constructor(message = 'Exploration was aborted.') {
    super(message);
    this.name = 'ExplorationAbortedError';
  }
}

/**
 * Raised when the operator asked for a signed-in crawl and the sign-in did not
 * take effect.
 *
 * Failing here is deliberate: continuing would crawl the login wall and report
 * a successful run full of unauthenticated shell pages, which is exactly the
 * outcome the sign-in step exists to prevent.
 */
export class AuthenticationFailedError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'AuthenticationFailedError';
  }
}
