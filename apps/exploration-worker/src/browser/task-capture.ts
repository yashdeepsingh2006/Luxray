import type { BrowserContext, Page } from 'playwright';
import type { CapturedTransaction } from '@luxray/shared';
import {
  InMemoryTransactionStorage,
  NetworkInterceptor,
  ResponseBodyResolver,
  TransactionCorrelator,
} from '@luxray/capture-worker';

export interface TaskCaptureOptions {
  /** Transactions retained in memory for one task. */
  readonly maxTransactions?: number;
  readonly maxBodySizeBytes?: number;
}

/**
 * Wires the existing capture engine's CDP interceptor into one task context.
 *
 * The engine is reused rather than reimplemented: request/response correlation,
 * redirect handling and body decoding are the parts Milestone 1 already proved.
 * What this class adds is attribution: transactions are collected into a
 * per-page window so an observation can say how much network traffic that page
 * produced.
 */
export class TaskCapture {
  private readonly all = new Map<string, CapturedTransaction>();
  private current = new Map<string, CapturedTransaction>();
  private disposed = false;

  private constructor(
    private readonly cdpSession: Awaited<ReturnType<BrowserContext['newCDPSession']>>,
    private readonly interceptor: NetworkInterceptor,
    private readonly correlator: TransactionCorrelator,
    private readonly storage: InMemoryTransactionStorage,
  ) {
    this.storage.onTransaction((transaction) => {
      if (this.disposed) return;
      this.all.set(transaction.id, transaction);
      this.current.set(transaction.id, transaction);
    });
  }

  public static async attach(
    context: BrowserContext,
    page: Page,
    options?: TaskCaptureOptions,
  ): Promise<TaskCapture> {
    const cdpSession = await context.newCDPSession(page);
    const storage = new InMemoryTransactionStorage({
      maxCapacity: options?.maxTransactions ?? 5_000,
    });
    const correlator = new TransactionCorrelator(
      cdpSession,
      storage,
      new ResponseBodyResolver({ maxBodySizeBytes: options?.maxBodySizeBytes }),
    );
    const interceptor = new NetworkInterceptor(cdpSession, correlator);
    await interceptor.attach();
    return new TaskCapture(cdpSession, interceptor, correlator, storage);
  }

  /** Starts a fresh attribution window for the next navigation. */
  public beginPage(): void {
    this.current = new Map();
  }

  /**
   * Ends the window and returns every transaction seen in it. Sub-resources that
   * finish after this call are attributed to the next page; that only affects
   * counters, never crawl decisions.
   */
  public endPage(): CapturedTransaction[] {
    const transactions = Array.from(this.current.values());
    this.current = new Map();
    return transactions;
  }

  public allTransactions(): CapturedTransaction[] {
    return Array.from(this.all.values());
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.interceptor.detach().catch(() => {});
    this.correlator.cleanup();
    await this.cdpSession.detach().catch(() => {});
  }
}
