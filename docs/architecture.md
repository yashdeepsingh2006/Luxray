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

## 6. API Relationship Discovery Engine (`@luxray/relationship-discovery`)

Documented in detail at [`docs/api-relationship-discovery.md`](file:///d:/programming/NEXT/Luxray/docs/api-relationship-discovery.md):
- **Resource Identification & Decomposition**: Path segmentation, prefix stripping (`/api`, `/v1`), canonical noun singularization (`singularize`), resource hierarchy extraction, and action verb disambiguation (`activate`, `checkout`, `export`).
- **Endpoint Classification**: Categorizes endpoints into standard REST patterns (`COLLECTION_READ`, `RESOURCE_READ`, `RESOURCE_CREATE`, `RESOURCE_UPDATE`, `RESOURCE_DELETE`, `NESTED_COLLECTION_READ`, `NESTED_RESOURCE_READ`, `ACTION`, `UNKNOWN`).
- **Identifier Candidate Extraction**: Traverses path parameters, query parameters, request schemas, and 2xx response schemas (unwrapping common envelopes and array items) to isolate primary and foreign key candidates.
- **Multi-Signal Identifier Matching**: Matches identifiers across endpoints via exact naming, canonicalized alphanumeric forms, and resource-prefixed heuristics (`id` on `user` $\leftrightarrow$ `userId`), while preventing false positives between generic IDs across different resources.
- **Type Compatibility & Contradiction Detection**: Confirms type alignment and penalizes contradictions (e.g. string $\leftrightarrow$ boolean/array) with $-0.50$ penalty.
- **Privacy-Preserving Keyed HMAC Fingerprinting**: Replaces insecure default salts with explicit `fingerprintSecret`-backed HMAC-SHA-256 digests. Omission disables fingerprinting safely without plaintext fallback, and zero digests or raw samples are stored in exported relationship records.
- **Topology vs. Cardinality Disambiguation**: Decouples HTTP routing topology (`COLLECTION_TO_INSTANCE`, `PARENT_TO_CHILD_PATH`, `ACTION_DISPATCH`, `CROSS_RESOURCE_REFERENCE`) from data model cardinality (`ONE_TO_ONE`, `ONE_TO_MANY`, `MANY_TO_ONE`, `MANY_TO_MANY`, `UNKNOWN`).
- **High-Performance Inverted Indexing**: Employs resource and identifier token indexing to prune 85% to 99.9% of candidate endpoint pairs upfront, achieving 10,000 endpoint discovery in under 300 ms with bounded memory footprints (< 45 MB heap delta).
- **Canonical Representation Anchoring & Precision/Recall**: Anchors relationships to canonical read endpoints (`RESOURCE_READ` / `COLLECTION_READ`), eliminating verb cross-products and achieving 100% precision and 100% recall on ground truth evaluation ($TP=10, FP=0, FN=0$).
- **Deterministic Evidentiary Confidence Scoring**: Computes confidence scores ($0.0 \dots 1.0$) categorized into `LOW`, `MEDIUM`, and `HIGH` tiers with explainable reasons and penalties.
- **Explicit Lifecycle Governance**: Enforces `INFERRED` default state with explicit transition methods (`confirmRelationship`, `rejectRelationship`) that persist across incremental discovery runs without automatic promotion.

## 7. OpenAPI Specification Generator (`@luxray/openapi-generator`)

Documented in detail at [`docs/openapi-generator.md`](file:///d:/programming/NEXT/Luxray/docs/openapi-generator.md):
- **OAS 3.1.0 & 3.0.3 Target Dialects**: Generates standards-compliant OpenAPI 3.1.0 documents (using JSON Schema 2020-12 dialect and `type: ['string', 'null']`) or OpenAPI 3.0.3 documents (using `nullable: true`).
- **Path & Parameter Mapping**: Translates Express-style route parameters (`/users/:userId`) into OpenAPI URI templates (`/users/{userId}`) and synthesizes deterministic, RESTful `operationId`s and tags.
- **Parameter Schema Inference**: Heuristically detects scalar types and formats (UUID, integer, string) for path parameters based on observed request URL samples, and converts query parameter metadata into OpenAPI `ParameterObject`s with requiredness, types, and sample examples.
- **Request & Response Body Conversion**: Converts `InferredSchema` IR into OpenAPI `RequestBodyObject` and `ResponsesObject`, supporting multiple media types, status codes, and empty `204 No Content` responses.
- **Component Schema Extraction & Deduplication**: Emits recurring entity object schemas to `components.schemas` via structural fingerprinting (`computeSchemaFingerprint`), replacing redundant definitions with `$ref: '#/components/schemas/{Name}'`.
- **OpenAPI 3 Link Generation**: Translates discovered API relationships into OpenAPI `LinkObject`s attached to operation responses (linking e.g. `order.userId` to `getUserById`), complete with runtime parameter expressions (`$response.body#/userId`).
- **Analytical Metadata Extensions**: Embeds non-intrusive `x-luxray-*` extension fields documenting observation counts, response latency statistics, confidence scores, and entity IDs.
- **Zero-Dependency Native Serialization**: High-performance serializers for formatted JSON and clean, valid YAML without external runtime dependencies.


