import type { BrowserContext, Locator, Page } from 'playwright';
import { AuthenticationFailedError, ExplorationAbortedError } from '../errors.js';

/**
 * Signs the operator in before a crawl starts.
 *
 * The control plane never sees these credentials: they are held by the agent
 * process for the duration of one run and typed into the page, exactly like a
 * human would. The task row only ever records that a sign-in happened.
 */

export interface SiteCredentials {
  readonly username: string;
  readonly password: string;
}

export type LoginStrategy = 'form' | 'manual';

export interface LoginLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
}

export interface LoginOptions {
  /** Page that renders the sign-in form. Defaults to the crawl's start page. */
  readonly loginUrl: string;
  readonly credentials: SiteCredentials;
  /** Budget for the first paint of the sign-in page. */
  readonly pageTimeoutMs?: number;
  /** How long to wait for the site to accept or reject the form. */
  readonly submitTimeoutMs?: number;
  /**
   * Escape hatch for captchas, 2FA prompts and device approvals: the operator
   * finishes the sign-in in a visible browser, then resolves this promise.
   * Without it an unverifiable sign-in is reported as a failure.
   */
  readonly manualAssist?: () => Promise<void>;
  readonly signal?: AbortSignal;
  readonly logger?: LoginLogger;
}

export interface LoginResult {
  readonly strategy: LoginStrategy;
  readonly loginUrl: string;
  readonly finalUrl: string;
  /** Cookie count after the sign-in, used as a cheap sanity signal. */
  readonly cookies: number;
}

const DEFAULT_PAGE_TIMEOUT_MS = 30_000;
const DEFAULT_SUBMIT_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 200;

/**
 * Username fields, most specific first. Sites that use a two-step flow still
 * expose an email field on the first screen, so this list intentionally ends
 * with plain text inputs.
 */
const USERNAME_SELECTORS = [
  'input[autocomplete="username"]',
  'input[type="email"]',
  'input[name="username"]',
  'input[name="email"]',
  'input[id="username"]',
  'input[id="email"]',
  'input[name*="user" i]',
  'input[name*="email" i]',
  'input[id*="user" i]',
  'input[id*="email" i]',
  'input[type="text"]',
];

const PASSWORD_SELECTOR = 'input[type="password"]';

const SUBMIT_SELECTORS = [
  'form button[type="submit"]',
  'form input[type="submit"]',
  'button[type="submit"]',
  'input[type="submit"]',
  'form button',
];

