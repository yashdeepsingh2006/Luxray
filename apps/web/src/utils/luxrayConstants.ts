import type { BootstrapIconName } from "@/components/common/BootstrapIcon";

export interface ApiTarget {
  id: string;
  name: string;
  series: string;
  tagline: string;
  baseUrl: string;
  endpointsCaptured: number;
  schemaConfidence: number;
  avgLatencyMs: number;
  status: "idle" | "capturing" | "analyzed";
  description: string;
  sampleEndpoints: {
    method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
    path: string;
    status: number;
    latencyMs: number;
  }[];
  schemaSnippet: string;
  features: string[];
}

export const API_TARGETS: ApiTarget[] = [
  {
    id: "stripe-fintech",
    name: "Stripe Billing & Payments",
    series: "FINTECH PROTOCOL",
    tagline: "Autonomous capture of high-frequency idempotency keys, dynamic payment intents, and webhook schemas.",
    baseUrl: "https://api.stripe.com/v1",
    endpointsCaptured: 64,
    schemaConfidence: 99.8,
    avgLatencyMs: 18,
    status: "analyzed",
    description:
      "Captures and normalizes polymorphic payment intent states, nested card verification tokens, and dynamic surcharge calculations across multi-region edge gateways.",
    sampleEndpoints: [
      { method: "POST", path: "/v1/payment_intents", status: 200, latencyMs: 24 },
      { method: "GET", path: "/v1/customers/:customerId/sources", status: 200, latencyMs: 16 },
      { method: "POST", path: "/v1/refunds", status: 201, latencyMs: 31 },
      { method: "GET", path: "/v1/invoices/:invoiceId/lines", status: 200, latencyMs: 14 },
    ],
    schemaSnippet: `{
  "type": "object",
  "required": ["id", "amount", "currency", "status"],
  "properties": {
    "id": { "type": "string", "pattern": "^pi_[a-zA-Z0-9]+" },
    "amount": { "type": "integer", "minimum": 50 },
    "currency": { "type": "string", "enum": ["usd", "eur", "gbp", "jpy"] },
    "status": { "type": "string", "enum": ["succeeded", "processing", "requires_action"] },
    "metadata": { "type": "object", "additionalProperties": { "type": "string" } }
  }
}`,
    features: [
      "Idempotency Header Tracking",
      "Dynamic Webhook Serialization",
      "Multi-Currency Schema Inference",
      "Client-Side Secret Masking",
      "Strict Float/Integer Segregation",
      "Zero Packet Dropping Under Load",
    ],
  },
  {
    id: "shopify-storefront",
    name: "Shopify Storefront & Cart",
    series: "COMMERCE ENGINE",
    tagline: "Reverse-engineering complex headless checkout sessions, inventory states, and localized line items.",
    baseUrl: "https://checkout.shopify.com/api/2024-04",
    endpointsCaptured: 48,
    schemaConfidence: 99.4,
    avgLatencyMs: 22,
    status: "analyzed",
    description:
      "Tracks ephemeral cart cookies, GraphQL queries over HTTP POST, and multi-hop checkout redirect chains with unified parent-child transaction IDs.",
    sampleEndpoints: [
      { method: "POST", path: "/api/2024-04/graphql.json", status: 200, latencyMs: 28 },
      { method: "GET", path: "/checkouts/:checkoutToken", status: 200, latencyMs: 19 },
      { method: "PUT", path: "/checkouts/:checkoutToken/shipping", status: 200, latencyMs: 34 },
      { method: "POST", path: "/wallets/apple_pay/verify", status: 200, latencyMs: 21 },
    ],
    schemaSnippet: `{
  "type": "object",
  "required": ["cartId", "lines", "cost", "totalQuantity"],
  "properties": {
    "cartId": { "type": "string", "format": "uuid" },
    "totalQuantity": { "type": "integer" },
    "cost": {
      "type": "object",
      "properties": {
        "subtotalAmount": { "type": "string", "pattern": "^[0-9]+.[0-9]{2}$" },
        "totalTaxAmount": { "type": "string" }
      }
    }
  }
}`,
    features: [
      "GraphQL Operation Extraction",
      "Cart Token Lineage Resolution",
      "Redirect Hop Correlation",
      "Variant ID Contextual Naming",
      "Base64 GZIP Body Decompression",
    ],
  },
  {
    id: "github-v3",
    name: "GitHub Developer API",
    series: "REST V3 PROTOCOL",
    tagline: "Reconstructing repository graphs, branch protections, and commit status events with complete typing.",
    baseUrl: "https://api.github.com",
    endpointsCaptured: 92,
    schemaConfidence: 99.9,
    avgLatencyMs: 14,
    status: "analyzed",
    description:
      "Extracts hypermedia links, rate-limit consumption headers, pagination cursors, and JSON response models into pristine OpenAPI 3.1 definitions.",
    sampleEndpoints: [
      { method: "GET", path: "/repos/:owner/:repo/pulls", status: 200, latencyMs: 15 },
      { method: "POST", path: "/repos/:owner/:repo/issues", status: 201, latencyMs: 22 },
      { method: "GET", path: "/repos/:owner/:repo/commits/:sha", status: 200, latencyMs: 18 },
      { method: "GET", path: "/user/orgs", status: 200, latencyMs: 11 },
    ],
    schemaSnippet: `{
  "type": "object",
  "required": ["id", "node_id", "number", "state", "title"],
  "properties": {
    "id": { "type": "integer" },
    "node_id": { "type": "string" },
    "number": { "type": "integer" },
    "state": { "type": "string", "enum": ["open", "closed", "draft"] },
    "created_at": { "type": "string", "format": "date-time" }
  }
}`,
    features: [
      "Semantic URL Parameter Naming",
      "ISO-8601 Timestamp Validation",
      "Hypermedia Link Graph Mapping",
      "Enum State Synthesis",
      "OAuth Scope Header Auditing",
    ],
  },
];

