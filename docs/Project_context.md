# LUXRAY — Complete Project Context & Technical Roadmap

**Project:** Luxray  
**Category:** API Intelligence Platform  
**Tagline:** Uncover what powers the web.

**Core product promise:**

> Give Luxray a website. Let it explore. Come back to a discovered API.

**Repository:** `D:\programming\NEXT\Luxray`

**Current direction:** Autonomous website exploration using a locally installed execution agent, orchestrated by Luxray Cloud.

---

# 1. What is Luxray?

Luxray is a developer-focused API intelligence and reverse-engineering platform.

The goal is to give developers an application URL and let Luxray independently explore that application, discover its underlying APIs, understand request and response structures, identify relationships between endpoints, and generate structured OpenAPI documentation.

Luxray is not intended to be just:

- A browser network inspector.
- A Chrome DevTools replacement.
- A passive HTTP traffic logger.
- An OpenAPI documentation editor.
- An LLM wrapper that generates API documentation from URLs.

The actual goal is autonomous API discovery.

A user should not have to manually visit every page, click every button, or inspect network requests.

Luxray should perform exploration independently.

## Core capabilities

1. Autonomous website exploration.
2. Browser network traffic capture.
3. API endpoint discovery and normalization.
4. Request and response schema inference.
5. API relationship discovery.
6. OpenAPI 3.1 generation.
7. API visualization and documentation.
8. Eventually, authenticated and private application exploration.

---

# 2. Original product journey

The intended user experience:

1. User signs up.
2. Creates a workspace and project.
3. Provides a target URL.
4. Configures exploration scope.
5. Starts exploration.
6. Luxray independently navigates the application.
7. Network traffic is captured.
8. Captured data passes through the intelligence pipeline.
9. Luxray produces discovered endpoints, schemas and relationships.
10. User returns to the dashboard and inspects the results.

The user explicitly chose autonomous navigation over passive browser capture.

The exploration task should continue even if the user closes the Luxray dashboard.

This is an important product requirement.

---

# 3. Technology stack and repository structure

The project uses a pnpm monorepo.

Current known structure:

```text
luxray/
├── .agents/
│   └── skills/
│
├── apps/
│   ├── api/
│   │   └── NestJS 11
│   │
│   ├── web/
│   │   └── Next.js 16 / React 19
│   │
│   └── capture-worker/
│       └── Playwright + CDP
│
├── packages/
│   ├── shared/
│   ├── normalization/
│   ├── schema-inference/
│   ├── relationship-discovery/
│   └── openapi-generator/
│
├── docs/
│
├── pnpm-workspace.yaml
├── tsconfig.base.json
└── package.json
```

The repository also contains existing agent skills and project configuration that must be preserved.

Important: The architecture inspection happened before the latest Agent Identity implementation. At that earlier point, the API was mostly an empty NestJS scaffold and the web application was primarily a landing page. The newer agent implementation has added functionality since then.

Always inspect the actual current repository before making architectural assumptions.

---

# 4. Completed engineering work

Luxray already has several substantial algorithmic components.

These are valuable existing assets. Do not rewrite them unnecessarily.

## 4.1 Browser Traffic Capture Engine

Location:

`apps/capture-worker`

Technology:

- Node.js
- TypeScript
- Playwright
- Chrome DevTools Protocol (CDP)

Implemented components:

### BrowserManager

Manages browser lifecycle and browser sessions.

### NetworkInterceptor

Uses CDP events:

- `Network.requestWillBeSent`
- `Network.responseReceived`
- `Network.loadingFinished`
- `Network.loadingFailed`
- `Network.requestWillBeSentExtraInfo`
- `Network.responseReceivedExtraInfo`

### ResponseBodyResolver

Responsible for resolving response bodies after requests complete.

Features include:

- Base64 decoding.
- Textual MIME handling.
- Empty and unavailable response handling.
- Cancellation handling.
- Body-size limits.
- Truncation handling.

Default response-body limit: 2 MB.

### TransactionCorrelator

Correlates request and response events.

Supports:

- Request IDs.
- Redirect relationships.
- Parent transaction IDs.
- Timing information.
- Failed requests.

### InMemoryTransactionStorage

Bounded in-memory transaction storage.

