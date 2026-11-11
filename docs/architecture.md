# Luxray Architecture & Browser Traffic Capture Engine

## 1. System Overview

Luxray is a developer-focused API intelligence and reverse-engineering platform. Its initial foundation is the **Browser Traffic Capture Engine**, which instruments headless Chromium instances via Playwright and the Chrome DevTools Protocol (CDP) to capture low-level browser network activity and transform asynchronous raw CDP events into deterministic, structured `CapturedTransaction` records.

```text
+-----------------------------------------------------------------------------------------+
|                                     CaptureEngine                                       |
|                                                                                         |
|  +--------------------+        +---------------------+        +----------------------+  |
|  |   BrowserManager   |        |  NetworkInterceptor |        | ResponseBodyResolver |  |
|  | (Playwright/Chrome)|        |    (CDP Network)    |        | (Safe Body & Bounds) |  |
|  +---------+----------+        +----------+----------+        +----------+-----------+  |
|            |                              |                              |              |
|            +-----------------------+      |      +-----------------------+              |
|                                    v      v      v                                      |
|                               +----------------------+                                  |
|                               | TransactionCorrelator|                                  |
|                               +-----------+----------+                                  |
|                                           |                                             |
|                                           v                                             |
|                             +--------------------------+                                |
|                             |    TransactionStorage    |                                |
|                             | (InMemory bounded ring)  |                                |
|                             +--------------------------+                                |
+-----------------------------------------------------------------------------------------+
```

## 2. Core Modules in `@luxray/capture-worker`

1. **`BrowserManager` (`src/browser/browser-manager.ts`)**
   - Encapsulates Playwright `Browser` and `BrowserContext` lifecycle.
   - Spawns isolated pages and creates corresponding `CDPSession` instances.
   - Manages active session references and provides graceful teardown for open pages, contexts, and browser instances.

2. **`NetworkInterceptor` (`src/interceptor/network-interceptor.ts`)**
   - Enables the CDP `Network` domain (`Network.enable`) with configurable buffer boundaries (`maxTotalBufferSize`, `maxResourceBufferSize`).
   - Registers listeners for:
     - `Network.requestWillBeSent`
     - `Network.responseReceived`
     - `Network.loadingFinished`
     - `Network.loadingFailed`
     - `Network.requestWillBeSentExtraInfo`
     - `Network.responseReceivedExtraInfo`
   - Provides safe listener detachment and cleanup (`detach()`) upon session or page closure.

3. **`ResponseBodyResolver` (`src/interceptor/body-resolver.ts`)**
   - Invokes `Network.getResponseBody` asynchronously when `Network.loadingFinished` fires.
   - Handles unavailable, cached, 204/304 empty responses, or cancelled requests without throwing.
   - Automatically detects base64-encoded textual MIME types (JSON, HTML, XML, GraphQL, JS) and decodes them to UTF-8.
   - Enforces strict memory protection via `maxBodySizeBytes` (default 2MB) with safe truncation flags.

4. **`TransactionCorrelator` (`src/transaction/transaction-correlator.ts`)**
   - Maintains in-flight transaction states indexed by CDP `requestId`.
   - Normalizes HTTP methods and lowercases header keys.
   - Resolves multi-hop HTTP redirects: when `redirectResponse` is encountered, completes the prior hop (flagged with `isRedirect: true` and `redirectUrl`) and instantiates a linked child transaction (`parentTransactionId`).
   - Unifies request snapshot, response snapshot, timing metrics (`startTime`, `responseTime`, `endTime`, `durationMs`), and failure diagnostics into an immutable `CapturedTransaction`.

5. **`InMemoryTransactionStorage` (`src/storage/memory-storage.ts`)**
   - Implements `TransactionStorage`.
   - Enforces bounded memory limits via FIFO/LRU eviction (`maxCapacity`, default 1000).
   - Provides O(1) retrieval by ID, URL substring queries, predicate filtering, and real-time subscription callbacks (`onTransaction`).

6. **`ProcessLifecycle` (`src/lifecycle/process-lifecycle.ts`)**
   - Registers OS signal handlers (`SIGINT`, `SIGTERM`), `unhandledRejection`, and `uncaughtException` monitors.
   - Coordinates graceful shutdown of all capture engine sessions and browser processes.

## 3. Shared Contracts (`@luxray/shared`)

Defined in `packages/shared/src/index.ts`:
- `CapturedRequest`: Request snapshot (URL, method, headers, postData, timestamp).
- `CapturedResponse`: Response snapshot (status, statusText, headers, mimeType, body, encoding, truncation flag).
- `CapturedTransaction`: Unified transaction object with lifecycle state (`pending`, `completed`, `failed`), timing information, redirect tracking, and failure reasons.
- `CaptureWorkerConfig`: Runtime configuration options (viewport, headless, limits).
