import type { CDPSession } from 'playwright';
import { randomUUID } from 'node:crypto';
import type {
  CapturedRequest,
  CapturedResponse,
  CapturedTransaction,
  HttpHeaders,
  HttpMethod,
} from '@luxray/shared';
import type {
  CDPRequestWillBeSentEvent,
  CDPResponseReceivedEvent,
  CDPLoadingFinishedEvent,
  CDPLoadingFailedEvent,
  CDPRequestWillBeSentExtraInfoEvent,
  CDPResponseReceivedExtraInfoEvent,
  CDPResponse,
} from '../cdp/cdp-events.js';
import type { TransactionStorage } from '../storage/transaction-storage.js';
import type { ResponseBodyResolver } from '../interceptor/body-resolver.js';

interface InFlightTransaction {
  readonly transactionId: string;
  readonly cdpRequestId: string;
  readonly parentTransactionId?: string;
  hopIndex: number;
  url: string;
  method: string;
  requestHeaders: HttpHeaders;
  postData?: string | null;
  startTime: number;
  initiator?: string;
  resourceType?: string;
  response?: {
    status: number;
    statusText: string;
    headers: HttpHeaders;
    mimeType?: string;
    responseTime: number;
  };
}

/**
 * Correlates asynchronous CDP Network events into unified, immutable CapturedTransactions.
 */
export class TransactionCorrelator {
  private readonly inFlight = new Map<string, InFlightTransaction>();
  private readonly storage: TransactionStorage;
  private readonly bodyResolver: ResponseBodyResolver;
  private readonly cdpSession: CDPSession;

  constructor(
    cdpSession: CDPSession,
    storage: TransactionStorage,
    bodyResolver: ResponseBodyResolver
  ) {
    this.cdpSession = cdpSession;
    this.storage = storage;
    this.bodyResolver = bodyResolver;
  }

  /**
   * Handles Network.requestWillBeSent.
   * Accurately tracks initial requests and handles multi-hop redirects.
   */
  public handleRequestWillBeSent(event: CDPRequestWillBeSentEvent): void {
    const existing = this.inFlight.get(event.requestId);

    // If redirectResponse is present, the previous request completed with a redirect status
    if (event.redirectResponse && existing) {
      this.finalizeRedirectHop(existing, event.redirectResponse, event.request.url);
    }

    const hopIndex = existing ? existing.hopIndex + 1 : 0;
    const transactionId = `${event.requestId}-${hopIndex}-${randomUUID().slice(0, 8)}`;
    const startTime = event.wallTime ? Math.round(event.wallTime * 1000) : Date.now();

    const inFlightRecord: InFlightTransaction = {
      transactionId,
      cdpRequestId: event.requestId,
      parentTransactionId: existing?.transactionId,
      hopIndex,
      url: event.request.url,
      method: event.request.method,
      requestHeaders: this.normalizeHeaders(event.request.headers),
      postData: event.request.postData ?? null,
      startTime,
      initiator: event.initiator?.type,
      resourceType: event.type,
    };

    this.inFlight.set(event.requestId, inFlightRecord);

    const initialTx: CapturedTransaction = {
      id: transactionId,
      status: 'pending',
      request: {
        id: transactionId,
        url: inFlightRecord.url,
        method: inFlightRecord.method as HttpMethod,
        headers: inFlightRecord.requestHeaders,
        postData: inFlightRecord.postData,
        timestamp: startTime,
      },
      timing: {
        startTime,
      },
      initiator: inFlightRecord.initiator,
      resourceType: inFlightRecord.resourceType,
      parentTransactionId: inFlightRecord.parentTransactionId,
    };

    this.storage.save(initialTx);
  }

  /**
   * Handles Network.responseReceived.
   */
  public handleResponseReceived(event: CDPResponseReceivedEvent): void {
    const inFlightRecord = this.inFlight.get(event.requestId);
    if (!inFlightRecord) {
      return;
    }

    const responseTime = Date.now();
    inFlightRecord.response = {
      status: event.response.status,
      statusText: event.response.statusText,
      headers: this.normalizeHeaders(event.response.headers),
      mimeType: event.response.mimeType,
      responseTime,
    };

    const currentTx = this.storage.get(inFlightRecord.transactionId);
    if (currentTx) {
      const updatedTx: CapturedTransaction = {
        ...currentTx,
        response: {
          status: inFlightRecord.response.status,
          statusText: inFlightRecord.response.statusText,
          headers: inFlightRecord.response.headers,
          mimeType: inFlightRecord.response.mimeType,
          timestamp: responseTime,
        },
        timing: {
          ...currentTx.timing,
          responseTime,
        },
      };
      this.storage.save(updatedTx);
    }
  }