Default capacity: 1,000 transactions.

Supports lookup, filtering and subscriptions.

Important: This is not durable persistence.

### ProcessLifecycle

Handles graceful process shutdown.

### Tests

Previously reported:

- 19 tests passing.
- 10 network scenarios.

Scenarios include:

- JSON.
- HTML.
- POST.
- 404.
- Delayed requests.
- Redirects.
- Aborted requests.
- Concurrent requests.
- 204 responses.
- Large response bodies.

### Important future changes

The capture engine must eventually support the local exploration agent.

Captured transactions need durable synchronization with Luxray Cloud.

Do not keep all captured traffic exclusively in memory.

Also investigate browser-context isolation carefully. Every exploration task must have its own isolated browser context. Authentication cookies and local storage must never leak between tasks or tenants.

---

## 4.2 Endpoint Normalization

Location:

`packages/normalization`

Package:

`@luxray/normalization`

Purpose:

Convert raw captured URLs into stable endpoint identities.

Examples:

```text
/api/users/123
/api/users/456
```

Become:

```text
/api/users/:id
```

Implemented capabilities:

- Absolute and relative URL parsing.
- HTTP and HTTPS.
- Localhost and loopback.
- Hostname normalization.
- Default port normalization.
- Trailing and repeated slash handling.
- URL decoding.
- Query parameter extraction.
- Repeated query parameters.
- UUID detection.
- ULID detection.
- MongoDB ObjectId detection.
- Numeric identifier detection.
- Hash detection.
- Prefixed business identifier detection.
- Slug classification.
- Contextual parameter naming.
- Endpoint aggregation.

Tests previously reported: 72 passing.

Known limitation:

A one-word slug such as `/users/johndoe` may be classified as a static path segment from a single observation. Multi-observation clustering is intended to improve this.

---

## 4.3 Schema Inference

Location:

`packages/schema-inference`

Package:

`@luxray/schema-inference`

Purpose:

Infer structured request and response schemas from captured API observations.

Implemented capabilities:

- JSON payload parsing.
- MIME and payload validation.
- Recursive schema inference.
- Type detection.
- Optional properties.
- Nullability.
- Integer-to-number merging.
- Union types.
- Progressive schema merging.
- Empty-array refinement.
- Request and response schema inference.
- Status-code partitioning.
- Media-type partitioning.
- Confidence heuristics.
- Redaction heuristics.
- Provenance transaction IDs.

Supported internal schema types include:

- String.
- Integer.
- Number.
- Boolean.
- Null.
- Object.
- Array.
- Union.
- Any.

Limits:

- Default inference payload limit: 5 MB.
- Maximum recursive depth: 20.
- Maximum array sample size: 50.
- Provenance ring buffer: 100 transaction IDs.

Known limitations:

- Redaction is heuristic, not guaranteed.
- Unknown content types can be conflated with binary content.
- SSE and WebSocket schemas are not implemented.
- Sampling may miss late-occurring schema variations.
- Sample URLs need careful sanitization to prevent credentials appearing in output.
- Truncated bodies must never be treated as complete schemas.

---

## 4.4 API Relationship Discovery

Location:

`packages/relationship-discovery`

Package:

`@luxray/relationship-discovery`

Purpose:

Discover relationships between API endpoints and resources.

Implemented concepts:

- Resource identification.
- Endpoint classification.
- Identifier extraction.
- Identifier matching.
- Relationship scoring.
- Evidence collection.
- Stable relationship IDs.
- Relationship decisions.
- In-memory decision lifecycle.

Relationship types:

- COLLECTION_INSTANCE.
- PARENT_CHILD.
- REFERENCES.
- ACTION.
- UNKNOWN.

Topology and cardinality are treated separately.

Relationship statuses:

- INFERRED.
- CONFIRMED.
- REJECTED.

Important design decision:

Luxray must not automatically treat every inferred relationship as confirmed.

Previous reported testing:

- 57 tests.
- A narrow fixture reported 100% precision and recall.
- Dense and sparse benchmarks were performed.

These numbers must not be generalized to arbitrary applications.

Known limitations:

- Relationship decisions are not durably persisted.
- HMAC fingerprinting depends on a configured secret.
- Missing fingerprint secrets disable sample-overlap signals.
- Description-based scoring may be sensitive to inconsistent descriptions.

