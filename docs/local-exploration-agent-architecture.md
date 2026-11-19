# Luxray — Autonomous Local Exploration Agent Architecture

## 1. Executive Summary & Vision

Luxray is evolving from a passive API traffic inspection tool into an autonomous website exploration and API reverse-engineering platform.

**Core Thesis**: *Luxray Cloud orchestrates. The user's local agent executes.*

By delegating the browser execution plane to a lightweight, user-owned local agent communicating via outbound WebSockets, Luxray achieves:
1. **Target Access**: Direct access to `localhost`, local dev servers (`127.0.0.1:3000`), private VPC staging environments, and VPN-protected microservices without firewall ingress configuration or cloud tunnels.
2. **Interactive Authentication**: Seamless human-in-the-loop MFA/login completion inside the user's isolated local Playwright instance.
3. **Zero Cloud Browser Compute Costs**: Offloads high-memory Chromium processes onto user hardware.
4. **Data Sovereignty & User Control**: Users retain control over the execution environment, with local security safeguards preventing unauthorized lateral network traversal.

---

## 2. High-Level System Architecture

```
┌──────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                           LUXRAY CLOUD                                           │
│                                                                                                  │
│  ┌─────────────────────────┐          ┌───────────────────────────────────────────────────────┐  │
│  │   apps/web (Next.js 15) │          │               apps/api (NestJS Control Plane)         │  │
│  │  - Dashboard UI         │          │  - User Auth, Projects, Workspaces & Scopes           │  │
│  │  - Device Pairing Flow  │◄────────►│  - Device Registry (RFC 8628 Token Exchange)          │  │
│  │  - Task Launcher        │   HTTP   │  - Task Scheduler & Lease Manager (Postgres + BullMQ) │  │
│  │  - Live Telemetry View  │   SSE    │  - WebSocket Gateway (Outbound agent signaling)       │  │
│  │  - OpenAPI & Schema Hub │          │  - HTTP Observation Ingestion Endpoint                │  │
│  └─────────────────────────┘          └───────────┬──────────────────────────────┬────────────┘  │
│                                                   │                              │               │
│                                                   ▼                              ▼               │
│                                     ┌───────────────────────────┐  ┌──────────────────────────┐  │
│                                     │        PostgreSQL         │  │    S3-Compatible Storage │  │
│                                     │  - Tasks, Checkpoints     │  │  - Raw payloads (> 64KB) │  │
│                                     │  - Inferred Schemas/Specs │  │  - HAR / Trace artifacts │  │
│                                     │  - Agent Devices & Leases │  │  - Screenshots           │  │
│                                     └─────────────▲─────────────┘  └─────────────▲────────────┘  │
│                                                   │                              │               │
│                                     ┌─────────────┴──────────────────────────────┴────────────┐  │
│                                     │              Background Intelligence Pipeline           │  │
│                                     │   @luxray/normalization ──► @luxray/schema-inference    │  │
│                                     │            └──► @luxray/relationship-discovery         │  │
│                                     │                      └──► @luxray/openapi-generator     │  │
│                                     └─────────────────────────────────────────────────────────┘  │
└───────────────────────────────────────────────────▲──────────────────────────────────────────────┘
                                                    │
                      Outbound TLS Only (Zero open inbound ports / zero NAT forwarding)
                      ├── Tier 1 Control: WebSocket (`wss://api.luxray.dev/v1/agent/socket`)
                      └── Tier 2 Ingest:  HTTP/2 POST (`https://api.luxray.dev/v1/ingest/observations`)
                                                    │
