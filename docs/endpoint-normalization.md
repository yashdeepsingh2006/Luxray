# Luxray — Endpoint Normalization & Aggregation Architecture

## 1. Overview

The **Endpoint Normalization Engine** (`@luxray/normalization`) transforms raw, noisy HTTP request URLs and capture transactions into standardized, deterministic API endpoint definitions. It forms the second major milestone in the Luxray API Intelligence Platform.

```text
[Raw Captured Transactions]
            │
            ▼
┌────────────────────────┐
│       UrlParser        │ ──► Protocol, Origin, Clean Path, Query Map
└───────────┬────────────┘
            │
            ▼
┌────────────────────────┐
│   SegmentClassifier    │ ──► Static vs Dynamic Detection (UUID, Numeric, Prefixed, etc.)
└───────────┬────────────┘
            │
            ▼
┌────────────────────────┐
│     ParameterNamer     │ ──► Contextual / Singularized Parameter Tokens (:id, :productId)
└───────────┬────────────┘
            │
            ▼
┌────────────────────────┐
│   EndpointNormalizer   │ ──► Canonical EndpointIdentity & NormalizedEndpoint
└───────────┬────────────┘
            │
            ▼
┌────────────────────────┐
│   EndpointAggregator   │ ──► Observation Counting, Latency Stats, Query Schemas
└────────────────────────┘
```

---

## 2. Endpoint Identity Strategy

An endpoint identity in Luxray represents a distinct API interface contract. It is formed by the tuple:

$$\text{EndpointIdentity} = (\text{Method}, \text{Origin}, \text{NormalizedPath})$$

### Canonical ID Format
```text
METHOD Origin/NormalizedPath
```

### Examples
- `GET https://api.example.com/api/users/:id`
- `POST https://api.example.com/api/users/:id`
- `GET https://staging.example.com/api/users/:id`
- `GET http://localhost:3000/api/users/:id`

### Identity Rules
1. **HTTP Method Distinction**: `GET /users/:id` and `POST /users/:id` are strictly distinct endpoint identities.
2. **Host / Origin Distinction**: `https://api.example.com/users` and `https://dev.example.com/users` are preserved as distinct endpoints.
3. **Query Parameter Independence**: Query parameter values do **not** affect endpoint identity. Both `/products?page=1&limit=20` and `/products?page=2&limit=50` resolve to `GET https://api.example.com/products`.
4. **URL Fragment Stripping**: Client-side hash fragments (`#section`) are stripped from endpoint identity.

---

## 3. Dynamic Parameter Detection Heuristics

The engine implements deterministic heuristics with a conservative fallback bias: **False-positive route merging is more damaging than failing to identify a dynamic parameter.** When confidence is insufficient, the segment is preserved as static.

### Classification Precedence

| Priority | Pattern Type | Rule / Regex | Example Value | Result |
| :--- | :--- | :--- | :--- | :--- |
| **1** | **Reserved Static** | Exact match in static keyword list or file extension | `api`, `users`, `login`, `status`, `health`, `favicon.ico` | Preserved static |
| **2** | **API Version** | `^v\d+(\.\d+)?([a-zA-Z]+[0-9]*)?(-[a-zA-Z0-9]+)*$` | `v1`, `v2`, `v1.0`, `v2023-01-01`, `v1beta1` | Preserved static |
| **3** | **Numeric ID** | `^\d+$` | `123`, `4567890`, `0` | Dynamic (`numeric`) |
| **4** | **UUID** | Standard 8-4-4-4-12 hex string (case-insensitive) | `550e8400-e29b-41d4-a716-446655440000` | Dynamic (`uuid`) |
| **5** | **ULID** | 26-character Crockford Base32 (`^[0-9A-HJ-KM-NP-Za-km-np-z]{26}$`) | `01ARZ3NDEKTSV4RRFFQ69G5FAV` | Dynamic (`ulid`) |
| **6** | **MongoDB ObjectId**| 24-character hexadecimal string (`^[0-9a-fA-F]{24}$`) | `507f1f77bcf86cd799439011` | Dynamic (`objectid`) |
| **7** | **Hexadecimal Hash**| 16–64 hex chars with at least one digit | `4b825dc642cb6eb9a060e54bf8d69288fbee4904` | Dynamic (`hex`) |
| **8** | **Prefixed ID** | Business prefix + numeric/alphanumeric suffix (`cus_12345`, `ORD-2026-001`, `INV-2023-99`) | `cus_998877`, `ORD-2026-001` | Dynamic (`prefixed`) |
| **9** | **Slug** | 3+ hyphenated alphanumeric words OR 2+ hyphenated words preceded by plural resource collection | `how-to-build-apis`, `my-first-post-2026`, `posts/tech-news` | Dynamic (`slug`) |
| **10**| **Hashid / Mixed** | 6–20 characters containing both letters and numbers | `abc123`, `usr88a99` | Dynamic (`hashid`) |
| **11**| **Fallback** | All other strings | `active`, `me`, `profile`, `archived` | Preserved static |

