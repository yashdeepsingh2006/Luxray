/**
 * Standard HTTP methods recognized by Luxray traffic capture.
 */
export type HttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'HEAD'
  | 'OPTIONS';

/**
 * Normalized representation of HTTP headers.
 */
export type HttpHeaders = Record<string, string>;

/**
 * Captured HTTP request snapshot.
 */
export interface CapturedRequest {
  readonly id: string;
  readonly url: string;
  readonly method: HttpMethod | string;
  readonly headers: HttpHeaders;
  readonly postData?: string | null;
  readonly timestamp: number;
}

/**
 * Captured HTTP response snapshot.
 */
export interface CapturedResponse {
  readonly status: number;
  readonly statusText: string;
  readonly headers: HttpHeaders;
  readonly mimeType?: string;
  readonly body?: string | null;
  readonly bodyEncoding?: 'utf-8' | 'base64';
  readonly bodyTruncated?: boolean;
  readonly timestamp: number;
}

/**
 * Transaction lifecycle state.
 */
export type TransactionStatus = 'pending' | 'completed' | 'failed';

/**
 * High-resolution network timing details for captured transaction.
 */
export interface NetworkTiming {
  readonly startTime: number;
  readonly responseTime?: number;
  readonly endTime?: number;
  readonly durationMs?: number;
}

/**
 * Unified capture transaction pairing request and response.
 */
export interface CapturedTransaction {
  readonly id: string;
  readonly status: TransactionStatus;
  readonly request: CapturedRequest;
  readonly response?: CapturedResponse;
  readonly timing: NetworkTiming;
  readonly durationMs?: number;
  readonly initiator?: string;
  readonly resourceType?: string;
  readonly error?: string;
  readonly isRedirect?: boolean;
  readonly redirectUrl?: string;
  readonly parentTransactionId?: string;
}

/**
 * Worker lifecycle status states.
 */
export type WorkerLifecycleState =
  | 'uninitialized'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'error';

/**
 * Core runtime configuration for the browser capture worker.
 */
export interface CaptureWorkerConfig {
  readonly headless: boolean;
  readonly maxBodySizeBytes?: number;
  readonly maxStoredTransactions?: number;
  readonly viewport?: {
    readonly width: number;
    readonly height: number;
  };
  readonly userAgent?: string;
}
