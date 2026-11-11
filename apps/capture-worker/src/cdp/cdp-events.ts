/**
 * Chrome DevTools Protocol (CDP) Network domain event type definitions.
 * Provides explicit typing without external dependencies.
 */

export interface CDPInitiator {
  type: 'parser' | 'script' | 'preload' | 'SignedExchange' | 'Preload' | 'other';
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
}

export interface CDPRequest {
  url: string;
  urlFragment?: string;
  method: string;
  headers: Record<string, string>;
  postData?: string;
  hasPostData?: boolean;
  initialPriority?: string;
  referrerPolicy?: string;
}

export interface CDPResponse {
  url: string;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  mimeType: string;
  protocol?: string;
  fromDiskCache?: boolean;
  fromServiceWorker?: boolean;
  fromPrefetchCache?: boolean;
  timing?: {
    requestTime: number;
    proxyStart: number;
    proxyEnd: number;
    dnsStart: number;
    dnsEnd: number;
    connectStart: number;
    connectEnd: number;
    sslStart: number;
    sslEnd: number;
    workerStart: number;
    workerReady: number;
    workerFetchStart: number;
    workerRespondWithSettled: number;
    sendStart: number;
    sendEnd: number;
    pushStart: number;
    pushEnd: number;
    receiveHeadersStart: number;
    receiveHeadersEnd: number;
  };
}

export interface CDPRequestWillBeSentEvent {
  requestId: string;
  loaderId?: string;
  documentURL?: string;
  request: CDPRequest;
  timestamp: number;
  wallTime: number;
  initiator?: CDPInitiator;
  redirectResponse?: CDPResponse;
  type?: string;
  frameId?: string;
  hasUserGesture?: boolean;
}

export interface CDPResponseReceivedEvent {
  requestId: string;
  loaderId?: string;
  timestamp: number;
  type?: string;
  response: CDPResponse;
  frameId?: string;
}

export interface CDPLoadingFinishedEvent {
  requestId: string;
  timestamp: number;
  encodedDataLength: number;
}

export interface CDPLoadingFailedEvent {
  requestId: string;
  timestamp: number;
  type?: string;
  errorText: string;
  canceled?: boolean;
  blockedReason?: string;
}

export interface CDPRequestWillBeSentExtraInfoEvent {
  requestId: string;
  headers: Record<string, string>;
}

export interface CDPResponseReceivedExtraInfoEvent {
  requestId: string;
  headers: Record<string, string>;
  statusCode: number;
}

export interface CDPGetResponseBodyResult {
  body: string;
  base64Encoded: boolean;
}