---

## 4. Parameter Naming Rules

When dynamic segments are detected, the `ParameterNamer` infers clean, semantic parameter tokens:

1. **Single Dynamic Parameter**:
   - Defaults to `:id` to match standard REST patterns (e.g. `/api/users/123` &rarr; `/api/users/:id`).
   - If classified as a slug: `:slug` (e.g. `/posts/my-post` &rarr; `/posts/:slug`).
2. **Nested / Multiple Dynamic Parameters**:
   - Uses the singularized form of the preceding segment to prevent collisions.
   - Example: `/products/123/reviews/45`
     - Predecessor of `123` is `products` &rarr; singularized to `product` &rarr; `:productId`
     - Predecessor of `45` is `reviews` &rarr; singularized to `review` &rarr; `:reviewId`
     - Result: `/products/:productId/reviews/:reviewId`
3. **Disambiguation**:
   - If two parameters in the same path resolve to the same name, a numerical suffix is appended (e.g. `:itemId`, `:itemId_2`).

---

## 5. Query Parameter Analysis & Aggregation

Query parameters are analyzed across multiple observations:

- **Type Inference**: Scans values and infers `number`, `boolean`, `string`, `null`, or `array`.
- **Optionality (`required`)**: A query parameter is marked `required: true` only if observed in 100% of all requests to that endpoint.
- **Repeated Parameters**: `?tag=a&tag=b` or bracket notation `?filter[]=x&filter[]=y` are normalized to base keys with `isArray: true`.
- **Sample Values**: Up to 5 unique sample values are retained for developer inspection.

---

## 6. Trade-Offs & Edge Case Handling

1. **Conservative vs. Aggressive Normalization**:
   - *Trade-off*: An aggressive regex might turn `/users/active` into `/users/:id` because `active` is a single word following `users`. This destroys API discovery by conflating filtering routes with resource retrieval.
   - *Design Choice*: `SegmentClassifier` maintains an extensive set of reserved static words (`active`, `me`, `all`, `status`, etc.). `/users/active` stays `/users/active`, while `/users/123` becomes `/users/:id`.
2. **API Versioning**:
   - Strings like `v1`, `v2`, `v1.0`, `v2023-01-01`, and `v1beta1` contain digits, which naive numeric/alphanumeric regexes would classify as dynamic. Luxray treats version patterns as strictly static.
3. **Path Sanitization**:
   - Repeated slashes (`/api//users///123`) are collapsed.
   - Trailing slashes (`/users/` vs `/users`) are normalized to the non-trailing form (preserving `/` for root).
   - URI encoding (`%20`, `%3A`) is safely decoded.

---

## 7. How to Run Tests

From the monorepo root:

```bash
# Run unit & integration tests for @luxray/normalization
pnpm --filter @luxray/normalization test

# Run all tests across the entire monorepo
pnpm test

# Run strict TypeScript typecheck
pnpm --filter @luxray/normalization run typecheck
```

