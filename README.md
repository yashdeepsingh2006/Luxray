# Luxray

> Crawls web apps from a local agent and returns OpenAPI 3.1 specs for developers.

| | |
| --- | --- |
| **Role** | Solo — product, architecture, backend, crawler, CLI, dashboard, deployment |
| **Timeline** | Nov 2026 – Dec 2026 |
| **Status** | Live (demo) — dashboard on Vercel, API hosted on Mistral |
| **Links** | [Live](https://getluxray.vercel.app) · [GitHub](https://github.com/yashdeepsingh2006/Luxray) · [Architecture](docs/architecture.md) |
| **Stack** | TypeScript, Node.js, NestJS 11, Next.js 16, React 19, PostgreSQL 16, Playwright, Chrome DevTools Protocol, WebSockets, HTTP event broker (Kafka-style topics and consumer groups), pnpm workspaces, Docker, Koyeb, Vercel |
| **Scale** | Demo deployment with no production traffic yet; 11 workspace projects and ~36.7k lines of source TypeScript |

## What it is

Luxray turns a running web application into an OpenAPI 3.1 document. A CLI agent on your machine crawls the app in an isolated Chromium context, captures the XHR/fetch traffic each page produces, and runs it through endpoint normalization, schema inference, relationship discovery, and OpenAPI generation. The resulting report and JSON/YAML documents are committed to a control plane that schedules agents, enforces leases, and serves the dashboard.

It exists because the browser network tab only shows traffic you remembered to trigger, and cloud crawlers cannot reach localhost, private staging, VPN-only hosts, or apps behind MFA. Luxray runs the browser where the credentials and network access already are.

## What I built

- **Designed a lease-based task control plane** so a browser job has exactly one owner at a time: assignment issues a random lease token and consumes one attempt, every report is fenced against the current lease row, and an expiry sweeper requeues or fails abandoned work. Rejected a Redis/BullMQ queue-as-truth design because the queue would become the only record of a task — here the broker is transport and PostgreSQL is authority.
- **Built a deterministic breadth-first crawler** with URL canonicalization (fragments, default ports, tracking parameters, query order), per-task browser-context isolation, page/depth/time budgets, structural DOM dedupe, content-hash dedupe for JSON pages, and scope enforcement on every discovered link. Chose deterministic BFS over LLM-driven clicking so runs stay reproducible, cheap, and testable.
- **Implemented the intelligence pipeline as four independent packages** — endpoint normalization, schema inference, relationship discovery, and OpenAPI generation — so each stage is testable without a browser, a database, or the network, and the generator's output is byte-stable.
- **Rebuilt authorization after an adversarial audit of my own milestone.** The original guard trusted caller-supplied `x-user-*` headers; probes showed request headers alone could list and revoke another tenant's agents. Deleted the guard and the JSON file store instead of patching them, then added HS256 JWT sessions, scrypt password hashes, per-request PostgreSQL membership resolution, and generation-fenced connection state.
- **Made completion evidence atomic.** The crawl report, the generated specification, and the `COMPLETED` transition commit in one PostgreSQL transaction, so status can never disagree with its evidence. Replays carry document digests; oversized specs are omitted whole rather than truncated.
- **Shipped the product surfaces**: dashboard task views with live polling and spec downloads, agent registration/revocation, platform admin console, and a CLI with form, header, cookie, and saved-session authentication plus redacted local artifacts.

## Architecture / How it works

```text
Dashboard / CLI
      │  POST task (JWT + Idempotency-Key)
      ▼
┌─────────────────────────────────────────────────────────────┐
│ apps/api — NestJS control plane                             │
│ DTO validation → workspace membership → task service        │
│ lease manager · report validation · OpenAPI storage         │
└───────────────┬──────────────────────────┬──────────────────┘
                │                          │
     PostgreSQL │                          │ authenticated WebSocket
      (authority)                          │ (default) or event broker
                │                          ▼
                │              ┌──────────────────────────────┐
                │              │ luxray-agent (user machine)  │
                │              │ Playwright + CDP, BFS crawl  │
                │              │ one BrowserContext per task  │
                │              │                              │
                │              │ captured xhr/fetch →         │
                │              │ normalization → schema       │
                │              │ inference → relationships →  │
                │              │ OpenAPI 3.1 JSON + YAML       │
                │              └──────────────┬───────────────┘
                │                             │ pages stream first,
                │                             │ terminal report + spec last
                ▼                             ▼
   report + OpenAPI JSON/YAML + COMPLETED in one transaction
                │
                ▼
   dashboard reads pages/report, downloads spec bytes unchanged
```

**Data path:**

1. **Create.** The dashboard or CLI posts a start URL and crawl limits. The API validates the DTO, resolves the caller's workspace membership from PostgreSQL, and inserts a `QUEUED` task. An optional `Idempotency-Key` makes retries return the original task instead of duplicating work.
2. **Dispatch.** Assignment issues a lease token with an expiry and consumes one attempt. The offer travels over the authenticated agent WebSocket by default; a broker-backed transport (`--transport kafka`) is opt-in. In the default mode the device needs no broker credentials, only its agent token; the API still uses the broker internally for durability.
3. **Capture.** The agent opens one fresh `BrowserContext` per task, walks the frontier breadth-first over canonicalized in-scope links, and captures requests and responses through the Chrome DevTools Protocol. Page observations stream as they happen; the terminal report comes last.
4. **Persist.** The dispatcher re-validates every frame against the leased row before applying it. Pages are keyed `(task_id, url)` so a redelivery cannot become a second row, and event/checkpoint history gets a monotonic sequence under a row lock rather than relying on timestamps.
5. **Infer.** Before reporting, the agent runs captured `xhr`/`fetch` transactions through normalization, schema inference, relationship discovery, and OpenAPI generation. The generator clock is pinned to the crawl clock, so replaying the same traffic produces identical bytes.
6. **Commit and read.** The API validates the terminal frame and writes the report, JSON/YAML specification, and `COMPLETED` in one transaction. The dashboard reads pages, report metadata, and downloads the exact document bytes the agent produced; the control plane never re-serializes them.

**Why each component exists:**

| Component | Responsibility |
| --- | --- |
| `apps/api` | Auth, workspaces, agent registry, task state machine, leases, report/spec storage |
| `apps/exploration-worker` | Isolated browser execution, BFS frontier, URL policy, page snapshots, artifacts |
| `apps/capture-worker` | Reusable CDP capture engine: request/response correlation, redirects, bounded bodies |
| `packages/agent-cli` | Device identity, socket and broker transports, job execution, site authentication, artifact redaction |
| `packages/normalization` | Turns `/users/123` and `/users/456` into one `/users/:userId` endpoint |
| `packages/schema-inference` | Merges observations into typed request/response schemas with optionality and unions |
| `packages/relationship-discovery` | Classifies resources and infers collection/instance, parent/child, reference, and action links |
| `packages/openapi-generator` | Emits OpenAPI 3.1.0/3.0.3 with component dedupe, links, and deterministic serialization |
| `packages/streaming`, `packages/shared` | Topic contracts, envelopes, and shared domain types |
| `apps/web` | Next.js dashboard: agents, tasks, reports, pages, specs, admin, docs |

## Hardest problems I solved

**Tenant isolation was fiction.**

- **Problem:** every authorization check trusted client-controlled headers. An adversarial audit of my own milestone proved that `Authorization: Bearer literally-anything` could list a victim workspace's agents, and `x-user-role: owner` could revoke them.
- **Approach:** wrote executable probes first to reproduce each finding, then chose deletion over hardening: removed the header guard and the JSON file repository, added JWT sessions, scrypt password storage, and membership resolution from PostgreSQL on every request. Connection state was fenced with generation IDs so a superseded socket cannot resurrect a heartbeat.
- **Outcome:** foreign-workspace, junk-bearer, legacy-header, and role-escalation probes all fail closed. 13 of 16 audit findings were closed; one partial (TLS termination stays a deployment responsibility) and two low-severity items were deliberately deferred rather than hidden.

**Single-writer execution over an at-least-once transport.**

- **Problem:** WebSocket and event-broker delivery are at least once. A reconnect or redelivery could start the same crawl twice, and two agents could both believe they owned the task.
- **Approach:** made the lease row, not the message, the only authority. Lease tokens are random; every mutation must match the token and an unexpired lease. Assignment stores `acknowledged_at` as null so offers replay after reconnect, acknowledged work is never re-offered, duplicate offers for a running lease are ignored, and pages are idempotent by `(taskId, url)`.
- **Outcome:** only one writer can commit a task even if two consumers process the same command. A disconnected agent keeps working only until its lease lapses; the sweeper alone decides whether to requeue or fail.

**Evidence that cannot disagree with status.**

- **Problem:** a task could be marked complete while its report or specification failed to write, and a truncated spec would claim to describe an API it did not.
- **Approach:** commit report, specification, and the `COMPLETED` transition in a single transaction. Serialize deterministically by pinning `x-luxray-generated-at` to the crawl clock and sorting paths, parameters, and schema keys. Include document digests in replay identity. Cap the document pair at 768 KiB and omit both whole if they exceed it.
- **Outcome:** identical traffic yields byte-identical specs; a contradictory replay gets `409`; an oversized pair is recorded as an explicit omission with reason and byte count, never served partially.

**API-first hosts have no links to crawl.**

- **Problem:** a JSON endpoint returns no anchors. Chromium renders every JSON payload with the same viewer DOM, so structural dedupe classified every JSON page as a duplicate and a JSON-only site looked like a single page.
- **Approach:** for JSON document navigations, mine absolute and root-relative URLs from the payload while rejecting URI templates and prose. Fingerprint JSON pages by content hash instead of DOM structure.
- **Outcome:** `explore https://api.github.com/` traverses a real API surface; different payloads count as different pages, identical payloads dedupe.

## Measurable results

| Metric | Value |
| --- | --- |
| Codebase | 36,708 lines of source TypeScript across 203 files in 11 workspace projects |
| Test suite | 657 package tests pass without a database (Dec 2026); 42 PostgreSQL integration tests are gated behind `TEST_DATABASE_URL` |
| Relationship-discovery throughput | 10,000 synthetic endpoints → 16,512 relationships in 697 ms median; 99.9% of candidate endpoint pairs pruned |
| Memory | 42.8 MB median heap growth at 10k endpoints; 445 MB peak RSS |
| Discovery accuracy | 10/10 expected relationships, 0 false positives, 0 false negatives on a 15-endpoint ground-truth fixture |
| Specification size | 664 KiB JSON + 531 KiB YAML (1.17 MiB pair) for a 25-page `api.github.com` crawl, above the 768 KiB transport budget |

No production traffic, latency percentiles, uptime, or cost figures exist yet — the deployment is a demo, and those numbers are not instrumented. Benchmark environment: Node 24.19.0 on a Ryzen 7 7435HS, synthetic dataset, median of 3 runs. The precision/recall fixture is evidence about that fixture, not a general claim.

## Non-obvious details

- **Two independent state machines.** Exploration moves `QUEUED → INITIALIZING → RUNNING → COMPLETED | FAILED | CANCELLED` (plus `PAUSED` and `WAITING_FOR_AUTHENTICATION`); processing moves `NOT_STARTED → QUEUED → PROCESSING → COMPLETED | FAILED`. Re-running schema generation after a failure never re-crawls the site.
- **History is ordered by sequence, not time.** Events and checkpoints receive a monotonic integer under a row lock, unique per task, so two events in the same millisecond still have a stable order.
- **Pages and reports share one ordered channel.** Both are keyed by task, so every page is stored before the completion that closes the attempt. The completion carries `pageCount` plus `pageDigest` (`sha256` over `sequence:url` lines) instead of the page array, keeping the frame well under the broker's message limit.
- **The report crosses a trust boundary and is rebuilt field by field.** Unknown keys are rejected, the attempt must be current, `taskId` and `startUrl` must match, credential-bearing auth URLs are refused, and the serialized form is capped at 64 KB.
- **Secrets stay off the control plane.** Site passwords, cookies, and auth headers are never sent to the API or written to PostgreSQL; artifacts redact credential-bearing headers unless `--include-secrets` is passed, and a typed password is scrubbed even then. The task summary records only the strategy and counts.
- **The admin surface is undiscoverable.** Non-admins receive `404`, not `403`, on every `/v1/admin` route. Administrator identity comes from the `ADMIN_EMAILS` deployment variable, not a database column, so revocation is a config change rather than a migration.
- **The CORS allow-list constrains the API shape.** Only `GET`, `POST`, `DELETE`, and `OPTIONS` are allowed, so admin updates are `POST` rather than `PATCH`.
- **SSRF guardrails run before the browser starts.** Scope is enforced on every discovered link, and cloud metadata hosts (`169.254.169.254`, `metadata.google.internal`, link-local ranges) are refused outright.

## Keywords

TypeScript, Node.js, NestJS, Next.js, React, PostgreSQL, SQL, Playwright, Chrome DevTools Protocol, web crawling, breadth-first search, URL canonicalization, API discovery, OpenAPI 3.1, JSON Schema, schema inference, relationship discovery, distributed systems, leases, idempotency, single-writer semantics, event-driven architecture, event broker, Kafka-style topics and consumer groups, WebSockets, multi-tenancy, RBAC, JWT, scrypt, SSRF guardrails, Docker, pnpm, monorepo, Vercel, Koyeb

## Draft resume bullets

- Built Luxray, a local-agent crawler that turns a running web app into OpenAPI 3.1 JSON/YAML; designed the lease-fenced PostgreSQL control plane that prevents duplicate task writes over an at-least-once transport.
- Replaced a client-header authorization stub with JWT sessions and per-request PostgreSQL membership after an adversarial audit demonstrated cross-tenant agent takeover; deleted the file-backed store instead of hardening it.
- Wrote a four-stage deterministic pipeline (normalization → schema inference → relationship discovery → OpenAPI generation) that resolves 10,000 synthetic endpoints into 16,512 relationships in 697 ms while pruning 99.9% of candidate pairs.
- Made completion evidence atomic — report, specification, and `COMPLETED` commit in one transaction — with digest-based replay identity and whole-document omission instead of truncation.

## Run it locally

Prerequisites: Node.js 22+, pnpm 10.15.1, PostgreSQL (or Docker), and a reachable event broker for the API — the API refuses to start without one. Ask the operator for a client URL and key, or self-host the broker described in [docs/kafka](docs/kafka/quickstart.md).

```bash
pnpm install
docker compose up -d postgres
cp apps/api/.env.example apps/api/.env              # set JWT_SECRET and EVENT_BROKER_* — the API refuses to start without a broker
cp apps/web/.env.example apps/web/.env.local        # dashboard API origin (defaults to http://localhost:4000)

pnpm --filter @luxray/capture-worker run install:browsers
pnpm --filter @luxray/api db:migrate
pnpm --filter @luxray/api start:dev   # HTTP :4000, agent WebSocket :4001
pnpm --filter @luxray/web dev         # dashboard :3000
```

The dashboard reads `NEXT_PUBLIC_API_URL` from `apps/web/.env.local`. Create an account through signup or `SEED_EMAIL=... SEED_PASSWORD=... pnpm --filter @luxray/api db:seed`.

Register an agent and run a crawl:

```bash
npx luxray-agent register --url http://localhost:4000 --ws ws://127.0.0.1:4001/v1/agent/socket
npx luxray-agent explore https://example.com --max-pages 25
```

Further reading: [architecture](docs/architecture.md) · [schema inference](docs/schema-inference.md) · [relationship discovery](docs/api-relationship-discovery.md) · [OpenAPI generation](docs/openapi-generator.md) · [Koyeb deployment](docs/deployment-koyeb.md) · [Vercel deployment](docs/deployment-vercel.md) · [security audit](docs/milestone-1-audit.md) · [contributing](CONTRIBUTING.md) · [MIT license](LICENSE.md).
