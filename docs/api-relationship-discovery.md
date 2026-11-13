# Luxray — API Relationship Discovery Engine

## 1. Architectural Overview & System Topology

The **API Relationship Discovery Engine** (`@luxray/relationship-discovery`) is the core analytical component of the Luxray intelligence platform. It synthesizes normalized endpoints (`@luxray/normalization`) and inferred request/response schemas (`@luxray/schema-inference`) to discover, classify, and explain semantic relationships across an observed API landscape.

```text
+-------------------------+      +-------------------------------+
|   Endpoint Aggregates   |      |   Endpoint Schema Aggregates  |
|  (@luxray/normalization)|      |   (@luxray/schema-inference)  |
+------------+------------+      +---------------+---------------+
             |                                   |
             +-----------------+                 |
                               v                 v
                      +-----------------------------------+
                      |   RelationshipDiscoveryEngine     |
                      +-----------------+-----------------+
                                        |
         +------------------------------+------------------------------+
         |                              |                              |
         v                              v                              v
+--------------------+        +--------------------+        +--------------------+
| ResourceIdentifier |        | EndpointClassifier |        |IdentifierExtractor |
| & Path Hierarchy   |        | (REST Semantics)   |        | (Privacy-Preserved)|
+---------+----------+        +---------+----------+        +---------+----------+
          |                             |                             |
          +----------------------+      |      +----------------------+
                                 v      v      v
                             +--------------------+
                             | RelationshipScorer |
                             | (Deduplicated IR)  |
                             +----------+---------+
                                        |
                                        v
                             +--------------------+
                             |  ApiRelationship[] |
                             | (Stable IDs & State|
                             +--------------------+
```

### Core Design Principles

1. **Deterministic Discovery**: Zero probabilistic black-boxes, external AI/LLMs, or unpredictable heuristics. Given the same endpoint aggregates and schemas, the engine produces identical relationship topologies.
2. **Structural Hierarchy vs. Identifier References Disambiguation**: The engine cleanly distinguishes structural hierarchy (e.g., `/users/:userId/orders` nested under `/users/:userId`) from cross-entity property references (e.g., `order.userId` referencing `user.id`). Both can exist simultaneously without conflation.
3. **Explicit Lifecycle State Transitions & ID Stability**: Discovered relationships initialize strictly in the `INFERRED` state. High confidence scores never automatically transition a relationship to `CONFIRMED`. Consumers must explicitly trigger state transitions via `confirmRelationship()` or `rejectRelationship()`. Relationship IDs are stable across type evolution (e.g. `rel:reference:A->B:propA->propB`).
4. **Transparent Explainability**: Every relationship provides comprehensive mathematical provenance: deduplicated evidentiary factors (`EvidenceRecord`), scoring contributions ($w_i$), penalty reasons, and qualitative confidence tiers (`LOW`, `MEDIUM`, `HIGH`).
5. **Identifier Privacy & Zero-Leak Credential Discipline**:
   - Sensitive credential names (`apiKey`, `password`, `authToken`, `bearerToken`, `secretKey`, `pinCode`, `otpCode`) are blocked from candidate extraction.
   - Value overlap matching uses **salted cryptographic fingerprints** (`sha256(salt + val)`).
   - Raw scalar samples are never retained in relationship evidence details or exported metadata.

---

## 2. Domain Models & Contracts

The shared contracts are defined in `@luxray/shared` and extended in `@luxray/relationship-discovery`:

### 2.1 Endpoint Classification

```typescript
export type EndpointClassificationType =
  | 'COLLECTION_READ'        // e.g. GET /users
  | 'RESOURCE_READ'          // e.g. GET /users/:userId, GET /users/me
  | 'RESOURCE_CREATE'        // e.g. POST /users
  | 'RESOURCE_UPDATE'        // e.g. PUT/PATCH /users/:userId
  | 'RESOURCE_DELETE'        // e.g. DELETE /users/:userId
  | 'NESTED_COLLECTION_READ' // e.g. GET /users/:userId/orders
  | 'NESTED_RESOURCE_READ'   // e.g. GET /users/:userId/orders/:orderId
  | 'ACTION'                 // e.g. POST /users/:userId/activate, GET /orders/history
  | 'UNKNOWN';               // e.g. GET /health
```

### 2.2 Relationship Types, Routing Topology, and Entity Cardinality

To maintain clean architectural boundaries, Luxray strictly separates **relationship semantics**, **endpoint routing topology**, and **entity-level data model cardinality**:

