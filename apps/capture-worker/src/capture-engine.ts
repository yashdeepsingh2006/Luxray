import type { Page, CDPSession } from 'playwright';
import type { CaptureWorkerConfig, WorkerLifecycleState } from '@luxray/shared';
import { BrowserManager, type ManagedSession } from './browser/browser-manager.js';
import { NetworkInterceptor } from './interceptor/network-interceptor.js';
import { ResponseBodyResolver } from './interceptor/body-resolver.js';
import { TransactionCorrelator } from './transaction/transaction-correlator.js';
import { InMemoryTransactionStorage } from './storage/memory-storage.js';
import type { TransactionStorage } from './storage/transaction-storage.js';

export interface CaptureSession {
  readonly page: Page;
  readonly cdpSession: CDPSession;
  readonly interceptor: NetworkInterceptor;
  readonly correlator: TransactionCorrelator;
  close(): Promise<void>;
}

export interface CaptureEngineOptions extends Partial<CaptureWorkerConfig> {
  storage?: TransactionStorage;
}

/**
 * High-level coordinator orchestrating browser automation, CDP network interception,
 * event correlation, and transaction storage.
 */
export class CaptureEngine {
  private readonly browserManager: BrowserManager;
  private readonly storage: TransactionStorage;
  private readonly bodyResolver: ResponseBodyResolver;
  private readonly activeSessions = new Set<CaptureSession>();
  private state: WorkerLifecycleState = 'uninitialized';

  constructor(options?: CaptureEngineOptions) {
    this.browserManager = new BrowserManager(options);
    this.storage =
      options?.storage ??
      new InMemoryTransactionStorage({
        maxCapacity: options?.maxStoredTransactions ?? 1000,
      });
    this.bodyResolver = new ResponseBodyResolver({
      maxBodySizeBytes: options?.maxBodySizeBytes,
    });
  }

  public getState(): WorkerLifecycleState {
    return this.state;
  }

  public getStorage(): TransactionStorage {
    return this.storage;
  }

  /**
   * Initializes browser runtime.
   */
  public async start(): Promise<void> {
    if (this.state === 'running' || this.state === 'starting') {
      return;
    }

    this.state = 'starting';
    try {
      await this.browserManager.start();
      this.state = 'running';
      console.log('[CaptureEngine] Capture engine initialized successfully.');
    } catch (error) {
      this.state = 'error';
      console.error('[CaptureEngine] Failed to initialize capture engine:', error);
      await this.stop();
      throw error;
    }
  }

  /**
   * Creates an instrumented page with network capture actively running.
   */
  public async createCaptureSession(url?: string): Promise<CaptureSession> {
    if (this.state !== 'running') {
      throw new Error(`CaptureEngine is not running. Current state: ${this.state}`);
    }

    const managed: ManagedSession = await this.browserManager.createSession();
    const correlator = new TransactionCorrelator(
      managed.cdpSession,
      this.storage,
      this.bodyResolver
    );
    const interceptor = new NetworkInterceptor(managed.cdpSession, correlator);

    // Attach CDP network domain before navigation to ensure zero dropped packets
    await interceptor.attach();

    const session: CaptureSession = {
      page: managed.page,
      cdpSession: managed.cdpSession,
      interceptor,
      correlator,
      close: async () => {
        this.activeSessions.delete(session);
        await interceptor.detach().catch(() => {});
        await this.browserManager.closeSession(managed).catch(() => {});
      },
    };

    this.activeSessions.add(session);

    managed.page.once('close', () => {
      this.activeSessions.delete(session);
      void interceptor.detach().catch(() => {});
    });

    if (url) {
      await managed.page.goto(url, { waitUntil: 'domcontentloaded' });
    }

    return session;
  }

  /**
   * Gracefully shuts down all sessions, interceptors, and the browser process.
   */
  public async stop(): Promise<void> {
    if (this.state === 'stopping' || this.state === 'stopped') {
      return;
    }

    this.state = 'stopping';
    console.log('[CaptureEngine] Stopping capture engine and clearing sessions...');

    try {
      for (const session of Array.from(this.activeSessions)) {
        await session.close().catch(() => {});
      }
      this.activeSessions.clear();

      await this.browserManager.stop().catch(() => {});
      this.state = 'stopped';
      console.log('[CaptureEngine] Capture engine stopped gracefully.');
    } catch (error) {
      this.state = 'error';
      console.error('[CaptureEngine] Error while stopping capture engine:', error);
      throw error;
    }
  }
}

