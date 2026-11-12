# Luxray — Request & Response Schema Inference Engine

## 1. Overview & Architectural Intent

The **Schema Inference Engine** (`@luxray/schema-inference`) is an autonomous, deterministic subsystem within Luxray responsible for discovering, learning, and refining request and response data contracts from observed network traffic.

As browser sessions interact with target web applications, HTTP transactions are captured by `@luxray/capture-worker` and aggregated into canonical endpoint identities by `@luxray/normalization`. The Schema Inference Engine consumes these raw transactions and progressively constructs an evolving **Intermediate Representation (IR)** of the API data models without requiring prior knowledge, external AI models, or manual annotations.

```text
                                Captured Traffic
                                       │
                                       ▼
                       ┌───────────────────────────────┐
                       │    @luxray/capture-worker     │
                       │   (Body Bounds & Truncation)  │
                       └───────────────┬───────────────┘
                                       │ CapturedTransaction
                                       ▼
                       ┌───────────────────────────────┐
                       │     @luxray/normalization     │
                       └───────────────┬───────────────┘
                                       │ EndpointIdentity / EndpointAggregate
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                       @luxray/schema-inference                              │
│                                                                             │
│  ┌───────────────────────┐                    ┌──────────────────────────┐  │
│  │  MediaTypeNormalizer  │                    │      SampleRedactor      │  │
│  │ (Vendor +json, HTML)  │                    │(Fail-Closed Sanitization)│  │
│  └───────────┬───────────┘                    └────────────┬─────────────┘  │
│              │                                             │                │
│              ▼                                             ▼                │
│  ┌───────────────────────┐                    ┌──────────────────────────┐  │
│  │    ValueInferencer    │ ◄───────────────── │       SchemaMerger       │  │
│  │ (Recursive AST Walk)  │                    │ (Progressive Refinement) │  │
│  └───────────┬───────────┘                    └────────────┬─────────────┘  │
│              │                                             │                │
│              └───────────────────────┬─────────────────────┘                │
│                                      ▼                                      │
│                         ┌─────────────────────────┐                         │
│                         │  SchemaInferenceEngine  │                         │
│                         │(Per-Status + Media Type)│                         │
│                         └────────────┬────────────┘                         │
│                                      │                                      │
│                                      ▼                                      │
│                         ┌─────────────────────────┐                         │
│                         │   ConfidenceEvaluator   │                         │
│                         │(Validity vs Stability)  │                         │
│                         └─────────────────────────┘                         │
└──────────────────────────────────────┼──────────────────────────────────────┘
                                       ▼
                            EndpointSchemaAggregate
                    ├── request: InferredRequestDefinition (Primary)
                    ├── requests: Record<MediaType, InferredRequestDefinition>
                    └── responses: Record<StatusCode, Record<MediaType, InferredResponseDefinition>>
```

---

## 2. Decoupled Intermediate Representation (IR)

Rather than directly generating tightly-coupled JSON Schema Draft 7/2020-12 documents or Zod ASTs, the engine operates on a purpose-built Intermediate Representation defined in `@luxray/shared`:

### 2.1 Supported Types (`InferredSchemaType`)
- `'string'`: UTF-8 string values.
- `'integer'`: Numbers where `Number.isInteger(n) === true` and $-2^{53} < n < 2^{53}$.
- `'number'`: Floating point numbers or numeric fields where both integers and floats have been observed.
- `'boolean'`: Boolean literals (`true`, `false`).
- `'null'`: Explicit `null` values.
- `'object'`: Key-value dictionaries with named `FieldMetadata`.
- `'array'`: Lists with unified item schemas (`itemSchema: InferredSchema`).
- `'union'`: Polymorphic or conflicting data types (`variants: InferredSchema[]`).
- `'any'`: Unparseable, truncated, or unconstrained fallback schemas.

### 2.2 Field Metadata, Optionality & Confidence
Objects maintain field-level tracking via `FieldMetadata`:
```typescript
export interface FieldMetadata {
  readonly name: string;
  readonly schema: InferredSchema;
  readonly isOptional: boolean;
  readonly isNullable: boolean;
  readonly occurrences: number;
  readonly totalParentObservations: number;
  readonly sampleValues: readonly unknown[];
  readonly confidence?: SchemaConfidence;
}
```