---

## 4.5 OpenAPI Generator

Location:

`packages/openapi-generator`

Package:

`@luxray/openapi-generator`

Purpose:

Generate OpenAPI documentation from Luxray's discovered API intelligence.

Implemented:

- OpenAPI 3.1.0.
- OpenAPI 3.0.3.
- Operation IDs.
- Paths and parameters.
- Request bodies.
- Response bodies.
- Component schemas.
- Recursive schemas.
- Relationship-derived links.
- Redacted examples.
- Deterministic serialization.
- YAML generation.
- JSON generation.
- Component deduplication.
- Conservative requiredness inference.

Relationship links are emitted only when the target operation, required parameters and source response properties are valid.

Unrepresentable relationships can be preserved through:

`x-luxray-relationships`

Validation was reportedly performed using an independent OpenAPI parser.

Previously reported:

- 64 tests passing.
- OpenAPI 3.1 validation successful.
- OpenAPI 3.0 validation successful.
- YAML parser validation successful.

This is a major completed part of Luxray.

---

# 5. Major architectural pivot: Local Exploration Agent

Originally, the architecture considered cloud-hosted Playwright workers.

Then we discussed a different approach:

**Let users install a Luxray agent on their own machines, and let Luxray Cloud use those devices for exploration.**

This became the preferred initial execution model.

## Why?

Local execution provides access to:

- Localhost applications.
- Private staging environments.
- Internal applications.
- Authenticated applications.
- User-completed MFA flows.
- Environments that cannot be reached from Luxray Cloud.

It also shifts browser execution costs away from Luxray infrastructure.

A browser extension alone is not enough for this architecture.

The preferred initial installation model is a CLI agent.

Example:

```bash
npx luxray-agent login
npx luxray-agent start
```

---

# 6. New architecture: Cloud Control Plane + Local Execution Plane

The fundamental principle:

**Luxray Cloud orchestrates. The user's local agent executes.**

## Luxray Cloud

Responsibilities:

- User authentication.
- Workspaces and projects.
- Agent registration.
- Device management.
- Exploration task creation.
- Task scheduling.
- Task ownership.
- Persistent task state.
- Checkpoint management.
- Exploration policies.
- Captured observation storage.
- Intelligence pipeline execution.
- OpenAPI generation.
- Dashboard.

## Local Agent

Responsibilities:

- Device registration and identity.
- Secure credential storage.
- Outbound connection to Luxray Cloud.
- Receiving assigned jobs.
- Browser lifecycle.
- Isolated Playwright contexts.
- Autonomous website navigation.
- UI interaction.
- CDP traffic capture.
- Local resource management.
- Heartbeats.
- Progress reporting.
- Observation uploads.
- Checkpoint synchronization.

## Communication

The initial proposal uses outbound WebSocket connections.

The agent initiates the connection.

Users should not need to expose inbound ports or configure router port forwarding.

Large captured payloads should probably be uploaded through authenticated HTTP endpoints or object storage rather than sent entirely through WebSockets.

---

# 7. Autonomous exploration engine

Luxray must not merely open a website and record traffic.

It must explore the application.

The conceptual loop:

**Observe → Plan → Act → Verify**

Potential responsibilities:

- Discover links.
- Identify routes.
- Find buttons and forms.
- Identify navigation menus.
- Discover interactive controls.
- Navigate routes.
- Detect repeated pages.
- Avoid exploration loops.
- Identify parameterized routes.
- Capture traffic caused by interactions.
- Maintain an exploration frontier.
- Respect page, depth and time limits.

## Exploration strategy

Preferred direction:

Deterministic BFS and heuristics first.

LLM assistance only when genuinely necessary.

Do not create a system that calls an LLM for every button or every page.

Deterministic behavior should be the baseline because it is:

- More predictable.
- Cheaper.
- Easier to test.
- Easier to debug.

## Safety policy

The agent must not blindly click everything.

Potentially destructive actions include:

- Purchases.
- Payments.
- Account deletion.
- Password changes.
- Sending messages.
- Public submissions.
- Irreversible account changes.

HTTP methods and keyword filters are not sufficient security boundaries.

