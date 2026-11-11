import type { CDPSession } from 'playwright';
import type {
  CDPRequestWillBeSentEvent,
  CDPResponseReceivedEvent,
  CDPLoadingFinishedEvent,
  CDPLoadingFailedEvent,
  CDPRequestWillBeSentExtraInfoEvent,
  CDPResponseReceivedExtraInfoEvent,
} from '../cdp/cdp-events.js';
import type { TransactionCorrelator } from '../transaction/transaction-correlator.js';

export interface InterceptorOptions {
  /**
   * Maximum total buffer size for CDP network cache in bytes (default 10MB).
   */
  maxTotalBufferSize?: number;
  /**
   * Maximum single resource buffer size in bytes (default 5MB).
   */
  maxResourceBufferSize?: number;
}

/**
 * Manages CDP Network domain lifecycle, listeners, and event routing.
 */
export class NetworkInterceptor {
  private readonly cdpSession: CDPSession;
  private readonly correlator: TransactionCorrelator;
  private readonly options: InterceptorOptions;
  private isAttached = false;
  private unbindListeners: (() => void)[] = [];

  constructor(
    cdpSession: CDPSession,
    correlator: TransactionCorrelator,
    options?: InterceptorOptions
  ) {
    this.cdpSession = cdpSession;
    this.correlator = correlator;
    this.options = {
      maxTotalBufferSize: options?.maxTotalBufferSize ?? 10 * 1024 * 1024,
      maxResourceBufferSize: options?.maxResourceBufferSize ?? 5 * 1024 * 1024,
    };
  }

  /**
   * Enables CDP Network domain and wires event listeners.
   */
  public async attach(): Promise<void> {
    if (this.isAttached) {
      return;
    }

    // Enable Network instrumentation with buffer limits
    await this.cdpSession.send('Network.enable', {
      maxTotalBufferSize: this.options.maxTotalBufferSize,
      maxResourceBufferSize: this.options.maxResourceBufferSize,
    });

    const onRequestWillBeSent = (params: unknown) => {
      this.correlator.handleRequestWillBeSent(params as CDPRequestWillBeSentEvent);
    };

    const onResponseReceived = (params: unknown) => {
      this.correlator.handleResponseReceived(params as CDPResponseReceivedEvent);
    };

    const onLoadingFinished = (params: unknown) => {
      void this.correlator.handleLoadingFinished(params as CDPLoadingFinishedEvent);
    };

    const onLoadingFailed = (params: unknown) => {
      this.correlator.handleLoadingFailed(params as CDPLoadingFailedEvent);
    };

    const onRequestExtraInfo = (params: unknown) => {
      this.correlator.handleRequestExtraInfo(params as CDPRequestWillBeSentExtraInfoEvent);
    };

    const onResponseExtraInfo = (params: unknown) => {
      this.correlator.handleResponseExtraInfo(params as CDPResponseReceivedExtraInfoEvent);
    };

    this.cdpSession.on('Network.requestWillBeSent', onRequestWillBeSent);
    this.cdpSession.on('Network.responseReceived', onResponseReceived);
    this.cdpSession.on('Network.loadingFinished', onLoadingFinished);
    this.cdpSession.on('Network.loadingFailed', onLoadingFailed);
    this.cdpSession.on('Network.requestWillBeSentExtraInfo', onRequestExtraInfo);
    this.cdpSession.on('Network.responseReceivedExtraInfo', onResponseExtraInfo);

    this.unbindListeners = [
      () => this.cdpSession.off('Network.requestWillBeSent', onRequestWillBeSent),
      () => this.cdpSession.off('Network.responseReceived', onResponseReceived),
      () => this.cdpSession.off('Network.loadingFinished', onLoadingFinished),
      () => this.cdpSession.off('Network.loadingFailed', onLoadingFailed),
      () => this.cdpSession.off('Network.requestWillBeSentExtraInfo', onRequestExtraInfo),
      () => this.cdpSession.off('Network.responseReceivedExtraInfo', onResponseExtraInfo),
    ];

    this.isAttached = true;
  }

  /**
   * Unbinds all listeners and disables CDP Network domain.
   */
  public async detach(): Promise<void> {
    if (!this.isAttached) {
      return;
    }

    for (const unbind of this.unbindListeners) {
      try {
        unbind();
      } catch {
        // Safe disposal
      }
    }
    this.unbindListeners = [];

    try {
      await this.cdpSession.send('Network.disable');
    } catch {
      // Ignored if CDP session is already tearing down
    }

    this.correlator.cleanup();
    this.isAttached = false;
  }

  public getAttached(): boolean {
    return this.isAttached;
  }
}

