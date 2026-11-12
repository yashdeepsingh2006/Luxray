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
- `EndpointIdentity`: Canonical identity (`id`, `method`, `origin`, `pathname`).
- `NormalizedEndpoint`: Result of parsing, parameterizing, and classifying an HTTP request URL.
- `QueryParamMetadata`: Inferred query parameter schema, observed types, and optionality.
- `EndpointAggregate`: Aggregated API endpoint summarizing observations, latency stats, status code distribution, and raw transaction pointers.

## 4. Endpoint Normalization Engine (`@luxray/normalization`)

Documented in detail at [`docs/endpoint-normalization.md`](file:///d:/programming/NEXT/Luxray/docs/endpoint-normalization.md):
- **`UrlParser`**: RFC 3986 URL parsing, origin derivation, empty/trailing slash cleanup, and query extraction.
- **`SegmentClassifier`**: Conservative heuristics for numeric IDs, UUIDs, ULIDs, ObjectIds, hashes, prefixed IDs, slugs, and static words/versions.
- **`ParameterNamer`**: Contextual naming (`:productId`, `:reviewId`) and English plural singularization.
- **`QueryAnalyzer`**: Query value type inference (`string`, `number`, `boolean`, `array`, `null`) and schema tracking across observations.
- **`EndpointNormalizer`**: Coordinates URL parsing, dynamic detection, parameter naming, and canonical identity generation.
- **`EndpointAggregator`**: Aggregates thousands of raw `CapturedTransaction` instances into unified endpoint models with latency profiling and status code maps.
- **Progressive Multi-Observation Clustering**: Design specification in [`docs/progressive-multi-observation-clustering.md`](file:///d:/programming/NEXT/Luxray/docs/progressive-multi-observation-clustering.md).

## 5. Request & Response Schema Inference Engine (`@luxray/schema-inference`)

Documented in detail at [`docs/schema-inference.md`](file:///d:/programming/NEXT/Luxray/docs/schema-inference.md):
- **Intermediate Representation (IR)**: Decoupled AST supporting `string`, `integer`, `number` (float), `boolean`, `null`, `object`, `array`, `union`, and `any`.
- **`ContentDetector`**: MIME type validation and safe parsing with strict payload size limits (default 5MB).
- **`PrimitiveInferencer`**: Scalar classification differentiating between integers and floating point values.
- **`SampleRedactor`**: Configurable zero-leak credential and PII redaction for passwords, tokens, API keys, cookies, and secrets.
- **`ValueInferencer`**: Recursive JSON traversal with maximum nesting depth guards (default 20), array sample bounds (default 50), and credential-safe sample extraction.
- **`SchemaMerger`**: Progressive schema evolution merging multiple observations, tracking field optionality, nullability, integer-to-number promotion, empty-array progressive refinement, and union variants.
- **`ConfidenceEvaluator`**: Deterministic evidentiary scoring model deriving confidence scores and tiers ('low', 'medium', 'high') based on sample size and validity ratio.
- **`SchemaInferenceEngine`**: Endpoint-level aggregator segregating request schemas from response schemas (partitioned by HTTP status code AND normalized media type) with source transaction references and statistical provenance.