#### Deterministic Rules for Optionality & Nullability:
1. **Optionality (`isOptional`)**:
   - In observation 1, a field is present &rarr; `occurrences = 1`, `totalParentObservations = 1`, `isOptional = false`.
   - In observation 2, the field is absent &rarr; `occurrences = 1`, `totalParentObservations = 2`, `isOptional = true`.
   - A field is strictly non-optional if and only if `occurrences === totalParentObservations`.
2. **Nullability (`isNullable`)**:
   - If a field is observed with `null`, `isNullable` becomes `true`.
   - The non-null type is preserved (e.g. `string` + `null` &rarr; `type: 'string', isNullable: true`).

---

## 3. Hardened Subsystem Architecture

### 3.1 Media Type Normalization & Multi-Representation Response Grouping (`MediaTypeNormalizer`)

Media types in HTTP headers frequently contain extra parameters (e.g. `charset=utf-8`, `boundary=...`) or legacy MIME aliases. The `MediaTypeNormalizer` enforces deterministic normalization:

| Content-Type Pattern | Normalized Canonical Media Type | Handling Behavior |
| :--- | :--- | :--- |
| `application/json; charset=utf-8` | `application/json` | Charset and parameters stripped; grouped under standard JSON. |
| `text/json`, `text/x-json` | `application/json` | Mapped to canonical standard JSON format. |
| `application/problem+json; charset=utf-8` | `application/problem+json` | **Preserved distinctly**. RFC 7807 problem schemas never overwrite standard JSON. |
| `application/vnd.api+json` | `application/vnd.api+json` | **Preserved distinctly**. Profile/vendor schemas maintained independently. |
| `text/html; charset=ISO-8859-1` | `text/html` | Parameters stripped; maintained as distinct HTML response representation. |
| `text/plain`, `text/csv`, `application/xml` | Canonical lowercase | Parameters stripped; distinct textual/XML representations preserved. |
| Missing / Empty / Undefined | `application/octet-stream` | Safe fallback representation. |

Responses are partitioned by both **HTTP Status Code** and **Canonical Media Type**:
```typescript
export interface EndpointSchemaAggregate {
  readonly endpointId: string;
  readonly request?: InferredRequestDefinition;
  readonly requests?: Record<string, InferredRequestDefinition>;
  readonly responses: Record<number, Record<string, InferredResponseDefinition>>;
  readonly lastUpdatedAt: number;
}
```
- Multiple representations for the same status code (e.g. 200 `application/json` alongside 200 `text/html`) coexist without cross-contamination.
- Accessor `schemaEngine.getResponse(endpointId, statusCode, mediaType?)` retrieves the targeted representation or defaults to `application/json`.

---

### 3.2 Sample-Value Safety & Redaction (`SampleRedactor`)

To protect against credential exposure in retained samples and snippets, `SampleRedactor` implements defense-in-depth heuristic sanitization:

- **Field-Name Inspection**: Case-insensitive matching against credential names: `password`, `passphrase`, `passwd`, `pwd`, `secret`, `token`, `authorization`, `auth`, `bearer`, `apiKey`, `cookie`, `session`, `jwt`, `privateKey`, `ssn`, `socialSecurity`, `creditCard`, `cvv`, `cvc`, `pin`, `clientSecret`.
- **Value Pattern Inspection**: Matches token and secret formats even when field names are arbitrary or generic:
  - JWT tokens (3 base64 segments).
  - Bearer tokens (`Bearer <token>`).
  - Basic auth credentials (`Basic <base64>`).
  - Stripe keys (`sk_live_...`, `pk_test_...`), GitHub tokens (`ghp_...`), AWS Access Keys (`AKIA...`).
  - Private key blocks (`-----BEGIN RSA PRIVATE KEY-----`).
  - Credit card numbers (13–19 digit patterns).