Unknown or risky actions need an explicit policy, with human approval where appropriate.

---

# 8. Architecture assessment and candidate technologies

A coding agent previously performed an architecture-only assessment.

Its proposed stack included:

| Concern | Proposed technology |
|---|---|
| Application API | NestJS |
| Browser execution | Playwright |
| Task dispatch | BullMQ |
| Queue broker | Redis 7 |
| Durable state | PostgreSQL |
| ORM | Prisma |
| Large artifacts | S3-compatible storage |
| Dashboard progress | SSE |
| Exploration | Deterministic BFS + heuristics |
| Intelligent fallback | LLM only when necessary |

These were recommendations, not all approved implementation decisions.

Important distinction:

PostgreSQL should be the source of truth for tasks and checkpoints.

Redis/BullMQ should be used for dispatch and scheduling, not as the only source of task state.

S3-compatible storage should hold large artifacts and payloads.

Kafka was originally ruled out. That decision was revised: Kafka now carries
agent commands, reports, page results and lifecycle events, while PostgreSQL
remains the source of truth for task state and leases. The transport is never the
authority, so the queue is still not the only record of a task. Page observations
share the report topic with acks/completions and are keyed by task, so a task's
pages always precede the report that closes the same attempt. The structured
exploration report (totals, limits, authentication summary, page count and
digest) is written in the same transaction as the `COMPLETED` transition, so the
status and its evidence cannot disagree.

Prisma was proposed, but must be evaluated against the actual existing repository and persistence decisions.

Do not introduce Prisma or Redis merely because an architecture report recommended them.

---

# 9. Security requirements

This is a critical architectural area.

Local agents can access networks that cloud workers cannot.

That is useful, but dangerous.

Potential risks:

- SSRF.
- Access to private IP ranges.
- Localhost access.
- DNS rebinding.
- Redirect-based access to internal services.
- Cloud metadata access.
- Credential leakage.
- Cookie leakage.
- Cross-tenant access.
- Malicious job execution.

Requirements:

1. Explicit target authorization.
2. Strict target scope enforcement.
3. URL and IP validation.
4. DNS rebinding protection.
5. Redirect validation.
6. Subresource destination checks.
7. Egress restrictions.
8. Isolated browser contexts.
9. Secure agent credentials.
10. Signed and scoped job assignments.
11. Tenant isolation.
12. Sensitive header and payload redaction.

Do not automatically extract the user's normal browser profile or cookies.

Start with an isolated Playwright profile. Users can authenticate within that environment.

---

# 10. Milestone 1 — Agent Identity & Registration

This was the first implementation milestone after deciding on local-agent execution.

## Objective

Allow users to register local Luxray agents and establish authenticated outbound connections to Luxray Cloud.

Expected lifecycle:

- REGISTERED.
- CONNECTED.
- DISCONNECTED.
- REVOKED.

Important:

Agent registration and connection state are different things.

A device remains registered even when it is offline.

Revocation should prevent further authentication and terminate active connections.

## Expected functionality

- Agent registration.
- Device identity.
- Secure credentials.
- Credential verification.
- Credential revocation.
- Outbound WebSocket connection.
- Heartbeats.
- Connection lifecycle.
- Reconnection.
- Dashboard agent list.
- Agent revocation UI.
- Tenant isolation.

## Reported implementation

The coding agent reported implementing:

- Shared agent contracts and protocol.
- Backend agent registration.
- Agent lifecycle services.
- REST APIs.
- WebSocket server.
- Heartbeat mechanism.
- CLI login and connection.
- Credential vault.
- Dashboard agent management.

Reported implementation details:

- JSON WAL repository.
- SHA-256 credential hashing.
- Separate WebSocket server on port 3001.
- CLI credential file at `~/.luxray/credentials.json`.
- File permissions set to `0600`.
- Agent list and connection status UI.

Reported test/build results:

| Area | Reported result |
|---|---:|
| API tests | 16 passing |
| CLI tests | 6 passing |
| Build targets | 4 successful |
| Main implementation areas | API, CLI, web |

These are coding-agent claims, not independent verification.

---

# 11. Current blockers: Milestone 1 is not yet approved

A source-level adversarial audit was requested.

The audit must be completed before moving to the next milestone.