```typescript
/**
 * Resource-level semantic relationship between API resources.
 */
export type RelationshipType =
  | 'COLLECTION_INSTANCE'  // Collection view to instance view of the same resource (e.g. GET /users -> GET /users/:id)
  | 'PARENT_CHILD'          // Structural containment between distinct parent and child resources (e.g. /users/:id/orders)
  | 'REFERENCES'            // Cross-resource property reference (e.g. order.userId -> user.id)
  | 'ACTION'                // Action execution / operation on a resource instance (e.g. POST /users/:id/activate)
  | 'UNKNOWN'
  /** @deprecated Use cardinality='ONE_TO_MANY' or type='COLLECTION_INSTANCE' */
  | 'ONE_TO_MANY'
  /** @deprecated Use cardinality='MANY_TO_ONE' */
  | 'MANY_TO_ONE'
  /** @deprecated Use cardinality='ONE_TO_ONE' */
  | 'ONE_TO_ONE'
  /** @deprecated Use cardinality='MANY_TO_MANY' */
  | 'MANY_TO_MANY';

/**
 * Endpoint routing and structural hierarchy topology between endpoints.
 */
export type EndpointTopologyType =
  | 'COLLECTION_TO_INSTANCE'   // e.g. GET /users -> GET /users/:id
  | 'PARENT_TO_CHILD_PATH'      // e.g. GET /users/:id -> GET /users/:id/orders
  | 'ACTION_DISPATCH'           // e.g. GET /users/:id -> POST /users/:id/activate
  | 'CROSS_RESOURCE_REFERENCE'; // e.g. GET /orders/:id -> GET /users/:id via foreign key

/**
 * Inferred data model cardinality between entities.
 */
export type EntityCardinality =
  | 'ONE_TO_ONE'
  | 'ONE_TO_MANY'
  | 'MANY_TO_ONE'
  | 'MANY_TO_MANY'
  | 'UNKNOWN';
```

For instance, `GET /users` $\rightarrow$ `GET /users/:userId` is classified as `type: 'COLLECTION_INSTANCE'`, `topology: 'COLLECTION_TO_INSTANCE'`, with cardinality `UNKNOWN` (routing collection to instance is not a database cardinality claim).

### 2.3 Evidence & Confidence Model

```typescript
export type EvidenceKind =
  | 'PATH_HIERARCHY'
  | 'IDENTIFIER_NAME_MATCH'
  | 'SCHEMA_TYPE_MATCH'
  | 'SAMPLE_VALUE_OVERLAP'
  | 'MULTI_OBSERVATION_CONSISTENCY'
  | 'CONTRADICTION';

export interface EvidenceRecord {
  readonly kind: EvidenceKind;
  readonly weight: number;
  readonly description: string;
  readonly details?: Record<string, unknown>;
}

export interface RelationshipConfidence {
  readonly score: number; // strictly 0.0 to 1.0
  readonly tier: 'LOW' | 'MEDIUM' | 'HIGH';
  readonly reasons: readonly string[];
  readonly penalties: readonly string[];
}
```

### 2.4 Unified `ApiRelationship` Contract

```typescript
export interface ApiRelationship {
  readonly id: string; // Stable identifier: rel:structural:A->B, rel:collection:A->B, rel:reference:A->B:propA->propB
  readonly sourceEndpointId: string;
  readonly targetEndpointId: string;
  readonly type: RelationshipType;
  readonly topology?: EndpointTopologyType;
  readonly cardinality?: EntityCardinality;
  readonly status: 'INFERRED' | 'CONFIRMED' | 'REJECTED';
  readonly confidence: RelationshipConfidence;
  readonly evidence: readonly EvidenceRecord[];
  readonly sourceProperty?: string;
  readonly targetProperty?: string;
  readonly metadata?: Record<string, unknown>;
  readonly discoveredAt: number;
  readonly updatedAt: number;
}
```

---

## 3. Subsystem Architecture

### 3.1 Resource Identification & Path Decomposition (`src/resources/resource-identifier.ts`)