┌───────────────────────────────────────────────────▼──────────────────────────────────────────────┐
│                                 LOCAL AGENT (User Machine / CLI)                                 │
│                                                                                                  │
│  ┌────────────────────────────────────────────────────────────────────────────────────────────┐  │
│  │ packages/agent-cli (or apps/agent)                                                         │  │
│  │  - Local Credential Vault (`~/.luxray/credentials.json`, OS Keychain protected)           │  │
│  │  - WebSocket Connection Supervisor (Heartbeat 10s, auto-reconnect, exponential backoff)    │  │
│  │  - Job Envelope Verifier (Signed JWT payload validation, origin verification)             │  │
│  │  - Local Security Shield (SSRF guard, Private network whitelist, Destructive action block)│  │
│  │                                                                                            │  │
│  │  ┌────────────────────────────────┐              ┌──────────────────────────────────────┐  │  │
│  │  │ Autonomous Exploration Engine  │              │ Reused Capture Engine (@luxray/core) │  │  │
│  │  │  - Observe (DOM, Accessibility)│              │  - Headless Chromium (Playwright)    │  │  │
│  │  │  - Plan (Priority frontier)    │─────────────►│  - Isolated BrowserContext per Task  │  │  │
│  │  │  - Act (Safe actions, inputs)  │              │  - CDP NetworkInterceptor            │  │  │
│  │  │  - Verify (Mutations, routes)  │              │  - ResponseBodyResolver (Base64/UTF8)│  │  │
│  │  └───────────────┬────────────────┘              └──────────────────┬───────────────────┘  │  │
│  │                  │                                                  │                      │  │
│  │                  ▼                                                  ▼                      │  │
│  │  ┌──────────────────────────────────────────────────────────────────────────────────────┐  │  │
│  │  │ Local Observation Buffer (SQLite WAL on local disk)                                  │  │  │
│  │  │  - Batched uploader to Cloud Ingestion Endpoint (Gzip compressed JSON)               │  │  │
│  │  │  - Local Checkpoint Storage (Frontier queue, visited template hashes, depth)         │  │  │
│  │  └──────────────────────────────────────────────────────────────────────────────────────┘  │  │
│  └────────────────────────────────────────────────────────────────────────────────────────────┘  │
│                                                                                                  │
│  Authorized Target Scope:                                                                        │
│  ├── Localhost Services (`http://localhost:3000`, `http://127.0.0.1:8080`)                      │
│  ├── Private Corporate Staging / VPN (`https://staging.internal.corp`)                           │
│  └── Authenticated Web Apps (User completes MFA locally inside isolated Playwright window)       │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Component & Responsibility Boundaries

1. **Luxray Cloud (Control Plane)**:
   - User identity, workspaces, and project boundaries.
   - Device pairing and token management (RFC 8628).
   - Task creation, scheduling, and lease management (PostgreSQL + BullMQ).
   - Durable checkpointing and progress tracking.
   - Observation ingestion, deduplication, and S3 body storage.
   - Asynchronous pipeline execution (`normalization` -> `schema-inference` -> `relationship-discovery` -> `openapi-generator`).
   - Web dashboard and OpenAPI export portal.

2. **Local Luxray Agent (Execution Plane)**:
   - CLI runner (`npx @luxray/agent login`, `npx @luxray/agent start`).
   - Outbound TLS WebSocket connection to cloud.
   - Local credential storage (OS Keychain via `keytar` / DPAPI with encrypted fallback).
   - Browser context lifecycle management via Playwright.
   - CDP network event interception and payload decoding.
   - Observe-Plan-Act-Verify autonomous exploration loop.
   - Local safety shield (SSRF mitigation, domain whitelisting, destructive action filtering).
   - Local Write-Ahead Log (SQLite) for network drop resilience.

---

## 4. Communication Protocol: Two-Tier Architecture

