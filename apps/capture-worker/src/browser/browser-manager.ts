import { chromium, type Browser, type BrowserContext, type Page, type CDPSession } from 'playwright';
import type { CaptureWorkerConfig } from '@luxray/shared';

export interface ManagedSession {
  readonly page: Page;
  readonly cdpSession: CDPSession;
}

/**
 * Manages Playwright Chromium lifecycle, contexts, and CDP session acquisition.
 */
export class BrowserManager {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private readonly config: CaptureWorkerConfig;
  private readonly activeSessions = new Set<ManagedSession>();

  constructor(config?: Partial<CaptureWorkerConfig>) {
    this.config = {
      headless: config?.headless ?? true,
      viewport: config?.viewport ?? { width: 1280, height: 720 },
      userAgent: config?.userAgent,
      maxBodySizeBytes: config?.maxBodySizeBytes,
      maxStoredTransactions: config?.maxStoredTransactions,
    };
  }

  public async start(): Promise<void> {
    if (this.browser && this.context) {
      return;
    }

    this.browser = await chromium.launch({
      headless: this.config.headless,
    });

    this.context = await this.browser.newContext({
      viewport: this.config.viewport,
      userAgent: this.config.userAgent,
    });
  }

  /**
   * Spawns a new page and creates a dedicated CDP session for it.
   */
  public async createSession(url?: string): Promise<ManagedSession> {
    if (!this.context) {
      throw new Error('BrowserManager is not started. Call start() first.');
    }

    const page = await this.context.newPage();
    const cdpSession = await this.context.newCDPSession(page);
    const session: ManagedSession = { page, cdpSession };

    this.activeSessions.add(session);

    page.once('close', () => {
      this.activeSessions.delete(session);
    });

    if (url) {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
    }

    return session;
  }

  /**
   * Closes a specific managed session.
   */
  public async closeSession(session: ManagedSession): Promise<void> {
    this.activeSessions.delete(session);
    try {
      await session.cdpSession.detach().catch(() => {});
      await session.page.close().catch(() => {});
    } catch {
      // Safe teardown
    }
  }

  /**
   * Shuts down all sessions, context, and browser instance.
   */
  public async stop(): Promise<void> {
    for (const session of Array.from(this.activeSessions)) {
      await this.closeSession(session);
    }
    this.activeSessions.clear();

    if (this.context) {
      await this.context.close().catch(() => {});
      this.context = null;
    }

    if (this.browser) {
      await this.browser.close().catch(() => {});
      this.browser = null;
    }
  }

  public isRunning(): boolean {
    return this.browser !== null && this.context !== null;
  }
}

