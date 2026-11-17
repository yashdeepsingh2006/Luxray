# Luxray

Luxray is a developer-focused API intelligence and reverse-engineering platform designed to transform browser network traffic into structured API intelligence.

## Workspace Topology

The repository is organized as a `pnpm` monorepo:

```text
luxray/
├── apps/
│   ├── capture-worker/    # Independent headless browser traffic capture engine (Playwright + CDP)
│   ├── api/               # NestJS API application (future roadmap)
│   └── web/               # Next.js web dashboard (future roadmap)
├── packages/
│   └── shared/            # Shared domain contracts, types, and data models
├── docs/                  # Architecture specifications and documentation
├── package.json           # Root workspace scripts and tooling
├── pnpm-workspace.yaml    # Workspace package definitions
├── tsconfig.base.json     # Shared base TypeScript configuration
├── tsconfig.json          # Root TypeScript references
└── README.md
```

## Getting Started

### Prerequisites

- Node.js >= 22.0.0
- pnpm >= 10.0.0

### Installation

Install dependencies across all workspace packages:

```bash
pnpm install
```

Install Playwright Chromium browser binaries:

```bash
pnpm --filter @luxray/capture-worker run install:browsers
```

### Running the API and Dashboard

Milestone 1 requires PostgreSQL for users, workspaces, memberships, and agents.
A local instance is defined in `docker-compose.yml` (host port `5433`):

```bash
docker compose up -d postgres
```

Create your environment file and generate a JWT secret:

```bash
cp .env.example .env
# then set JWT_SECRET to the output of: openssl rand -base64 48
```

The API loads `.env` from the repository root (or from `apps/api`) at startup.
Real environment variables always take precedence over the file. Do not set
`NODE_ENV` in it: a non-standard value breaks `next build`.

The dashboard does not read the root file. Next.js only loads env files from
`apps/web`, so give it its own copy of the one key it needs:

```bash
printf 'NEXT_PUBLIC_API_URL=http://localhost:4000\n' > apps/web/.env.local
```

Both files are gitignored (`.env`, `.env*.local`). If you change the API port,
change it in `apps/web/.env.local` too, or the dashboard will call the wrong URL.

Apply migrations (idempotent, also runs at API boot):

```bash
pnpm --filter @luxray/api db:migrate
```

Start the services:

```bash
pnpm --filter @luxray/api start:dev   # HTTP :4000, agent WebSocket :4001
pnpm --filter @luxray/web dev         # dashboard on :3000
```

Port `3000` belongs to the dashboard; the API deliberately does not use it.

### Creating accounts

**Self-service signup.** The dashboard's agent section shows a "Create one" link
under the sign-in form. A new account becomes the owner of its own workspace,
whose name it may set during signup. The endpoint is:

```
POST /v1/auth/register   { "email": "...", "password": "...", "workspaceName": "optional" }
```

It returns the same payload as login, so the dashboard is signed in immediately.
`password` must be 8-200 characters and is stored as a scrypt hash.

Registration replaces the earlier "ask an operator" model, so it is bounded:

- **Closed in production by default.** `ALLOW_REGISTRATION` is required to open
  it there; outside production the default is open. The value is resolved at
  startup, and a disabled deployment answers `403`.
- **Per-IP hourly cap**, `REGISTRATION_LIMIT_PER_HOUR` (default 10), applied in
  process. It is a speed bump, not a distributed rate limiter.
- **No email verification.** Anyone who can reach the API can create an account
  and a workspace. Only enable registration where that is acceptable.
- Every new account owns exactly one workspace; it cannot join an existing one
  without an operator (see below).

**Provisioning accounts server-side.** Useful for a first account, for tests, and
for adding someone to an existing workspace:

1. **New user who also owns a workspace:**

   ```bash
   SEED_EMAIL=you@example.com SEED_PASSWORD='at-least-8-chars' \
     pnpm --filter @luxray/api db:seed
   ```

   Creates the user, a workspace named by `SEED_WORKSPACE_NAME`, and an `owner`
   membership. The command is idempotent: an existing user is reused and its
   password is never overwritten.

2. **Add a user to an existing workspace** (invites):

   ```bash
   SEED_EMAIL=teammate@example.com SEED_PASSWORD='at-least-8-chars' \
   SEED_WORKSPACE_ID=ws_... SEED_ROLE=member \
     pnpm --filter @luxray/api db:seed
   ```

   `SEED_ROLE` is one of `owner`, `admin`, `member`, `viewer`. A new password is
   only applied when the user does not exist yet.

3. **Sign in.** The dashboard at `http://localhost:3000` asks for the email and
   password; the API returns a short-lived bearer token. The CLI uses the same
   credentials:

   ```bash
   npx luxray-agent register --workspace <workspace-id>
   ```