export async function signIn(
  context: BrowserContext,
  options: LoginOptions,
): Promise<LoginResult> {
  const pageTimeoutMs = options.pageTimeoutMs ?? DEFAULT_PAGE_TIMEOUT_MS;
  const submitTimeoutMs = options.submitTimeoutMs ?? DEFAULT_SUBMIT_TIMEOUT_MS;

  // A dedicated page keeps the credential POST off the crawl's capture window:
  // transactions are attributed per page, so traffic here never reaches the
  // artifacts.
  const page = await context.newPage();
  try {
    page.setDefaultTimeout(pageTimeoutMs);
    await page.goto(options.loginUrl, { waitUntil: 'domcontentloaded', timeout: pageTimeoutMs });
    await settle(page, pageTimeoutMs);

    const passwordField = await visibleLocator(page, PASSWORD_SELECTOR);

    if (!passwordField) {
      return await assistManually(context, page, options);
    }

    const usernameField = await findUsernameField(page);
    if (!usernameField) {
      if (options.manualAssist) {
        options.logger?.warn(
          'Sign-in page has a password field but no recognizable username field; asking the operator to finish it.',
        );
        return await assistManually(context, page, options);
      }
      throw new AuthenticationFailedError(
        `Found a password field at ${options.loginUrl} but no username/email field. ` +
          "Pass --login-url with the site's form page, or run with --headed and sign in manually.",
      );
    }

    await usernameField.fill(options.credentials.username);
    await passwordField.fill(options.credentials.password);
    options.logger?.info('Sign-in form filled; submitting.');

    await submit(page, passwordField);

    if (await waitForSignedIn(page, submitTimeoutMs, options.signal)) {
      return await result(context, page, 'form', options);
    }

    if (options.manualAssist) {
      options.logger?.warn(
        'The site did not accept the scripted sign-in; asking the operator to finish it.',
      );
      return await assistManually(context, page, options);
    }

    throw new AuthenticationFailedError(
      `The sign-in form at ${options.loginUrl} did not accept the credentials ` +
        `(still on ${truncate(page.url())} after ${Math.round(submitTimeoutMs / 1000)}s). ` +
        'Check the password, or run with --headed to sign in manually.',
    );
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * Hands the visible browser to the operator. Used for captchas, 2FA and device
 * approval, where no deterministic form fill can succeed.
 */
async function assistManually(
  context: BrowserContext,
  page: Page,
  options: LoginOptions,
): Promise<LoginResult> {
  if (!options.manualAssist) {
    throw new AuthenticationFailedError(
      `No sign-in form was found at ${options.loginUrl}. ` +
        "Pass --login-url with the site's login page, reuse a session with --auth-state, " +
        'or run with --headed to sign in interactively.',
    );
  }

  await options.manualAssist();

  if (await hasVisiblePasswordField(page)) {
    throw new AuthenticationFailedError(
      'The sign-in still looks incomplete: the password form is still visible. ' +
        'Nothing was crawled.',
    );
  }

  options.logger?.info('Manual sign-in completed.');
  return await result(context, page, 'manual', options);
}

async function result(
  context: BrowserContext,
  page: Page,
  strategy: LoginStrategy,
  options: LoginOptions,
): Promise<LoginResult> {
  const cookies = await context.cookies().catch(() => []);
  return {
    strategy,
    loginUrl: options.loginUrl,
    finalUrl: page.url(),
    cookies: cookies.length,
  };
}

async function submit(page: Page, passwordField: Locator): Promise<void> {
  for (const selector of SUBMIT_SELECTORS) {
    const button = page.locator(selector).first();
    if (await button.isVisible().catch(() => false)) {
      await button.click({ timeout: 10_000 }).catch(() => {});
      return;
    }
  }
  // Many single-field forms submit on Enter only.
  await passwordField.press('Enter').catch(() => {});
}

/**
 * Waits until the password form is gone. That is the only signal most sites
 * give: the form is replaced by the signed-in shell, or by an error message
 * inside the same form.
 */
async function waitForSignedIn(
  page: Page,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new ExplorationAbortedError();
    await sleep(POLL_INTERVAL_MS);
    if (signal?.aborted) throw new ExplorationAbortedError();
    if (!(await hasVisiblePasswordField(page))) return true;
  }
  return false;
}

async function hasVisiblePasswordField(page: Page): Promise<boolean> {
  return (await visibleLocator(page, PASSWORD_SELECTOR)) !== null;
}

/** First visible match, or null. Tolerates navigation races. */
async function visibleLocator(page: Page, selector: string): Promise<Locator | null> {
  try {
    const matches = page.locator(selector);
    const count = await matches.count();
    for (let index = 0; index < count; index += 1) {
      const candidate = matches.nth(index);
      if (await candidate.isVisible().catch(() => false)) return candidate;
    }
  } catch {
    // The document was replaced mid-query; the caller polls again.
  }
  return null;
}

async function findUsernameField(page: Page): Promise<Locator | null> {
  for (const selector of USERNAME_SELECTORS) {
    const field = await visibleLocator(page, selector);
    if (field) return field;
  }
  return null;
}

async function settle(page: Page, timeoutMs: number): Promise<void> {
  await page
    .waitForLoadState('networkidle', { timeout: Math.min(3_000, timeoutMs) })
    .catch(() => {});
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function truncate(value: string, max = 300): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}