- **Structural Integrity**: Structural schema inference is 100% preserved (types remain `'string'`, `'number'`, `'object'`, etc.; nullability and optionality are unchanged). Only the stored sample values and snippet substrings are masked with `"[REDACTED]"`.
- **Snippet Sanitization**: Request and response snippets stored in `SchemaProvenance.samplePayloads` undergo recursive JSON redaction or regex token masking prior to storage.
- **Fail-Closed Guarantee**: If any unexpected error or circular reference is encountered during parsing or redaction, the engine fails closed, returning `"[REDACTED]"` or `"[CIRCULAR]"` rather than leaking raw data.
- **Realistic Security Posture**: Heuristics provide strong defense-in-depth against credentials and PII, but do not claim absolute zero-leak protection against arbitrary custom-obfuscated secrets.

---

### 3.3 Capture-to-Inference Payload Compatibility & Body Truncation

The capture worker enforces bounded memory consumption via `maxBodySizeBytes` (default 2MB) in `ResponseBodyResolver`. When an HTTP response exceeds this threshold, the capture worker flags `bodyTruncated: true` on the `CapturedResponse`.

Interaction between capture limits and schema inference:
1. **Truncated Payloads Are Never Inferred as Valid Schemas**:
   - Partial JSON payloads (cut off at arbitrary byte offsets) would corrupt schema inferences by omitting closing fields or failing syntax validation.
   - `SchemaInferenceEngine` explicitly checks `transaction.response.bodyTruncated`.
   - If truncated, the observation is recorded in `provenance.truncatedObservations` and `provenance.nonJsonObservations`, and the payload is **never parsed as a complete JSON schema**.
2. **Schema Preservation**:
   - If an endpoint was previously observed with complete, non-truncated payloads, subsequent truncated transactions increment truncation provenance but **do not corrupt or downgrade the existing verified schema**.
   - If no prior valid schema exists, the response schema is initialized to `{ type: 'any' }`.
3. **Limit Hierarchy**:
   - Capture Worker limit: `maxBodySizeBytes` (default 2MB).
   - Schema Inference limit: `maxPayloadSizeBytes` (default 5MB).
   - Payloads larger than 2MB are bounded at capture time; payloads between 2MB and 5MB (under custom capture worker configs) are processed safely; payloads exceeding 5MB are rejected by `ContentDetector`.

---

### 3.4 Empty-Array Progressive Refinement & Union Hygiene

- **Initial Empty Array**: An observation of `[]` produces `{ type: 'array', itemSchema: { type: 'any' } }`.
- **Refinement upon Population**: When a subsequent observation provides populated items (e.g. `[{ id: 1 }]`), the `any` item schema is refined to the concrete item schema (`object { id: integer }`).
- **Post-Population Empties**: Subsequent observations of `[]` do not revert the item schema back to `any`.
- **Heterogeneous Unions without `any` Pollution**: When heterogeneous types are observed across items or arrays (e.g. `[10]` followed by `["text"]`), an item schema union `number | string` is formed. Uninformative `any` variants are pruned during union consolidation.
- **Nested Array Refinement**: Multidimensional empty arrays (e.g. `[[]]`) correctly refine to `array of array of T` upon observing populated rows.

---

### 3.5 Evidentiary Confidence & Provenance Model (`ConfidenceEvaluator`)

The confidence model separates **parsing validity** from **structural stability**, ensuring that valid JSON payloads with conflicting, polymorphic structures do not produce misleading high confidence.

#### Confidence Dimensions:
1. **Sample Volume Factor ($S \in [0, 1]$)**:
   $$S = \min\left(1.0, \frac{N_{\text{valid}}}{10}\right)$$
   Measures whether sufficient observation history exists. Reaches 1.0 at 10 or more valid observations.
2. **Parsing Validity Ratio ($V \in [0, 1]$)**:
   $$V = \frac{N_{\text{valid}}}{N_{\text{total}}}$$
   Measures consistency against payload parse errors, truncation, and non-JSON noise.
3. **Structural Stability Ratio ($H \in [0.1, 1.0]$)**:
   Measures schema convergence and the absence of conflicting polymorphic variants:
   - Uniform primitive or required-field object: $H = 1.0$.
   - Object with optional fields: $H = 0.5 + 0.5 \times \frac{F_{\text{required}}}{F_{\text{total}}}$.
   - Union with $K$ conflicting variants: $H = \max(0.2, 1.0 - (K - 1) \times 0.25)$.
   - Unconstrained `any`: $H = 0.1$.
