# Luxray OpenAPI Generator Engine Architecture & Correctness Specifications

The `@luxray/openapi-generator` package provides deterministic, dependency-free generation of OpenAPI 3.1.0 and OpenAPI 3.0.3 specification documents from normalized API endpoints, inferred request/response schemas, and discovered relationship topology.

---

## 1. Architectural Role & Responsibilities

In the Luxray processing pipeline, the OpenAPI Generator is the export synthesis layer:

```
[ Captured Traffic ]
        │
        ▼
[ @luxray/normalization ] ─────────► Normalized Endpoints & Parameters
        │
        ▼
[ @luxray/schema-inference ] ──────► Request & Response Schema IR (InferredSchema)
        │
        ▼
[ @luxray/relationship-discovery ] ─► Discovered Relationships (ApiRelationship)
        │
        ▼
[ @luxray/openapi-generator ] ─────► OpenAPI 3.1.0 / 3.0.3 (JSON & YAML)
```

The generator produces complete, production-ready OpenAPI documents with:
1. **Parameterized Route Paths**: Converts internal colon parameters (`/users/:userId`) into standard OpenAPI URI templates (`/users/{userId}`).
2. **Globally Unique Operation IDs**: Synthesizes RESTful operation IDs (e.g. `getUserById`, `createUserOrder`, `activateUser`), deduplicating across paths and methods to guarantee 100% uniqueness.
3. **Conservative Parameter Inference**:
   - Path parameters strictly marked `required: true` as mandated by OAS.
   - Query parameters default to `required: false` to avoid treating empirical presence as contract requiredness, capturing observed frequency in `x-luxray-observed-presence`.
   - Path parameter scalar types and formats (UUID, integer, string) extracted strictly from corresponding positional path segments.
4. **Defensible Request Body Requiredness**:
   - Evaluates mutation verbs (`POST`, `PUT`, `PATCH`), zero empty body observations, and high confidence tiers before asserting `required: true`.
5. **Component Extraction & Semantic Isolation**:
   - Extracts recurring shapes to `components.schemas` via structural fingerprinting.
   - Preserves semantic distinction across entities: structurally identical but semantically distinct resources (e.g. `User` vs `Role`) remain distinct components.
   - Supports recursive and mutually recursive schemas without stack overflow.
6. **Justified OpenAPI 3 Links**:
   - Validates that target operation exists, target parameter is accepted, and runtime expression (`$response.body#/prop`) resolves against the source response object.
   - Enforces collection safety: collection endpoints (root arrays) never generate misleading element links.
   - Preserves unsupported or unconfirmed relationships in `x-luxray-relationships` extensions instead of discarding them.
7. **Specification Dialect Integrity**:
   - **OpenAPI 3.1.0**: Native `type: 'null'`, `type: ['string', 'null']`, JSON Schema 2020-12 dialect header.
   - **OpenAPI 3.0.3**: Strict OpenAPI 3.0 schema subset with `nullable: true`, zero array types, zero `type: 'null'` leaking into unions or schemas.
8. **Independent Specification Verification**:
   - Validated against official OpenAPI 3.1.0 and 3.0.3 specifications via `@readme/openapi-parser` and `yaml`.

---

## 2. Specification Version Support

| Feature | OpenAPI 3.1.0 (Default) | OpenAPI 3.0.3 |
| :--- | :--- | :--- |
| **Dialect** | JSON Schema 2020-12 | OpenAPI Schema Subset |
| **Nullable Primitive** | `type: ['string', 'null']` | `type: 'string', nullable: true` |
| **Null-only Type** | `type: 'null'` | `nullable: true` |
| **JSON Schema Dialect Header** | `https://json-schema.org/draft/2020-12/schema` | Omitted |
| **Union Representation** | `anyOf: [{ type: 'string' }, { type: 'null' }]` | `anyOf: [...], nullable: true` (no `type: 'null'` variant) |

---

## 3. Core Converter Pipeline

### 3.1 Path & Operation Converter (`path-converter.ts`)

- **URI Template Normalization**:
  Transforms `/api/v1/organizations/:orgId/projects/:projectId` into `/api/v1/organizations/{orgId}/projects/{projectId}`.
- **RESTful Operation ID Generation**:
  - `GET /users` ➔ `listUsers`
  - `GET /users/:id` ➔ `getUserById`
  - `POST /users` ➔ `createUser`
  - `PUT /users/:id` ➔ `updateUserById`
  - `PATCH /users/:id` ➔ `patchUserById`
  - `DELETE /users/:id` ➔ `deleteUserById`
  - `GET /users/:id/orders` ➔ `listUserOrders`
  - `POST /users/:id/activate` ➔ `activateUser`

### 3.2 Parameter Converter (`parameter-converter.ts`)