Owners and admins can register and revoke agents. Members can register.
Viewers can only list.

### Exploration tasks

The cloud-side task control plane. PostgreSQL is the durable source of truth;
nothing about a task lives only in memory, so an API restart loses no state.

All routes are under `/v1/workspaces/:workspaceId/tasks` (`/api/v1/...` also
works) and require a bearer token whose subject is a member of the workspace.

| Method | Path | Minimum role | Purpose |
| --- | --- | --- | --- |
| `POST` | `/` | member | Create a queued task |
| `GET` | `/` | viewer | List tasks (`status`, `agentId`, `limit`, `cursor`) |
| `GET` | `/:taskId` | viewer | Task detail with recent history |
| `GET` | `/:taskId/events` | viewer | Full event history |
| `GET` | `/:taskId/checkpoints` | viewer | Checkpoint records, newest first |
| `POST` | `/:taskId/cancel` | member | Cancel and fence out the agent |
| `POST` | `/:taskId/pause` | member | Pause and release the lease |
| `POST` | `/:taskId/resume` | member | Return a paused task to the queue |
| `POST` | `/:taskId/retry` | member | Requeue a failed task |
| `POST` | `/:taskId/assign` | member | Issue a lease to an agent |
| `POST` | `/:taskId/lease/renew` | member | Extend the current lease |
| `POST` | `/:taskId/status` | member | Report execution progress |
| `POST` | `/:taskId/checkpoints` | admin | Append a durable checkpoint |
| `POST` | `/:taskId/processing-status` | admin | Move the intelligence pipeline |

`POST /` accepts `jobType` (`TEST` or `EXPLORATION`, default `EXPLORATION`),
`startUrl`, `name`, `scope` (`allowedDomains`, `maxDepth`, `maxPages`,
`includeSubdomains`), and `maxAttempts` (1-10, default 3). `startUrl` is
required for `EXPLORATION`; a `TEST` job defaults to the reserved
`https://test-job.luxray.invalid/` host and never touches the network. An
optional `Idempotency-Key` header makes creation safe to retry: replaying the
same key with the same definition returns the original task, a different
definition returns `409`. Keys are unique per workspace.

**Two independent state machines.** Exploration status is
`QUEUED → INITIALIZING → RUNNING → COMPLETED | FAILED | CANCELLED`, plus
`PAUSED` and `WAITING_FOR_AUTHENTICATION`. Processing status is
`NOT_STARTED → QUEUED → PROCESSING → COMPLETED | FAILED`. They never move each
other: re-running schema/OpenAPI generation after a failure is
`FAILED → QUEUED` on processing and leaves the completed exploration untouched,
so the site is never crawled twice for one bad pipeline run.

**Leases and retries.** `assign` moves a queued task to `INITIALIZING`, issues a
random lease token, and consumes one attempt. The agent must renew the lease
before it expires (`TASK_LEASE_TTL_SECONDS`, default 300). A lease that lapses
is swept back to `QUEUED`, or to `FAILED` once `maxAttempts` is spent. Every
mutation that acts on a running task is fenced by the exact lease token, so an
agent that was superseded cannot renew, report, or checkpoint. Assignment does
not require the agent to be online: the lease is the durable scheduling
handoff, and an agent that never appears simply lets it expire.

**History is ordered by sequence, not time.** Each task's events and checkpoints
get a monotonic integer under a row lock, so two events in the same millisecond
still have a stable order.

**Job types and the M3 boundary.** `TEST` is the only executable job type in
this milestone. It is a deterministic, network-free sequence that exercises
dispatch, leases, progress, checkpointing, cancellation and timeouts end to end.
`EXPLORATION` tasks are accepted and dispatched, but the shipped agent fails
them with an explicit "scheduled for Milestone 4" message instead of pretending
to crawl. A task is only `COMPLETED` when the agent actually completed the job;
browser execution arrives with the isolated worker in M4.

**Agent execution channel.** Agents receive work over the authenticated
WebSocket they already use for heartbeats (`/v1/agent/socket`), not by polling
HTTP. The gateway owns transport and identity; every lease decision stays in the
task service.

| Direction | Frame | Meaning |
| --- | --- | --- |
| agent → server | `task.ack` | Lease accepted; `INITIALIZING → RUNNING` |
| agent → server | `task.progress` | Percent and message; also renews the lease |
| agent → server | `task.checkpoint` | Durable recovery point (≤256 KB) |
| agent → server | `task.complete` / `task.fail` | Terminal report through the current lease |
| agent → server | `task.renew` | Explicit extension for long silent phases |
| server → agent | `task.offer` | Full task and lease, on assignment or replay |
| server → agent | `task.renewed` | New expiry after progress or explicit renewal |
| server → agent | `task.cancel` / `task.pause` | Operator stopped the work; lease already cleared |
| server → agent | `task.nack` | Rejected action; `retryable: false` means stop and do not retry |