export interface CoreEngine {
  id: string;
  name: string;
  package: string;
  tagline: string;
  description: string;
  badge: string;
  specs: {
    label: string;
    value: string;
  }[];
  capabilities: string[];
}

export const CORE_ENGINES: CoreEngine[] = [
  {
    id: "capture-worker",
    name: "Headless Network Capture Engine",
    package: "@luxray/capture-worker",
    badge: "CDP INTERCEPTOR",
    tagline: "Low-level Chrome DevTools Protocol interception with zero packet loss.",
    description:
      "Instruments headless Chromium instances via Playwright and native CDP sessions. Captures raw request headers, streams request bodies with 2MB bounds protection, decodes base64 textual payloads, and traces multi-hop redirect chains into immutable CapturedTransaction records.",
    specs: [
      { label: "Capture Latency", value: "<0.8ms" },
      { label: "Ring Buffer Size", value: "2MB max / txn" },
      { label: "Protocol Support", value: "HTTP/1.1, HTTP/2, WS" },
      { label: "Redirect Tracking", value: "Multi-hop Correlated" },
    ],
    capabilities: [
      "Native CDP Network.requestWillBeSent & responseReceived listeners",
      "Bounded memory ring buffer with LRU eviction protection",
      "Asynchronous response body resolution with MIME sniffing",
      "Multi-hop HTTP 301/302/307 redirect parent-child linkage",
    ],
  },
  {
    id: "normalization",
    name: "Deterministic Endpoint Normalizer",
    package: "@luxray/normalization",
    badge: "PATH CLUSTERING",
    tagline: "Classifies dynamic segments and synthesizes canonical REST path templates.",
    description:
      "Transforms noisy, parameterized URL streams into canonical endpoint definitions. Uses multi-strategy classifiers to identify UUIDs, MongoDB ObjectIds, CUIDs, numeric IDs, and hashes, while deriving contextual semantic parameter tokens like :orderId and :productId.",
    specs: [
      { label: "Segment Classifier", value: "UUID, CUID, Hex, Int" },
      { label: "Naming Engine", value: "Contextual Singularized" },
      { label: "Clustering Ratio", value: "98.7% deduplication" },
      { label: "Processing Speed", value: "45,000 req/sec" },
    ],
    capabilities: [
      "Dynamic vs static path segment differentiation",
      "Grammatical singularization of preceding resource tokens",
      "Query parameter schema convergence and optionality detection",
      "Canonical EndpointIdentity hashing for O(1) correlation",
    ],
  },
  {
    id: "schema-inference",
    name: "Progressive Schema Inference Engine",
    package: "@luxray/schema-inference",
    badge: "JSON SCHEMA 2020-12",
    tagline: "Merges hundreds of real observations into converged type definitions.",
    description:
      "Statistically merges observed request and response JSON payloads over time. Automatically determines property presence rates to mark optional fields, detects nullable types, derives closed enum value sets, and identifies RFC 3339 date-time, email, and UUID string formats.",
    specs: [
      { label: "Schema Standard", value: "JSON Schema 2020-12" },
      { label: "Confidence Floor", value: "95% statistical min" },
      { label: "Union Resolution", value: "Discriminator Aware" },
      { label: "Type Formats", value: "date-time, uuid, uri, email" },
    ],
    capabilities: [
      "Progressive multi-observation schema merging without data loss",
      "Nullability and optionality detection based on observation counts",
      "Automated enum extraction for low-cardinality string domains",
      "Recursive nested object and array item schema resolution",
    ],
  },
  {
    id: "openapi-generator",
    name: "Automated OpenAPI 3.1 & SDK Generator",
    package: "@luxray/openapi-generator",
    badge: "SPEC COMPILER",
    tagline: "Export production-ready OpenAPI specifications and typed clients in one click.",
    description:
      "Compiles normalized endpoints, aggregated query parameters, and synthesized schemas into compliant OpenAPI 3.1.0 documents. Generates reusable #/components/schemas definitions, organizes operations by resource tags, and exports ready-to-run Postman collections.",
    specs: [
      { label: "OpenAPI Version", value: "3.1.0 Strict" },
      { label: "Export Formats", value: "YAML, JSON, Postman v2.1" },
      { label: "Schema Componentization", value: "Automatic $ref extraction" },
      { label: "TypeScript SDK", value: "TypeBox / Zod Compatible" },
    ],
    capabilities: [
      "One-click export of production-grade openapi.yaml",
      "Automatic operationId generation and resource grouping",
      "Component schema deduplication with semantic naming",
      "Client SDK generation with full type safety",
    ],
  },
];