## P0 — JSON WAL persistence

The current implementation reportedly uses a JSON file-backed write-ahead log.

Questions:

- Are writes atomic?
- Can concurrent operations corrupt data?
- Is recovery reliable after process crashes?
- Is there compaction?
- Can multiple API instances safely share the file?
- Is deployment storage persistent?
- Can revocation and registration be guaranteed durable?

A JSON WAL may be acceptable for a local prototype, but it is not automatically a suitable production persistence layer.

The agent must compare it with actual Luxray persistence infrastructure and recommend a concrete path.

## P0 — Credential security

The CLI reportedly stores credentials in:

`~/.luxray/credentials.json`

with `0600` permissions.

That is not equivalent to encrypted OS-native credential storage.

The reported command also exposes a potentially unsafe interface:

```bash
npx luxray-agent login --agent-id <id> --token <token> --workspace <wsId>
```

Secrets should not be passed as command-line arguments.

Potential exposure includes:

- Shell history.
- Process inspection.
- Terminal logs.
- Debugging output.

Required audit:

- Token entropy.
- Token length validation.
- Secure hashing.
- Constant-time comparison.
- Credential rotation.
- Revocation.
- OS-native secure storage.
- Safe interactive authentication.

SHA-256 can be suitable for uniformly random high-entropy credentials, provided verification is implemented correctly.

## P0 — WebSocket deployment

The WebSocket server reportedly runs separately on port 3001.

Questions:

- Does it share the API authorization system?
- Is it behind a WSS reverse proxy?
- How is it deployed?
- What happens after an API restart?
- How is revocation propagated across instances?
- Can multiple server instances manage connections safely?

A separate port is not inherently wrong, but it introduces deployment complexity.

## P1 — Lifecycle consistency

Persistent registration state must not be confused with transient connection state.

A server restart must not leave an agent falsely marked CONNECTED.

Duplicate connections need generation IDs or equivalent fencing.

An old connection must not overwrite the state of a newer connection.

## P1 — Authentication flow

The complete CLI authentication journey needs clarification:

1. How does the user authenticate their Luxray account?
2. How does the CLI obtain registration permission?
3. How is a workspace selected?
4. How is membership authorization checked?
5. How can credentials be recovered or rotated?

## P1 — Testing

The reported tests do not establish coverage of all critical scenarios.

Audit specifically:

- Cross-tenant controller authorization.
- Active socket revocation.
- Server restart and reconnection.
- Multiple API instances.
- Credential rotation.
- Malformed WebSocket messages.
- Concurrent heartbeat and disconnect.
- Real WebSocket authentication.
- Frontend error handling.

---

# 12. Immediate current task

**The coding agent must complete the Milestone 1 adversarial audit.**

An audit prompt has already been prepared and given to the coding agent.

Its scope:

1. Inspect actual implementation.
2. Audit persistence.
3. Audit credential security.
4. Audit WebSocket authentication and lifecycle.
5. Audit tenant isolation.
6. Audit CLI security.
7. Audit reconnection and recovery.
8. Add tests for confirmed gaps.
9. Fix confirmed defects.
10. Produce a final audit report.

Strict exclusions:

- No crawling.
- No Playwright execution.
- No task queues.
- No exploration task management.
- No LLM integration.
- No unnecessary architecture rewrite.

Git safety:

- Do not reset or revert changes.
- Do not stage or commit.
- Do not discard existing uncommitted work.
- Do not overwrite user changes.

**Current status: Waiting for the adversarial audit implementation report.**

Milestone 1 is conditionally accepted, not production-approved.

---

# 13. Future implementation roadmap

The roadmap below reflects the current local-agent architecture, not the earlier cloud-only proposal.

## Milestone 1 — Agent Identity & Registration

Status: Implemented according to the coding-agent report; adversarial audit pending.

Deliverable:

A securely registered, connected and manageable local execution agent.

## Milestone 2 — Durable Exploration Task Management

Next major milestone after Milestone 1 passes review.

Build the cloud-side task control plane.

Responsibilities:

- Exploration task creation.
- Task persistence.
- Task ownership.
- Task state machine.
- Task cancellation.
- Task pause/resume.
- Agent assignment.
- Job leases.
- Task history.
- Retry policies.
- Checkpoint records.
- Task APIs.