An offer is durable: assignment stores the lease with `acknowledged_at` null, and
the gateway replays unacknowledged, unexpired offers when that agent reconnects.
Acknowledged work is never re-offered, so a reconnect cannot start the same lease
twice. Frames from one socket are processed in arrival order, which is what makes
"acknowledge, then immediately report success or failure" deterministic rather
than a race against its own acknowledgement. A fenced agent — stale lease,
cancelled or paused task — receives `task.nack` with `LEASE_CONFLICT` and must
stop; an agent that merely lost its connection keeps working until the lease
expires, and the sweep decides whether to requeue or fail the task.

```bash
# Create (idempotent), assign, report, and finish.
curl -sS -X POST http://localhost:4000/v1/workspaces/$WS/tasks \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: crawl-example-1' \
  -d '{"startUrl":"https://example.com","scope":{"maxDepth":2}}'

curl -sS -X POST http://localhost:4000/v1/workspaces/$WS/tasks/$TASK/assign \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"agentId\":\"$AGENT\"}"

curl -sS -X POST http://localhost:4000/v1/workspaces/$WS/tasks/$TASK/status \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"status\":\"RUNNING\",\"leaseId\":\"$LEASE\"}"
```

### Inspecting the database in a browser (development only)

```bash
pnpm --filter @luxray/api db:explore
```

Starts a read-only viewer on `http://127.0.0.1:4099` and prints a URL containing
a token. The token changes on every run and is required on every request.

- Bound to `127.0.0.1` only, so it is not reachable from another machine.
- It is not part of the API; it adds no routes to the `:4000` listener.
- `password_hash` and `token_hash` are replaced with `••• hidden •••`.
- Only `SELECT`s, only against tables that currently exist in `public`; rows are
  capped at 500 and every cell is HTML-escaped.
- Refuses to start when `NODE_ENV=production`.

Optional: `DEV_DB_PORT` (default `4099`) and `DEV_DB_TOKEN` (default: random per
run). Stop it with `Ctrl+C`.

### Tests

```bash
pnpm --filter @luxray/api test      # unit tests, no database required
pnpm --filter @luxray/agent-cli test

# Integration tests use a SEPARATE database: the suite truncates its tables.
docker exec luxray-pg psql -U luxray -d postgres -c 'create database luxray_test'
TEST_DATABASE_URL=postgres://luxray:luxray@localhost:5433/luxray_test \
  pnpm --filter @luxray/api test
```

`TEST_DATABASE_URL` is required and must differ from `DATABASE_URL`; the suite
refuses to run if they are equal, so a development or staging database cannot be
wiped by accident.

### Building

Build all packages:

```bash
pnpm run build
```

### Running the execution agent

```bash
pnpm --filter @luxray/agent-cli build
LUXRAY_AGENT_ID=... LUXRAY_AGENT_TOKEN=... LUXRAY_WORKSPACE_ID=... \
LUXRAY_WS_URL=ws://127.0.0.1:4001/v1/agent/socket \
  node packages/agent-cli/dist/bin/luxray-agent.js start
```

The agent connects, replays any pending offer, and executes `TEST` jobs with the
server-issued lease as the only authority. Local resource limits are flags:

| Flag | Default | Purpose |
| --- | --- | --- |
| `--max-jobs <n>` | 1 | Concurrent jobs this agent runs |
| `--max-job-ms <ms>` | 120000 | Local per-job limit; exceeding it fails the task |
| `--progress-interval-ms <ms>` | 1000 | Minimum gap between progress frames |
| `--lease-renew-ms <ms>` | one third of the lease | Explicit renewal interval |
| `--test-steps <n>` | 5 | Steps in the M3 `TEST` job |
| `--test-step-delay-ms <ms>` | 200 | Per-step delay; useful for cancellation tests |

Cancellation and pause abort the running job immediately. `Ctrl+C` shuts down
without reporting a terminal state, so the lease expires and the queue decides
whether to retry instead of a task being falsely marked complete.

A paused job is stopped locally, not reported: the server already moved the task
to `PAUSED` and cleared its lease, so any frame the agent still sends is fenced
and answered with `task.nack`. `resume` returns the task to `QUEUED` without
consuming an attempt (a pause is not a failure), and the work resumes only when
the task is assigned a fresh lease. That re-run starts from the beginning —
Milestone 3 records checkpoints as durable evidence, it does not yet resume a
job midway from the last checkpoint.

### Running the Capture Worker

Run the capture worker smoke test:

```bash
pnpm --filter @luxray/capture-worker start
```