- **Prefix Stripping**: Normalizes API prefixes (`/api`, `/v1`, `/v2`, `/rest`, `/public`, `/internal`). Safely ignores versioned words like `/versions`, `/vendors`.
- **Identity Alias Detection**: Explicitly recognizes `me`, `self`, `current`, `mine` as parameter identity aliases (e.g. `/users/me` identifies `user` with param `me`), ensuring they are classified as `RESOURCE_READ` rather than false nested collections.
- **Singular/Plural Normalization**: Utilizes the deterministic noun singularizer from `@luxray/normalization` to convert plural URL segments to canonical entity names (e.g. `users` $\rightarrow$ `user`, `categories` $\rightarrow$ `category`).
- **Hierarchy Extraction**: Tracks resource nesting along path segments (e.g., `/users/:userId/orders` records `user` as parent and `order` as nested child).
- **Action & Sub-View Disambiguation**: Differentiates operational actions and sub-views from resources by inspecting terminal verbs (`activate`, `deactivate`, `checkout`, `export`, `login`, `reset`, `history`, `stats`, `summary`, `overview`).

### 3.2 Endpoint Classification (`src/resources/endpoint-classifier.ts`)

Classifies endpoints by evaluating:
1. HTTP method (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`).
2. Terminal segment syntax (static segment vs. dynamic parameter `:id` or identity alias `me`).
3. Resource nesting depth (single resource vs. nested resources).
4. System utility signatures (single-segment paths matching `health`, `metrics`, `ping` return `UNKNOWN`).

### 3.3 Identifier Candidate Extraction (`src/identifiers/identifier-extractor.ts`)

Extracts candidate keys across four distinct origin locations:
1. **Path Parameters**: Parsed from path templates (e.g., `:userId`).
2. **Query Parameters**: Extracted from `queryParams` metadata (e.g., `?userId=101`).
3. **Request Schemas**: Traversed from `InferredSchema` IR for JSON request bodies.
4. **Response Schemas**: Traversed from 2xx response bodies (`InferredSchema` IR), unwrapping common REST envelopes (`data`, `items`, `results`, `records`) and array item schemas.

**Security & Privacy Filter**:
- Automatically suppresses any property containing `password`, `secret`, `token`, `apikey`, `privatekey`, `authcode`, `authtoken`, `cookie`, `pin`, `otp`, `signature`.
- Computes keyed HMAC-SHA-256 fingerprints for sample values (`sampleFingerprints`) using the configured `fingerprintSecret`.
- If `fingerprintSecret` is omitted or empty, fingerprinting is completely disabled and `sampleFingerprints` is left `undefined`. The engine **never** falls back to plaintext comparisons or insecure hardcoded salts.

### 3.4 Multi-Signal Identifier Matching (`src/identifiers/identifier-matcher.ts`)

Compares candidate identifiers between endpoints $A$ and $B$:
- **Name Matching**:
  - Exact: `userId` == `userId`
  - Canonical: `user_id` == `userId`
  - Resource-Prefixed: `id` on resource `user` matches `userId` on another endpoint.
  - **False-Positive Prevention**: Generic `id` on resource `post` and `id` on resource `comment` are recognized as independent primary keys of different entities, preventing spurious cross-entity matches.
- **Type Compatibility**:
  - `string` $\leftrightarrow$ `string`, `integer` $\leftrightarrow$ `number`: Fully compatible ($+0.15$).
  - `string` (path param) $\leftrightarrow$ `number` (JSON payload): Weakly compatible (REST parameter serialization).
  - Incompatible scalar types (e.g., `string` $\leftrightarrow$ `boolean` or `integer` $\leftrightarrow$ `object`): Flagged as a `CONTRADICTION` with a $-0.50$ penalty.
- **Privacy-Preserving Sample Overlap via Keyed HMAC-SHA-256**:
  - Overlap is calculated strictly via HMAC fingerprints: $\frac{|A \cap B|}{\min(|A|, |B|)}$.
  - When unconfigured, value-overlap evaluation is skipped without errors or insecure fallbacks.
  - Zero-leak discipline: neither raw scalar sample values nor cryptographic HMAC digests are retained in exported `ApiRelationship` records. `EvidenceRecord.details` contains only `intersectionCount` and `overlapRatio`.
  - **Pseudonymization Disclosure**: HMAC digests are pseudonymous, not irreversibly anonymous. When the underlying identifier domain is predictable or small (e.g. sequential integers 1..1000), an adversary with dictionary access can re-identify values via offline dictionary attacks. Therefore, callers must supply high-entropy secrets ($\ge 32$ bytes / 256 bits) per workspace or tenant.

### 3.5 Key Rotation Operational Guide

- **Secret Key Scope**: `fingerprintSecret` can be configured per tenant, workspace, or environment. Cross-tenant isolation is guaranteed because different secret keys produce completely non-matching HMAC digests even for identical plaintext values.
- **Runtime Key Rotation**: Callers can dynamically rotate keys using `engine.setFingerprintSecret(newSecret)`.
- **Rotation Impact**: Rotating `fingerprintSecret` changes computed digests. Historical in-memory candidate fingerprints will not match newly computed fingerprints until endpoints are re-analyzed.
- **Zero Invalidation of Exported Topologies**: Because exported `ApiRelationship` records store only mathematical evidence summaries (`intersectionCount`, `overlapRatio`, `confidence.score`) rather than HMAC hashes, rotating the secret key does not invalidate or corrupt existing persisted relationship records.
- **Recommended Rotation Procedure**:
  1. Call `engine.setFingerprintSecret(newKey)` with a new high-entropy secret.
  2. Trigger `engine.discoverRelationships()` across registered endpoint aggregates.
  3. The engine updates in-memory candidates and recalculates overlap scores while strictly preserving all existing user-asserted `CONFIRMED` and `REJECTED` lifecycle states.

---

## 4. Confidence Scoring Model

The confidence score is computed deterministically:

$$\text{Score} = \min\left(1.0, \max\left(0.0, \sum_{i \in \text{UniqueEvidence}} w_i - \sum_{j} \text{penalty}_j + \text{bonus}\right)\right)$$

### Evidentiary Weights

| Evidence Kind | Trigger Condition | Weight |
| :--- | :--- | :--- |
| `PATH_HIERARCHY` | Resource is structurally nested under parent | $+0.45$ |
| `PATH_HIERARCHY` | Collection-to-detail REST hierarchy | $+0.40$ |
| `IDENTIFIER_NAME_MATCH` | Resource-prefixed match (`id` $\leftrightarrow$ `userId`) | $+0.35$ |
| `IDENTIFIER_NAME_MATCH` | Exact name match (`userId` $\leftrightarrow$ `userId`) | $+0.30$ |
| `IDENTIFIER_NAME_MATCH` | Canonical name match (`user_id` $\leftrightarrow$ `userId`) | $+0.25$ |
| `SCHEMA_TYPE_MATCH` | Matching or compatible primitive data types | $+0.15$ |
| `SAMPLE_VALUE_OVERLAP` | Empirically observed shared identifier fingerprints | $+0.15 \dots +0.35$ |
| `MULTI_OBSERVATION_CONSISTENCY` | $\ge 3$ distinct signal kinds (no contradictions) | $+0.10$ |
| `CONTRADICTION` | Incompatible types (e.g. string $\leftrightarrow$ boolean/array) | $-0.50$ |

### Evidence Deduplication Guard & Correlated Signal Control

1. **Stable Evidence Identity**: Evidence records are strictly deduplicated by `${kind}|${sourceProperty}->${targetProperty}|${description}` prior to scoring. Distinct property pairs sharing generic descriptions are preserved, while identical duplicate evidence records are never double-counted.
2. **Distinct Signal Kinds Requirement**: The multi-observation consistency bonus ($+0.10$) strictly requires positive evidence across $\ge 3$ distinct evidence kinds (`PATH_HIERARCHY`, `IDENTIFIER_NAME_MATCH`, `SCHEMA_TYPE_MATCH`, `SAMPLE_VALUE_OVERLAP`). Multiple observations of the same kind do not inflate the score.
3. **Contradiction Override**: Any contradiction penalty strictly suppresses the multi-signal bonus.

---

## 5. Lifecycle Management

```text
                  +--------------------------------+
                  |  discoverRelationships()       |
                  +---------------+----------------+
                                  |
                                  v
                  +--------------------------------+
                  |          [ INFERRED ]          |
                  +---------------+----------------+
                                  |
               +------------------+------------------+
               |                                     |
    confirmRelationship(id)               rejectRelationship(id)
               |                                     |
               v                                     v
+-------------------------------+   +--------------------------------+
|         [ CONFIRMED ]         |   |          [ REJECTED ]          |
+-------------------------------+   +--------------------------------+
  (Preserved across rediscoveries)     (Preserved across rediscoveries)
```

1. **State Persistence Across Incremental Runs**: When `discoverRelationships()` runs on updated traffic observations, relationships that have been confirmed or rejected maintain their user-asserted status.
2. **Stale Inferred Relationship Pruning**: If an unconfirmed `INFERRED` relationship drops below the confidence threshold or is no longer present in observations, it is pruned from active relationships. User decisions (`CONFIRMED` or `REJECTED`) are strictly preserved.
3. **In-Memory Boundary**: The engine is purely in-memory. Persistence across process restarts requires external serialization (e.g. database or state snapshot).

---

## 6. Topology vs. Cardinality Disambiguation

Endpoint routing topology describes HTTP path routing relationships, whereas entity cardinality describes the underlying domain data model relationships.

| Routing Topology | Relationship Type | Entity Cardinality | Example Endpoints | Rationale |
| :--- | :--- | :--- | :--- | :--- |
| `COLLECTION_TO_INSTANCE` | `COLLECTION_INSTANCE` | `UNKNOWN` | `GET /users` $\rightarrow$ `GET /users/:id` | Collection view to instance view of the same resource |
| `PARENT_TO_CHILD_PATH` | `PARENT_CHILD` | `UNKNOWN` | `GET /users/:id` $\rightarrow$ `GET /users/:id/orders` | Structural path nesting scopes child collection under parent instance |
| `ACTION_DISPATCH` | `ACTION` | `UNKNOWN` | `GET /users/:id` $\rightarrow$ `POST /users/:id/activate` | Procedural RPC-style action mutating an existing resource instance |
| `CROSS_RESOURCE_REFERENCE` | `REFERENCES` | `MANY_TO_ONE` | `GET /orders` $\rightarrow$ `GET /users/:id` | Collection items possess foreign key userId referencing target resource detail |
| `CROSS_RESOURCE_REFERENCE` | `REFERENCES` | `UNKNOWN` | `GET /orders/:id` $\rightarrow$ `GET /users/:id` | Detail payload contains userId; without DDL uniqueness constraints, 1:1 cannot be assumed |

---

## 7. Performance Characteristics & Benchmark Results

### 7.1 Inverted Indexing & Candidate Pair Pruning

Rather than evaluating all $N \times (N - 1)$ pairs in an unpruned $O(N^2)$ cartesian product, the discovery engine builds two inverted indices during extraction:
1. **Resource Index**: Groups endpoints by canonical primary resource name (for structural `PARENT_CHILD` and `COLLECTION_TO_INSTANCE` routing relationships).
2. **Identifier Key Index**: Groups endpoints by candidate identifier tokens (canonical names and resource-prefixed keys).

Pairs that share neither a primary resource nor any identifier candidate keys are pruned upfront before detailed evaluation. This eliminates 85% to 99.9% of potential endpoint pair evaluations.

### 7.2 Empirical Benchmark Suite

Measured using `benchmarks/discovery.bench.ts` on Node.js v24.19.0 (win32 x64, AMD Ryzen 7 7435HS 16 cores, 23.69 GB RAM) with a warm-up run followed by 3 repetitions:

| Endpoints ($N$) | Median Total Time (Spread) | Extract Time | Score Time | Pairs Evaluated | Pairs Pruned (%) | Identifier Comps | Discovered Rels | Peak Heap $\Delta$ | Peak RSS |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **100** | 6.9 ms [5.5 - 7.3] | 4.2 ms | 2.8 ms | 1,476 | 8,424 (85.1%) | 1,316 | 305 | 1.26 MB | 83.6 MB |
| **1,000** | 41.0 ms [39.3 - 41.9] | 23.6 ms | 17.5 ms | 9,636 | 989,364 (99.0%) | 4,792 | 1,887 | 6.63 MB | 142.3 MB |
| **5,000** | 139.8 ms [132.8 - 163.8] | 90.3 ms | 49.4 ms | 43,636 | 24,951,364 (99.8%) | 16,792 | 8,387 | 10.93 MB | 286.8 MB |
| **10,000** | 272.1 ms [263.8 - 326.2] | 168.9 ms | 96.1 ms | 86,136 | 99,903,864 (99.9%) | 31,792 | 16,512 | 39.93 MB | 425.8 MB |

#### Dense Synthetic Reference Benchmark (N = 500)
- **Configuration**: 500 endpoints across 20 entities with dense shared foreign keys (`orgId`, `userId`) across all endpoints.
- **Results**: Total time: 684.5 ms, Pairs Evaluated: 249,500, Discovered Relationships: 1,246, Peak RSS: 425.9 MB. Demonstrates graceful degradation under worst-case shared key density.

### 7.3 Scalability Guarantees
- **10,000 Endpoints in $< 300$ ms**: Pair pruning scales near-linearly with domain entities.
- **Bounded Heap Consumption**: Peak memory footprint remains under 45 MB heap delta for 10,000 endpoints.
- **Deterministic Throughput**: Execution times remain consistent across repetitions with zero memory leaks.