Possible states:

```text
QUEUED
INITIALIZING
RUNNING
WAITING_FOR_AUTHENTICATION
PAUSED
PROCESSING
COMPLETED
FAILED
CANCELLED
```

Separate exploration status from intelligence-processing status.

A failed OpenAPI generation should not require the entire website to be explored again.

PostgreSQL should be the durable source of truth.

Redis/BullMQ can be introduced for dispatch if justified.

No browser crawler yet.

## Milestone 3 — Local Agent Job Execution

Teach the registered local agent to receive and execute assigned tasks.

Responsibilities:

- Job assignment.
- Job acknowledgement.
- Job leases.
- Task execution lifecycle.
- Agent-side resource limits.
- Progress reporting.
- Cancellation handling.
- Reconnection during jobs.
- Duplicate job protection.

The agent must not yet perform unrestricted autonomous exploration.

First establish reliable execution of a simple test job.

## Milestone 4 — Isolated Browser Execution

Introduce a dedicated exploration execution module.

Potential location:

`apps/exploration-worker`

Responsibilities:

- Browser lifecycle.
- Playwright integration.
- One isolated BrowserContext per task.
- Browser crash recovery.
- Resource limits.
- Browser process cleanup.
- Session isolation.

Reuse the existing capture engine rather than rewriting CDP logic.

## Milestone 5 — Deterministic Website Discovery

Implement the initial exploration engine.

Responsibilities:

- Starting URL.
- Domain scope.
- Link discovery.
- BFS frontier.
- URL canonicalization.
- Visited-page tracking.
- Structural DOM hashing.
- Duplicate-page detection.
- Crawl depth limits.
- Page limits.
- Time limits.
- Exploration checkpoints.

Deterministic discovery first.

No LLM on every action.

## Milestone 6 — Persistent Network Traffic Capture

Integrate the existing capture engine with durable cloud storage.

Responsibilities:

- Persistent transaction ingestion.
- Project and task association.
- Transaction deduplication.
- Upload retry.
- Large body storage.
- Object storage integration if needed.
- Redaction.
- Capture completeness tracking.

Capture broadly rather than silently discarding everything that is not JSON or XML.

Potential formats include:

- JSON.
- XML.
- HTML.
- Text.
- Binary.
- Protobuf.
- SSE.
- WebSocket traffic.

Classify observations rather than assuming MIME types are always accurate.

## Milestone 7 — Safe Interactive Exploration

Extend navigation into interaction.

Responsibilities:

- Button identification.
- Form identification.
- Menu interaction.
- Search forms.
- Pagination.
- Bounded input generation.
- Interaction verification.
- Safe-action policy.
- Human approval for risky operations.

Do not blindly submit forms or perform destructive actions.

## Milestone 8 — Authentication & Human-in-the-Loop

Support authenticated application exploration.

Responsibilities:

- Login checkpoints.
- WAITING_FOR_AUTHENTICATION.
- User notification.
- Authentication within isolated browser context.
- Secure storage-state handling.
- Resume after user intervention.
- Session expiration detection.

MFA should be completed by the user rather than bypassed.

## Milestone 9 — Intelligence Pipeline Integration

Connect captured observations to the completed packages:

```text
Captured Transactions
        |
        v
Endpoint Normalization
        |
        v
Schema Inference
        |
        v
Relationship Discovery
        |
        v
OpenAPI Generation
        |
        v
Discovered API Documentation
```

The existing packages should be reused.

Add durable persistence for discovered endpoints, schemas, relationships and decisions.

## Milestone 10 — Dashboard & API Explorer

Build the complete product experience.

Potential areas:

- Workspaces.
- Projects.
- Registered agents.
- Agent connectivity.
- Exploration task history.
- Live progress.
- Discovered pages.
- API endpoints.
- Request and response schemas.
- Relationship graph.
- OpenAPI viewer.
- JSON/YAML export.
- Failed task diagnostics.
- Exploration configuration.

Use SSE or another suitable server-to-dashboard progress mechanism. The local agent's outbound WebSocket and dashboard progress channel do not need to use the same transport.

## Later — Hybrid Execution

Eventually support two worker types:

1. Cloud-hosted workers for public applications.
2. User-owned local agents for private, authenticated and localhost applications.

Do not implement both execution modes prematurely.

---

# 14. Important architecture decisions and constraints

These constraints should be respected throughout future development.

1. PostgreSQL should be the source of truth for durable task state.
2. Queue storage must not be the only record of task state.
3. Local agent initiates outbound connections.
4. The user should not expose inbound ports.
5. Browser contexts must be isolated per task.
6. Browser crashes must not be treated as resumable in-memory sessions.
7. Recovery should reconstruct state from checkpoints.
8. Actions must be idempotent or reconciled after recovery.
9. Kafka is the agent transport for commands, reports, page results and lifecycle
   events, but never the authority: the PostgreSQL lease alone decides who may
   execute a task (revised from this document's original "no Kafka").
10. Do not introduce Prisma without inspecting and justifying the persistence architecture.
11. Do not introduce unnecessary dependencies.
12. Do not call LLMs for deterministic tasks.
13. Preserve the existing intelligence packages.
14. Keep the capture engine independently testable.
15. Separate cloud orchestration from local execution.
16. Separate exploration completion from processing completion.
17. Treat security and tenant isolation as foundational requirements.

---

# 15. Development and collaboration rules

The user works with coding agents and reviews their reports.

Every implementation prompt should instruct the coding agent to:

- Inspect the actual repository first.
- Read relevant existing documentation.
- Understand existing patterns.
- Preserve existing functionality.
- Avoid unnecessary rewrites.
- Use strict TypeScript.
- Write meaningful tests.
- Run the relevant builds and tests.
- Report actual results rather than claiming success without execution.
- Explain architectural trade-offs.
- Stop at the specified milestone.

Git safety is mandatory:

- Never reset changes.
- Never revert existing work.
- Never stage or commit unless explicitly requested.
- Never discard uncommitted user changes.
- Never overwrite unrelated files.

The user expects direct technical criticism, not generic encouragement.

If an implementation report contains weak architectural decisions, challenge them.

Do not accept a feature simply because the coding agent reports that its tests pass.

Distinguish verified source-level findings from agent-reported claims.

---

# 16. Current project status summary

| Component | Current status |
|---|---|
| Browser traffic capture | Implemented |
| Endpoint normalization | Implemented |
| Schema inference | Implemented |
| Relationship discovery | Implemented |
| OpenAPI generation | Implemented |
| Autonomous exploration | Not implemented |
| Local agent architecture | Selected direction |
| Agent identity and registration | Implemented according to report |
| Agent adversarial audit | Pending |
| Durable exploration task management | Not started |
| Local job execution | Not started |
| Dedicated exploration worker | Not started |
| Deterministic crawling | Not started |
| Persistent traffic storage | Not started |
| Safe interaction engine | Not started |
| Authentication checkpoints | Not started |
| Intelligence pipeline orchestration | Not started |
| Full API explorer dashboard | Not started |

---

# 17. The immediate next steps

The order is:

1. Receive the coding agent's Milestone 1 adversarial audit report.
2. Review actual source changes and tests.
3. Resolve persistence, credential storage and WebSocket deployment decisions.
4. Approve or reject Milestone 1.
5. Prepare Milestone 2 implementation prompt.
6. Build durable exploration task management.
7. Integrate the local agent with task assignment.
8. Introduce browser execution.
9. Build deterministic exploration.
10. Integrate durable traffic capture.
11. Connect the existing intelligence pipeline.
12. Build the complete dashboard experience.

**Do not jump to autonomous crawling yet.**

The local agent must first become a reliable, secure and manageable execution worker. Then Luxray can build autonomous exploration on top of it.

---

# Final product vision

Luxray should eventually work like this:

A developer creates a project, provides a website, and starts an exploration.

A Luxray agent runs in the developer's environment, independently explores the application, discovers routes and interactions, captures API traffic, and sends observations to Luxray Cloud.

Luxray processes those observations and returns:

- Discovered API endpoints.
- Request schemas.
- Response schemas.
- Resource relationships.
- API topology.
- OpenAPI documentation.
- Exportable API specifications.

The developer should not have to manually reverse-engineer the application's API.

**Luxray should do the exploration and return the understanding.**