export interface UseCase {
  id: string;
  title: string;
  badge: string;
  headline: string;
  description: string;
  icon: BootstrapIconName;
  highlights: string[];
}

export const USE_CASES: UseCase[] = [
  {
    id: "reverse-engineering",
    title: "Reverse-Engineer Undocumented Web APIs",
    badge: "ZERO SPEC NEEDED",
    headline: "Turn browser clicks into structured API specs instantly.",
    description:
      "Launch a headless capture session, interact with any web application or Single Page Application, and let Luxray reconstruct the complete backend API surface with authentic payloads, headers, and error codes.",
    icon: "code-slash",
    highlights: [
      "Eliminates manual network tab copying and cURL reproduction",
      "Uncovers private endpoints, internal microservices, and parameters",
      "Generates mock servers for frontend and integration tests in minutes",
    ],
  },
  {
    id: "living-docs",
    title: "Continuous CI/CD Living Documentation",
    badge: "AUTOMATED CONTRACTS",
    headline: "Keep your API specs 100% in sync with real production traffic.",
    description:
      "Integrate the @luxray/capture-worker into your Playwright or Cypress end-to-end test pipelines. Every test run automatically updates your OpenAPI 3.1 definitions to reflect live implementation changes.",
    icon: "terminal",
    highlights: [
      "Zero drift between code implementation and API documentation",
      "Catches breaking contract changes before they hit production",
      "Auto-generates updated TypeScript SDKs on every merge",
    ],
  },
  {
    id: "shadow-api-security",
    title: "Shadow API & PII Compliance Auditing",
    badge: "SECURITY GOVERNANCE",
    headline: "Detect undocumented endpoints, leaked tokens, and unauthorized data flows.",
    description:
      "Inspect third-party analytics scripts, SDK beacons, and vendor integrations running in your web app. Reveal unencrypted sensitive user attributes, rogue tracking endpoints, and unauthorized exfiltration.",
    icon: "shield-check",
    highlights: [
      "Audits all network domains contacted by client-side scripts",
      "Flags high-entropy tokens and API keys accidentally transmitted in query params",
      "Identifies unencrypted HTTP fallback endpoints and insecure redirects",
    ],
  },
];
