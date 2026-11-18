import { chromium, type Browser, type BrowserContext } from 'playwright';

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

    const browser = await chromium.launch({ headless: this.headless });
    browser.on('disconnected', () => {
      if (this.browser === browser) this.browser = null;
    });
    this.browser = browser;
    this.launchCount += 1;
    return browser;
  }

  /**
   * Opens a fresh, isolated context for one task. `ignoreHTTPSErrors` is on so
   * local staging servers with self-signed certificates can be explored.
   *
   * `storageState` restores a previously saved session (cookies + localStorage)
   * so a crawl can reuse a sign-in instead of performing one. It is a path, not
   * an inline object, because the file is credential material and the operator
   * decides where it lives.
   */
  public async openTaskContext(options?: {
    readonly storageState?: string;
  }): Promise<BrowserContext> {
    const browser = await this.ensureStarted();
    return browser.newContext({
      viewport: this.viewport,
      ignoreHTTPSErrors: true,
      serviceWorkers: 'block',
      ...(options?.storageState ? { storageState: options.storageState } : {}),
    });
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