4. **Composite Multiplicative Score**:
   $$\text{Score} = \text{round}\Big(S \times (0.50 \times V + 0.50 \times H), 2\Big)$$
   *Multiplicative gating*: Sample volume gates the score. An endpoint observed only once ($S=0.1$) can never score higher than $0.10$, regardless of validity.

For clean empty-body endpoints (e.g. HTTP 204 No Content):
$$S_{\text{empty}} = \min\left(1.0, \frac{N_{\text{empty}}}{5}\right), \quad V_{\text{empty}} = \frac{N_{\text{empty}}}{N_{\text{total}}}$$
$$\text{Score} = \text{round}\Big(S_{\text{empty}} \times V_{\text{empty}}, 2\Big)$$

#### Confidence Tiers:
- **`'high'`**:
  Requires all of:
  - $\text{Score} \ge 0.75$
  - $N_{\text{valid}} \ge 10$ (or $N_{\text{empty}} \ge 5$)
  - $V \ge 0.85$ (low noise ratio)
  - $H \ge 0.70$ (structurally consistent!)
  *If $H < 0.70$ (e.g. polymorphic union with 3+ variants), the rating is strictly capped at `'medium'` or `'low'`.*
- **`'medium'`**: $\text{Score} \ge 0.35$ AND $N_{\text{valid}} \ge 3$.
- **`'low'`**: $\text{Score} < 0.35$ OR $N_{\text{valid}} < 3$.

#### Source Transaction References:
- `SchemaProvenance.transactionIds`: Tracks up to a configurable ring buffer capacity (default 100) of originating transaction IDs across progressive merges.

---

## 4. Resource Boundaries & DoS Protection

| Guardrail | Default Threshold | Behavior When Exceeded |
| :--- | :--- | :--- |
| **Max Payload Size** | 5 MB | Parsing halted; recorded as non-JSON / oversized in provenance without crash. |
| **Capture Body Bound** | 2 MB | Capture worker flags `bodyTruncated: true`; schema engine records `truncatedObservations`. |
| **Max Recursion Depth** | 20 levels | Subtrees beyond depth 20 are collapsed into `{ type: 'any' }`. |
| **Max Array Elements Sampled** | 50 items | Items after index 50 are skipped for inference efficiency. |
| **Max Retained Sample Values** | 5 values | Older sample values are evicted via FIFO ring buffer. |
| **Max Retained Transaction IDs** | 100 IDs | Capped ring buffer preventing memory exhaustion over long-running sessions. |
| **Max Retained Raw Snippets** | 5 snippets | Snippets redacted and truncated to 100 characters each. |

---

## 5. Verification & Test Suite

Validated across 46 unit and integration tests:
- **Baseline 20 Unit Scenarios**: Verifies primitive inference, nullability, optionality, nested objects, array types, unions, status code separation, malformed JSON, and resource boundaries.
- **Hardening 1 — Response Grouping**: Verifies `application/json`, `text/html`, and vendor MIME co-existence for the same status code without cross-contamination.
- **Hardening 2 — Sample Redaction**: Verifies automatic redaction of passwords, tokens, API keys, cookies, sessions, credit cards, CVVs, and raw payload snippets while preserving full schema type inference.
- **Hardening 3 — Empty-Array Refinement**: Verifies empty &rarr; populated &rarr; empty &rarr; heterogeneous union progressions and nested array refinements without permanent `any` pollution.
- **Hardening 4 — Confidence & Provenance**: Verifies deterministic multiplicative scoring, structural stability gating, tier transitions, noise penalty, empty-body rating, transaction ID preservation, and timestamp tracking.
- **Hardening 5 — Truncated Payload Safety**: Verifies that capture worker body truncation never produces broken schemas and preserves existing valid schemas.
- **Hardening 6 — Media Type Normalization**: Verifies parameter stripping, legacy alias mapping, vendor `+json` preservation, and multi-content-type segregation.
- **Hardening 7 — Adversarial Redaction & Security**: Verifies deeply nested credentials in generic field names, private key blocks, credit card numbers, and fail-closed circular reference handling.
- **Browser Traffic Integration Tests**: Validates end-to-end integration with live Chromium browser traffic captured through Playwright and CDP, including standard JSON, HTML, POST, 404, and large truncated responses.