> **Implementation note (current code).** The proposal below was revised while
> building the agent. Task dispatch, reports, page results and lifecycle events
> travel over Kafka (`luxray.agent.commands`, `luxray.agent.reports`,
> `luxray.crawl.results`, `luxray.tasks.events`), and the outbound WebSocket at
> `/v1/agent/socket` now carries only the hello handshake, heartbeats and
> revocation notices. The API and the agent fail fast when no broker is
> reachable (`StreamUnavailableError`) rather than falling back to the socket.
> Postgres remains the authority: every report is re-validated against the leased
> task row. Batched observation ingestion over HTTP/2 is still not implemented;
> run artifacts stay on the machine that crawled.
>
> Page observations and agent reports share `luxray.agent.reports`. Both are
> keyed by `taskId`, so one task's pages and the completion that closes the same
> attempt stay in a single partition order, and the control plane applies every
> page before the report. `luxray.crawl.results` is now a server-side mirror,
> published only after PostgreSQL accepted the page, so downstream consumers
> never see an observation the control plane failed to store.
>
> An exploration completion carries a structured `report` (attempt, timings,
> limits, totals, authentication summary, `pageCount`, `pageDigest`, artifact
> directory). It is written in the same transaction as the `COMPLETED`
> transition, so the two cannot disagree. `pageDigest` identifies the streamed,
> deduplicated page set without shipping it inside the completion frame, which
> keeps the record well under Kafka's 1 MB limit. See
> `GET /v1/workspaces/:ws/tasks/:id/report`.
>
> The same completion can carry the OpenAPI 3.1.0 documents generated from the
> captured API transactions, serialized as both JSON and YAML and stored in the
> same transaction under `exploration_task_openapi_specs`. Generation is
> deterministic (the generator timestamp is pinned to the crawl clock), and
> document digests take part in replay identity. The documents travel under a
> separate 768 KiB budget; when they exceed it they are omitted whole and the
> summary records why, rather than shipping a truncated spec. Metadata is read
> from `GET /v1/workspaces/:ws/tasks/:id/openapi`; bytes from
> `GET .../openapi/json` and `GET .../openapi/yaml`.

To eliminate Head-of-Line (HoL) blocking on large response bodies and ensure reliable heartbeats:
- **Tier 1 (Signaling & Control)**: Low-latency JSON over persistent outbound WebSocket (`wss://api.luxray.dev/v1/agent/socket`).
  - Messages: Handshake, heartbeats (10s), task dispatch, pause/resume/cancel, checkpoints.
- **Tier 2 (Telemetry & Observation Ingestion)**: Batched, gzipped multipart POST over HTTP/2 (`https://api.luxray.dev/v1/ingest/observations`).
  - Payloads > 64KB offloaded directly to Cloud S3 via pre-signed upload URLs.

---

## 5. Security & Safe Interaction Model

1. **Target Authorization**: Every job assignment is cryptographically signed. The agent verifies the target origin against project scope and prompts the user before scanning new localhost ports or private subnets.
2. **SSRF & DNS Rebinding Shield**: Hardcoded blocking of cloud metadata endpoints (`169.254.169.254`). Pinned DNS resolution prevents public-to-private rebinding attacks.
3. **Safe Interaction Policy**: Deterministic keyword and semantic role filtering strictly prevents clicking or submitting destructive mutations (`delete`, `remove`, `pay`, `checkout`, `transfer`, `logout`, `password reset`).
4. **Credential Isolation**: Exploration runs in fresh, ephemeral Playwright contexts. Everyday browser cookies and profiles are never touched or extracted.
5. **In-Agent Redaction**: Sensitive headers (`Authorization`, `Cookie`, `X-Api-Key`) and high-entropy secret patterns are redacted before uploading observations to cloud storage.

---

## 6. Phased Implementation Strategy

- **Milestone 1**: Agent Identity & Registration (Device registration, credentials, persistent WebSocket, heartbeats, dashboard status, revocation).
- **Milestone 2**: Persistent Task Lifecycle & Control Plane (Task dispatching, atomic leases, durable PostgreSQL state).
- **Milestone 3**: Core Capture Engine Extraction & Browser Context Isolation.
- **Milestone 4**: Deterministic Crawl Engine (Frontier queue, URL canonicalization, DOM template hashing).
- **Milestone 5**: Safe Form & Interaction Planner.
- **Milestone 6**: Ingestion & Cloud Intelligence Pipeline Integration.
- **Milestone 7**: Dashboard Task Explorer & OpenAPI Spec Hub.