  /**
   * Handles Network.loadingFinished.
   * Resolves the response body and marks the transaction completed.
   */
  public async handleLoadingFinished(event: CDPLoadingFinishedEvent): Promise<void> {
    const inFlightRecord = this.inFlight.get(event.requestId);
    if (!inFlightRecord) {
      return;
    }

    // Remove from in-flight tracker to free memory
    this.inFlight.delete(event.requestId);

    const endTime = Date.now();
    const durationMs = Math.max(0, endTime - inFlightRecord.startTime);

    // Safely retrieve body through resolver
    const resolvedBody = await this.bodyResolver.resolve(
      this.cdpSession,
      event.requestId,
      inFlightRecord.response?.mimeType
    );

    const capturedResponse: CapturedResponse | undefined = inFlightRecord.response
      ? {
          status: inFlightRecord.response.status,
          statusText: inFlightRecord.response.statusText,
          headers: inFlightRecord.response.headers,
          mimeType: inFlightRecord.response.mimeType,
          body: resolvedBody.body,
          bodyEncoding: resolvedBody.bodyEncoding,
          bodyTruncated: resolvedBody.bodyTruncated,
          timestamp: inFlightRecord.response.responseTime,
        }
      : undefined;

    const completedTx: CapturedTransaction = {
      id: inFlightRecord.transactionId,
      status: 'completed',
      request: {
        id: inFlightRecord.transactionId,
        url: inFlightRecord.url,
        method: inFlightRecord.method as HttpMethod,
        headers: inFlightRecord.requestHeaders,
        postData: inFlightRecord.postData,
        timestamp: inFlightRecord.startTime,
      },
      response: capturedResponse,
      timing: {
        startTime: inFlightRecord.startTime,
        responseTime: inFlightRecord.response?.responseTime,
        endTime,
        durationMs,
      },
      durationMs,
      initiator: inFlightRecord.initiator,
      resourceType: inFlightRecord.resourceType,
      parentTransactionId: inFlightRecord.parentTransactionId,
    };

    this.storage.save(completedTx);
  }

  /**
   * Handles Network.loadingFailed.
   */
  public handleLoadingFailed(event: CDPLoadingFailedEvent): void {
    const inFlightRecord = this.inFlight.get(event.requestId);
    if (!inFlightRecord) {
      return;
    }

    this.inFlight.delete(event.requestId);

    const endTime = Date.now();
    const durationMs = Math.max(0, endTime - inFlightRecord.startTime);
    const errorMessage = event.errorText || (event.canceled ? 'net::ERR_ABORTED' : 'net::ERR_FAILED');

    const failedTx: CapturedTransaction = {
      id: inFlightRecord.transactionId,
      status: 'failed',
      error: errorMessage,
      request: {
        id: inFlightRecord.transactionId,
        url: inFlightRecord.url,
        method: inFlightRecord.method as HttpMethod,
        headers: inFlightRecord.requestHeaders,
        postData: inFlightRecord.postData,
        timestamp: inFlightRecord.startTime,
      },
      timing: {
        startTime: inFlightRecord.startTime,
        endTime,
        durationMs,
      },
      durationMs,
      initiator: inFlightRecord.initiator,
      resourceType: inFlightRecord.resourceType,
      parentTransactionId: inFlightRecord.parentTransactionId,
    };

    this.storage.save(failedTx);
  }

  /**
   * Handles Network.requestWillBeSentExtraInfo to enrich wire headers.
   */
  public handleRequestExtraInfo(event: CDPRequestWillBeSentExtraInfoEvent): void {
    const inFlightRecord = this.inFlight.get(event.requestId);
    if (inFlightRecord) {
      inFlightRecord.requestHeaders = {
        ...inFlightRecord.requestHeaders,
        ...this.normalizeHeaders(event.headers),
      };
    }
  }

  /**
   * Handles Network.responseReceivedExtraInfo to enrich response wire headers.
   */
  public handleResponseExtraInfo(event: CDPResponseReceivedExtraInfoEvent): void {
    const inFlightRecord = this.inFlight.get(event.requestId);
    if (inFlightRecord && inFlightRecord.response) {
      inFlightRecord.response.headers = {
        ...inFlightRecord.response.headers,
        ...this.normalizeHeaders(event.headers),
      };
    }
  }

  /**
   * Finalizes the previous redirect hop as a completed redirect transaction.
   */
  private finalizeRedirectHop(
    previous: InFlightTransaction,
    redirectResponse: CDPResponse,
    targetUrl: string
  ): void {
    const endTime = Date.now();
    const durationMs = Math.max(0, endTime - previous.startTime);
    const redirectHeaders = this.normalizeHeaders(redirectResponse.headers);

    const redirectTx: CapturedTransaction = {
      id: previous.transactionId,
      status: 'completed',
      isRedirect: true,
      redirectUrl: targetUrl,
      request: {
        id: previous.transactionId,
        url: previous.url,
        method: previous.method as HttpMethod,
        headers: previous.requestHeaders,
        postData: previous.postData,
        timestamp: previous.startTime,
      },
      response: {
        status: redirectResponse.status,
        statusText: redirectResponse.statusText,
        headers: redirectHeaders,
        mimeType: redirectResponse.mimeType,
        body: null,
        timestamp: endTime,
      },
      timing: {
        startTime: previous.startTime,
        responseTime: endTime,
        endTime,
        durationMs,
      },
      durationMs,
      initiator: previous.initiator,
      resourceType: previous.resourceType,
      parentTransactionId: previous.parentTransactionId,
    };

    this.storage.save(redirectTx);
  }

  /**
   * Normalizes header key names to lower-case.
   */
  private normalizeHeaders(headers: Record<string, string>): HttpHeaders {
    const normalized: HttpHeaders = {};
    for (const [key, value] of Object.entries(headers)) {
      normalized[key.toLowerCase()] = String(value);
    }
    return normalized;
  }

  /**
   * Returns current count of in-flight tracked requests.
   */
  public getInFlightCount(): number {
    return this.inFlight.size;
  }

  /**
   * Cleans up all pending in-flight requests during shutdown.
   */
  public cleanup(): void {
    const now = Date.now();
    for (const [requestId, inFlightRecord] of this.inFlight) {
      const pendingTx = this.storage.get(inFlightRecord.transactionId);
      if (pendingTx && pendingTx.status === 'pending') {
        this.storage.save({
          ...pendingTx,
          status: 'failed',
          error: 'Worker session closed while request was in-flight',
          timing: {
            ...pendingTx.timing,
            endTime: now,
            durationMs: Math.max(0, now - inFlightRecord.startTime),
          },
        });
      }
      this.inFlight.delete(requestId);
    }
  }
}