- **Path Parameters**:
  - Extracts observed values strictly from corresponding segment positions in sample URLs.
  - Matches RFC 4122 UUID pattern ➔ `{ type: 'string', format: 'uuid' }`.
  - Matches integer digits ➔ `{ type: 'integer' }`.
  - Otherwise ➔ `{ type: 'string' }`.
  - Enforces `required: true`.
- **Query Parameters**:
  - Defaults to `required: false` (conservative contract semantics).
  - Categorizes presence in `x-luxray-observed-presence` (`'always'` vs `'optional'`).
  - Filters out sensitive tokens (`[REDACTED]`, `***`, Bearer tokens, JWTs, API keys) from examples.

### 3.3 Schema Converter (`schema-converter.ts`)

Maps Luxray's `InferredSchema` IR to OpenAPI `SchemaObject`:
- **Primitives**: Maps `string`, `number`, `integer`, `boolean`, `null`, and `any`.
- **String Formats**: Infers `uuid`, `date-time`, `date`, `email`, `uri`, and `ipv4` from sample values.
- **Integers**: Differentiates `int32` vs `int64` based on observed integer ranges.
- **Objects**: Recursively processes `fields`, generating `properties` and `required` arrays (omitting optional fields). Directly converts object properties when extracting components to avoid self-referencing issues.
- **Arrays**: Converts `itemSchema` recursively into `items`.
- **Unions**: In 3.1, outputs `anyOf` with `type: 'null'`. In 3.0.3, eliminates `type: 'null'` and applies `nullable: true` to the `anyOf` parent schema.

### 3.4 Request & Response Converters (`request-converter.ts`, `response-converter.ts`)

- Evaluates defensible request-body requiredness based on mutation verbs, zero empty body observations, and high confidence tiers.
- Groups responses by HTTP status code and media type.
- Omits `content` on `204 No Content` responses while providing descriptive summary.
- Embeds analytical provenance extensions (`x-luxray-confidence`, `x-luxray-observations`).

### 3.5 Link Converter (`link-converter.ts`)

Discovered relationships from `@luxray/relationship-discovery` are synthesized into OpenAPI 3 links:
- Strictly verifies:
  1. Target operation exists.
  2. Target parameter exists in target operation.
  3. Source property exists on the source response object schema.
  4. Source response is not a collection array (collection safety).
  5. Relationship is confirmed/high-confidence and has evidentiary justification.
  6. Relationship is not explicitly `REJECTED`.
- Generates runtime link parameter expressions:
  ```json
  "links": {
    "GetUserByIdByUserId": {
      "operationId": "getUserById",
      "parameters": {
        "userId": "$response.body#/userId"
      },
      "description": "Discovered API relationship (REFERENCES) with 92% confidence",
      "x-luxray-relationship-id": "rel_order_user",
      "x-luxray-cardinality": "MANY_TO_ONE"
    }
  }
  ```
- Retains unsupported relationships in `x-luxray-relationships` operation extension.

### 3.6 Component Extraction & Semantic Isolation (`component-registry.ts`)

- Extracts recurring entity shapes into `components.schemas`.
- Structural fingerprinting (`computeSchemaFingerprint`) uses a `visited` set to safely handle recursive and mutually recursive structures without stack overflow.
- Keys component storage by `${suggestedName}::${fingerprint}`, preserving semantic isolation so that `User` and `Role` do not collapse into each other even if their shapes are identical.
- Automatically handles naming collisions by appending incrementing suffixes (`Item_2`).

### 3.7 Serializer (`serializer.ts`)

- **JSON Serialization**: Formatted output using `JSON.stringify(doc, null, indent)`.
- **YAML Serialization**: Native, dependency-free YAML serializer that guarantees:
  - Canonical OpenAPI top-level key ordering (`openapi`, `info`, `jsonSchemaDialect`, `servers`, `tags`, `paths`, `components`, etc.).
  - Proper quoting of URI templates (`"/users/{userId}":`) and special characters.
  - Safe scalar formatting for booleans, numbers, nulls, and multiline descriptions.

---

## 4. Usage Example

```typescript
import { OpenApiGenerator } from '@luxray/openapi-generator';

const generator = new OpenApiGenerator({
  openApiVersion: '3.1.0',
  info: {
    title: 'Acme Commerce API',
    version: '1.0.0',
    description: 'Reverse-engineered from network traffic capture.',
  },
  extractComponents: true,
  generateLinks: true,
  minRelationshipConfidence: 0.6,
  outputFormat: 'yaml',
});

// Generate OpenAPI document object
const document = generator.generate({
  endpoints: endpointAggregates,
  schemas: schemaAggregates,
  relationships: discoveredRelationships,
});

// Or generate formatted YAML string directly
const yamlString = generator.generateYaml({
  endpoints: endpointAggregates,
  schemas: schemaAggregates,
  relationships: discoveredRelationships,
});

// Inspect generation metrics
const metrics = generator.getMetrics();
console.log(`Generated ${metrics?.totalPaths} paths and ${metrics?.totalLinks} relationship links`);
```
