import { chromium, type Browser, type BrowserContext } from 'playwright';
import { installChromium, isMissingBrowserError } from './playwright-install.js';

/** Cookies applied to a task context before the first navigation. */
export interface AuthCookie {
  readonly name: string;
  readonly value: string;
}

export interface TaskBrowserOptions {
  readonly headless?: boolean;
  /** Viewport for every task context. */
  readonly viewport?: { readonly width: number; readonly height: number };
}

/**
 * Owns the Chromium process for an exploration worker.
 *
 * Isolation rule for M4: one `BrowserContext` per task, created fresh and
 * disposed at the end of the run. Nothing (cookies, storage, cache headers)
 * crosses tasks, and a task never sees the user's everyday browser profile.
 *
 * The browser process itself is shared across tasks in one agent process: it is
 * expensive, and isolation comes from the context, not the executable.
 */
export class TaskBrowser {
  private browser: Browser | null = null;
  private readonly headless: boolean;
  private readonly viewport: { readonly width: number; readonly height: number };
  private launchCount = 0;

  constructor(options?: TaskBrowserOptions) {
    this.headless = options?.headless ?? true;
    this.viewport = options?.viewport ?? { width: 1280, height: 720 };
  }

  /** Launches Chromium, or relaunches it after a crash. */
  public async ensureStarted(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) return this.browser;

    if (this.browser) {
      await this.browser.close().catch(() => {});
      this.browser = null;
    }

    const browser = await this.launch();
    browser.on('disconnected', () => {
      if (this.browser === browser) this.browser = null;
    });
    this.browser = browser;
    this.launchCount += 1;
    return browser;
  }

  /**
   * Launches Chromium, installing the matching browser build on first use.
   *
   * The launch is attempted first instead of probing a path: Playwright uses a
   * separate headless-shell executable, so checking one path can report a
   * browser as present while the headless build is still missing.
   */
  private async launch(): Promise<Browser> {
    try {
      return await chromium.launch({ headless: this.headless });
    } catch (error) {
      if (!isMissingBrowserError(error)) throw error;
      await installChromium();
      return chromium.launch({ headless: this.headless });
    }
  }

  /**
   * Opens a fresh, isolated context for one task. `ignoreHTTPSErrors` is on so
   * local staging servers with self-signed certificates can be explored.
   *
   * `storageState` restores a previously saved session (cookies + localStorage)
   * so a crawl can reuse a sign-in instead of performing one. It is a path, not
   * an inline object, because the file is credential material and the operator
   * decides where it lives.
   *
   * `headers` and `cookies` are operator-supplied auth keys: a bearer token, an
   * API key, a session cookie. They apply to every request the context makes,
   * including the first one, which is what lets an authenticated crawl start on
   * a protected page instead of bouncing to the sign-in form.
   */
  public async openTaskContext(options?: {
    readonly storageState?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly cookies?: readonly AuthCookie[];
    /** Origin the cookies belong to; required when `cookies` are given. */
    readonly cookieUrl?: string;
  }): Promise<BrowserContext> {
    const browser = await this.ensureStarted();
    const context = await browser.newContext({
      viewport: this.viewport,
      ignoreHTTPSErrors: true,
      serviceWorkers: 'block',
      ...(options?.storageState ? { storageState: options.storageState } : {}),
      ...(options?.headers && Object.keys(options.headers).length > 0
        ? { extraHTTPHeaders: { ...options.headers } }
        : {}),
    });

    if (options?.cookies && options.cookies.length > 0) {
      if (!options.cookieUrl) {
        await context.close().catch(() => {});
        throw new Error('cookieUrl is required when auth cookies are supplied.');
      }
      await context.addCookies(
        options.cookies.map((cookie) => ({
          name: cookie.name,
          value: cookie.value,
          url: options.cookieUrl,
        })),
      );
    }

    return context;
  }

  public isConnected(): boolean {
    return this.browser !== null && this.browser.isConnected();
  }

  public get launches(): number {
    return this.launchCount;
  }

  public async close(): Promise<void> {
    const browser = this.browser;
    this.browser = null;
    if (!browser) return;
    await browser.close().catch(() => {});
  }
}
