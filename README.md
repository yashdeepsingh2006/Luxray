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
   password; the API returns a short-lived bearer token. The published CLI
   targets hosted Luxray by default, so point it at the local API explicitly:

   ```bash
   npx luxray-agent register \
     --url http://localhost:4000 \
     --ws ws://127.0.0.1:4001/v1/agent/socket
   ```

   The stored endpoints are reused by `explore` and `start`. `LUXRAY_API_URL`
   and `LUXRAY_WS_URL` do the same job without flags.

Owners and admins can register and revoke agents. Members can register.
Viewers can only list.

### Platform administration

Administrator identity comes from the deployment, not from the database. Set
`ADMIN_EMAILS` to a comma-separated list of addresses; each is trimmed and
compared case-insensitively against the email in the signed-in account's token:

```bash
ADMIN_EMAILS=you@example.com,teammate@example.com
```

Every session carries `user.isAdmin`, and `GET /v1/auth/me` re-derives it, so
editing the list takes effect on the next sign-in or page load without a
migration. No workspace role grants platform administration, and no column
stores it.

The dashboard exposes the console at `/admin`; the link appears in the hero
navigation only for administrators. A signed-in account that is not listed sees
the same 404 page as an unknown URL, and the API answers `404` — not `403` — on
every administrative route, so the surface is not discoverable by probing.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/v1/admin/users?search=&limit=&offset=` | Account directory with workspace counts |
| `POST` | `/v1/admin/users/:userId/status` | `{ "disabled": true \| false }` |
| `GET` | `/v1/admin/notifications` | All announcements, including paused ones |
| `POST` | `/v1/admin/notifications` | Publish `{ title, body, tone, isActive?, startsAt?, endsAt? }` |
| `POST` | `/v1/admin/notifications/:id` | Update any supplied field |
| `POST` | `/v1/admin/notifications/:id/delete` | Delete |
| `GET` | `/v1/admin/reports?from=&to=` | Aggregates over a closed range of UTC days |
| `GET` | `/v1/notifications/active` | Public: active announcements inside their window |

Mutations are `POST` because the dashboard's CORS policy allows only
`GET, POST, DELETE, OPTIONS`; a `PATCH` would need the browser preflight to
succeed first.

Disabling an account sets `users.disabled_at`. Login rejects it after verifying
the password (so a wrong password still answers `401`), and every authenticated
route re-reads the row: an existing token loses access on its next request.
Administrators cannot disable themselves. Re-enabling clears the timestamp and
restores the account; nothing else about its data changes.

Notifications are platform-wide rows with a tone (`info`, `success`, `warning`,
`critical`), an active flag, and an optional `[startsAt, endsAt)` window in epoch
milliseconds. The homepage banner reads `/v1/notifications/active` without a
token and remembers dismissals per notification id in `localStorage`; a failed
read renders nothing rather than an error.

The business report is SQL aggregation only: accounts, new and disabled
accounts, workspaces, agents and connected agents, tasks by status, pages and
page errors, auth-required pages, captured transactions, and generated OpenAPI
specifications and endpoint counts. The range defaults to the last 30 days and
may not exceed 366; a reversed range answers `400`. Whole-platform figures
(accounts, workspaces, agents) are labelled "all time" in the dashboard, and the
rest are limited to the selected range.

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
| `GET` | `/:taskId/pages` | viewer | Page observations streamed during the crawl |
| `GET` | `/:taskId/report` | viewer | The structured report stored with the completion, or `null` |
| `GET` | `/:taskId/openapi` | viewer | OpenAPI metadata stored with the completion, or `null` |
| `GET` | `/:taskId/openapi/:format` | viewer | One stored document (`json` or `yaml`) as an attachment |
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

**Agent-initiated tasks.** An agent can create work for itself without a
dashboard in the loop. `POST /v1/agent/tasks/explore` (also under `/api/v1/...`)
authenticates with the agent token (`Authorization: Bearer lux_agt_...`) instead
of a user JWT and creates an `EXPLORATION` task already assigned to the caller.
The body accepts `startUrl` (required), `name`, `scope`, and `maxAttempts`.
There is no `agentId` field: the caller is always the assignee, so an agent
cannot queue work onto another machine. Such tasks record `createdByAgentId`
with a null `createdByUserId`; dashboard-created tasks are the reverse, and a
database `CHECK` enforces that every row has exactly one origin.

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

**Job types.** `TEST` is a deterministic, network-free sequence that exercises
dispatch, leases, progress, checkpointing, cancellation and timeouts end to end;
it remains for protocol work. `EXPLORATION` executes a real crawl in an isolated
browser: one fresh `BrowserContext` per task, breadth-first discovery over
canonicalized in-scope links, structural DOM dedupe, page/depth/time limits, and
network capture through the same CDP engine the capture worker uses. A task is
`COMPLETED` only when the crawl finished; a failed run is `FAILED` with the
error recorded on the event.

**Agent execution channel.** Tasks travel over the authenticated agent socket by
default. The WebSocket at `/v1/agent/socket` carries hello, heartbeat,
revocation, and — for the socket transport — task offers, control frames,
reports and page observations. The same agent token authenticates both, so a
device needs no Kafka credentials, broker address or `.env` file. The API keeps
Kafka internally for durability and for agents that opt into `--transport kafka`
(`LUXRAY_TASK_TRANSPORT=kafka`).

The gateway owns transport and identity; every lease decision stays in the task
service, which re-validates every report against the leased row before applying
it. The Kafka topics remain:

| Topic | Direction | Key | Contents |
| --- | --- | --- | --- |
| `luxray.agent.commands` | server → agent | `agentId` | Offers, cancels, pauses, renewals, nacks |
| `luxray.agent.reports` | agent → server | `taskId` | Page observations, then ack, progress, checkpoint, complete, fail |
| `luxray.crawl.results` | server → subscribers | `taskId` | Mirror of each page observation, published only after it is stored |
| `luxray.tasks.events` | server → subscribers | `taskId` | Mirror of the durable lifecycle log |

Pages share the report topic on purpose. Both are keyed by `taskId`, so a
task's pages and the completion that closes the same attempt land in one
partition and keep their order: the control plane applies every page before the
report. On the socket they share one ordered connection, so the same guarantee
holds without a key. The mirror on `luxray.crawl.results` is a separate
statement of fact, published after PostgreSQL accepted the row, so it can never
announce an observation the control plane failed to persist.

Every Kafka record is an envelope (`envelope: 1`, `kind`, `agentId`,
`workspaceId`, `sentAt`, `payload`) so a consumer can reject a message delivered
to the wrong topic instead of acting on it. The payload is the same frame the
socket carries.

| Frame | Meaning |
| --- | --- |
| agent → server | `task.ack` | Lease accepted; `INITIALIZING → RUNNING` |
| agent → server | `task.progress` | Percent and message; also renews the lease |
| agent → server | `task.checkpoint` | Durable recovery point (≤256 KB) |
| agent → server | `task.complete` / `task.fail` | Terminal report through the current lease |
| agent → server | `task.renew` | Explicit extension for long silent phases |
| agent → server | `task.page` | One observed page, streamed before the terminal report |
| server → agent | `task.offer` | Full task and lease, on assignment or replay |
| server → agent | `task.renewed` | New expiry after progress or explicit renewal |
| server → agent | `task.cancel` / `task.pause` | Operator stopped the work; lease already cleared |
| server → agent | `task.nack` | Rejected action; `retryable: false` means stop and do not retry |

An offer is durable twice over. Assignment stores the lease with
`acknowledged_at` null, and the dispatcher re-offers unacknowledged, unexpired
leases both when the agent reconnects and on demand. A Kafka agent's own consumer
group (`luxray-agent-<agentId>`) also replays commands produced while it was
offline; a socket agent receives the same replay over its reconnected
connection. Acknowledged work is never re-offered, so a reconnect cannot start
the same lease twice. Kafka is at-least-once, so the agent ignores a duplicate
offer for a lease it already runs, and page results are keyed `(taskId, url)` so
a redelivery cannot become a second row.

A fenced agent — stale lease, cancelled or paused task — receives `task.nack`
with `LEASE_CONFLICT` and must stop; an agent that merely lost its connection
keeps working until the lease expires, and the sweep decides whether to requeue
or fail the task. The Postgres lease remains the only thing that decides who may
run, so two executions of one task are impossible even if both consume the same
command.

**Structured completion report.** `task.complete` carries an optional `report`
describing the crawl: version, task id, attempt, start URL, timings, the limits
the run obeyed, totals (`pagesVisited`, `pagesFailed`, `duplicatePages`,
`authRequiredPages`, `transactionsCaptured`, `linksDiscovered`,
`frontierRemaining`), an authentication summary, and the artifact directory.
The report is metadata only. Page rows stay in `exploration_task_pages` and on
the stream; `pageCount` plus `pageDigest` (`sha256:<hex>` over
`sequence:url` lines for the deduplicated page set) identify them.

The report is written in the same transaction as the `COMPLETED` transition, so
a task cannot be completed without its report and a report cannot exist for a
task that did not complete. A redelivered completion carrying the same digest
and count is a no-op; the same attempt with a different page set is a
contradiction and is rejected with `409` (`LEASE_CONFLICT` over Kafka). The
report crosses a trust boundary, so it is rebuilt field by field: unknown keys
are rejected, `attempt` must be current, `taskId` and `startUrl` must match the
stored task, auth URLs that embed credentials are refused, and the serialized
form is capped at 64 KB. Failures keep `task.fail`; they never carry a report.

**OpenAPI export.** When the crawl captured API traffic, the agent runs the
existing normalization → schema-inference → relationship-discovery → generator
pipeline over the completed `xhr`/`fetch` transactions and serializes an OpenAPI
3.1.0 document as both JSON and YAML. The completion frame carries
`openApi: { version, taskId, attempt, summary, json, yaml }`; the API validates
and stores it in `exploration_task_openapi_specs` inside the same transaction
as the report and the `COMPLETED` transition, so a specification cannot exist
for a task that did not complete.

Generation is deterministic. The generator's own `x-luxray-generated-at` is
replaced with the crawl clock before serialization, so replaying identical
traffic produces identical bytes; a replay of the same attempt with different
document digests is rejected with `409` (`LEASE_CONFLICT`) like a report
mismatch. The agent also writes both files to `openapi.json` and `openapi.yaml`
in its artifact directory, which is the only copy when the documents do not
travel.

The documents are kept out of the 64 KB report payload and measured against a
768 KiB transport budget. If both documents exceed it, they are omitted whole —
never truncated, because a partial OpenAPI file would misdescribe the API — and
the stored summary records `omission: { reason: 'too-large', limitBytes,
byteLength }`. An oversized specification never fails the crawl: the omission is
recorded and the completion proceeds normally.
A crawl that observed no exportable API traffic stores no specification at all
rather than an empty document.

`GET /:taskId/openapi` returns metadata only. `GET /:taskId/openapi/:format`
returns the document bytes exactly as the agent wrote them (the control plane
never re-serializes), with `Content-Disposition: attachment`. An omitted
document answers `409`: generation happened, but the bytes exist only on the
agent's disk.

**Dashboard task view.** The web app links each assigned task to
`/tasks/:taskId`, which reads the task, its report, its specification metadata,
and its stored pages from the endpoints above. The report renders as metadata
(totals, executed limits, authentication summary, digest, artifact directory),
the specification card shows endpoint/schema/relationship counts with
authenticated JSON and YAML downloads, and the pages render in visit order
exactly as the agent streamed them. The view polls while a task is in flight. A
task without a report says so explicitly instead of looking empty, a missing
specification distinguishes "still running" from "nothing was stored", and a
failed or cancelled run shows the pages it managed to store without pretending
it produced a report.

The API requires Kafka; devices do not. With no broker on `KAFKA_BROKERS`
(default `127.0.0.1:9092`), the API refuses to start with
`StreamUnavailableError`. `explore` and `start` use the authenticated agent
socket by default and run without any `KAFKA_*` variable. Passing
`--transport kafka` (or `LUXRAY_TASK_TRANSPORT=kafka`) switches a device to the
broker, and only then is a reachable broker required. Task frames arriving over
the socket are applied by the dispatcher; a gateway without the tasks module
answers with `TRANSPORT_UNAVAILABLE` instead of silently dropping them.

Missing topics are created before anything subscribes (3 partitions,
replication factor 1 by default; `KAFKA_TOPIC_PARTITIONS` and
`KAFKA_REPLICATION_FACTOR` override that). Existing topics are left alone,
including their partition count, so a running cluster is never reshaped by a
restart.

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
pnpm --filter @luxray/api test                 # unit tests, no database required
pnpm --filter @luxray/agent-cli test
pnpm --filter @luxray/exploration-worker test  # includes a real-Chromium crawl

# Integration tests use a SEPARATE database: the suite truncates its tables.
docker exec luxray-postgres psql -U luxray -d postgres -c 'create database luxray_test'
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

### Deploying the API

The repository root contains a multi-stage `Dockerfile` for the API:

```bash
docker build -t luxray-api .
```

It must be built from the repository root because the API depends on the
`@luxray/shared` and `@luxray/streaming` workspace packages. The container
listens on `4000` (HTTP) and `4001` (agent WebSocket) and runs as the
unprivileged `node` user.

Koyeb deployment settings, the two required ports, and every environment
variable are documented in [docs/deployment-koyeb.md](docs/deployment-koyeb.md).
PostgreSQL and Kafka are external dependencies of the API; it refuses to start
without them. Devices connect over the authenticated WebSocket and do not need
Kafka credentials.

### Deploying the dashboard

The dashboard is a Next.js app in `apps/web` and deploys to Vercel with one
public environment variable:

```bash
NEXT_PUBLIC_API_URL=https://<api-service>.apps.mistral.run
```

Set the Vercel Root Directory to `apps/web`; `apps/web/vercel.json` builds the
workspace dependencies first with
`pnpm --filter "@luxray/web..." run build`. After the first deployment, add the
Vercel origin to the API's `CORS_ORIGINS` and restart the API. Full settings,
the environment variables, and the CORS step are documented in
[docs/deployment-vercel.md](docs/deployment-vercel.md).

### Exploring from the terminal

The shortest path to a real crawl. `explore` creates an `EXPLORATION` task
through the agent API, receives the offer on its authenticated agent socket,
claims the lease it was just issued, and crawls. The API and Postgres must be
running; the dashboard is only a viewer. The device itself needs no Kafka
configuration: the API keeps Kafka internally, and only
`--transport kafka` makes an agent talk to a broker.

The published CLI connects to hosted Luxray by default. To crawl against the
local stack, either register locally once:

```bash
npx luxray-agent register \
  --url http://localhost:4000 \
  --ws ws://127.0.0.1:4001/v1/agent/socket
```

…or override the stored endpoint on one command:

```bash
npx luxray-agent explore https://example.com \
  --api http://localhost:4000 \
  --ws ws://127.0.0.1:4001/v1/agent/socket
```

| Flag | Default | Purpose |
| --- | --- | --- |
| `--max-pages <n>` | 25 | Pages to visit in this run (1-1000) |
| `--max-depth <n>` | 2 | Link depth from the start URL (1-10) |
| `--allowed-domains <a,b>` | the start URL host | In-scope hostnames, replacing the default |
| `--include-subdomains` | off | Treat subdomains of the allowed domains as in scope |
| `--out <dir>` | `~/.luxray/runs` | Artifact root |
| `--headed` | off | Show the browser window |
| `--include-secrets` | off | Keep `Authorization`/`Cookie` headers in artifacts |
| `--max-job-ms <ms>` | 600000 | Hard limit for the whole run |
| `--login-url <url>` | the start URL | Page that renders the sign-in form |
| `--username <name>` | prompt | Site username or email |
| `--password-stdin` | off | Read the site password from stdin |
| `--auth-timeout-ms <ms>` | 30000 | How long the site gets to accept the form |
| `--auth-header <h>` | none | One request header, e.g. `"Authorization: Bearer …"` |
| `--auth-headers-json <json>` | none | Several headers as JSON, or `@path` to a JSON file |
| `--auth-cookie <c>` | none | Cookies installed before the first request |
| `--auth-state <file>` | none | Reuse a saved session instead of signing in |
| `--save-auth-state <file>` | none | Write the session to a file after signing in |
| `--no-auth` | off | Skip the prompt and crawl public pages only |
| `--name <name>` | derived from the URL | Task name shown in the dashboard |

The crawl is deterministic: breadth-first over canonicalized links (fragment,
default port, trailing slash, tracking parameters, and query order normalized),
one fresh `BrowserContext` per task, and a structural DOM fingerprint so the
second page rendered from the same template is recorded as a duplicate and its
links are not followed. Scope is enforced on every discovered link, not just the
start URL; known cloud metadata endpoints are refused outright.

An API-first host answers with JSON rather than HTML, so a page it returns has no
anchors. For a `document` navigation whose content type is JSON, the crawler mines
the payload for absolute and root-relative URLs and queues them like any other
link; URI templates (`/users/{id}`) and strings containing whitespace are rejected
because they are patterns or prose, not resources. JSON pages are fingerprinted by
content hash instead of DOM structure, since Chromium renders every JSON response
with the same viewer markup; two different payloads are therefore two pages, not
duplicates. Requesting `https://api.github.com/` with `explore` exercises this
path.

Artifacts are written to `<out>/<taskId>/` as `run.json` (summary and limits),
`pages.json` (one entry per visit, including duplicates and failures), and
`transactions.json` (captured requests and responses). Credential-bearing
headers are replaced with `[redacted]` unless `--include-secrets` is passed, and
response bodies are capped by a global byte budget. A site password you typed is
scrubbed even with `--include-secrets`: a secret is never evidence worth keeping.
Uploading these artifacts to the cloud is Milestone 6; for now they stay on the
machine that ran the crawl.

The command waits 90 seconds for the API to hand it the task it just created;
after that handoff, the crawl runs until it finishes or until `--max-job-ms`. A
slow site is not an error: a run that took two minutes is reported as the run it
was, with its real duration and page count.

When the crawl succeeds, the completion frame carries the structured report and
the API stores it atomically with the `COMPLETED` status. Pages streamed during
the run arrive first on the same task-keyed partition, so the report's
`pageCount` and `pageDigest` always describe rows that are already stored. If
the crawl captured API traffic, the same frame also carries the generated
OpenAPI 3.1.0 documents, stored in the same transaction and downloadable as JSON
or YAML. Read the report back with
`GET /v1/workspaces/:workspaceId/tasks/:taskId/report` and the specification
with `GET /v1/workspaces/:workspaceId/tasks/:taskId/openapi`.

The two documents share a 768 KiB transport budget, because a completion frame
has to fit in one Kafka record. A larger pair is omitted whole rather than
truncated: the API still stores the counts and the omission reason, the
dashboard says the files are too large to transfer, and the download endpoint
answers `409` instead of serving a file that claims to describe an API it does
not. The complete files are only on the agent's disk, in
`<out>/<taskId>/openapi.json` and `openapi.yaml`. A large crawl of a real API is
expected to hit this path; `https://api.github.com/` at 25 pages produces about
1.1 MB.

#### Signing in to a site

Before crawling, `explore` asks for the keys the site needs:

```
Authentication for www.example.com
  Press Enter to crawl public pages only; pages behind a sign-in wall are skipped.
  Credentials are held by this agent process and never reach the control plane.
Auth header (Name: value, blank = anonymous):
Auth cookie (name=value; ..., blank = none):
```

Both answers are read with echo disabled. Blank means an anonymous crawl: only
pages that need no authentication are visited, and a page that answers with a
sign-in wall is recorded with `authRequired: true` instead of being mistaken for
the page the frontier asked for. A walled start page is the one exception: its
in-scope links are still followed, so a site that gates its front door can still
expose its public pages. A wall reached later in the crawl stays terminal, which
keeps the sign-in flow itself out of the run.

Three kinds of auth are supported, and they are mutually exclusive, because the
run record has to say which one the site actually accepted:

1. **Auth keys** — `--auth-header "Authorization: Bearer …"`,
   `--auth-headers-json '{"X-Api-Key":"…"}'` (or `@keys.json`), and
   `--auth-cookie "session=…; csrftoken=…"`. The keys are installed on the task
   context before the first navigation, so a protected start URL opens directly
   instead of bouncing to the login form. They apply to every request the
   context makes.
2. **Form sign-in** — `--login-url`, `--username`, `--password-stdin` (or
   `LUXRAY_SITE_USERNAME` / `LUXRAY_SITE_PASSWORD`).
3. **Saved session** — `--auth-state <file>`.

Non-interactive runs with no auth flags crawl anonymously; they never block
waiting for input. `--no-auth` forces that even on a terminal.

Keys and passwords never leave the machine: they are not sent to the API, not
written to Postgres, and scrubbed from the artifacts. The task summary records
only what was used:

```json
"authentication": {
  "strategy": "headers",
  "loginUrl": null,
  "finalUrl": null,
  "cookies": 0,
  "headers": 1
}
```

`strategy` is one of `form`, `manual`, `headers`, `cookies`, or `session`.
A form sign-in runs on its own page before the crawl page exists, so the
credential `POST` is never attributed to a page or captured in
`transactions.json`. If the form is not accepted within `--auth-timeout-ms`, the
run fails immediately with
`The sign-in form ... did not accept the credentials` instead of crawling the
login wall; no artifacts are written.

For a captcha, two-factor prompt, or device approval, run `--headed`: the
browser window stays visible and the command waits for you to press Enter once
you are signed in. To avoid signing in on every run, add
`--save-auth-state <file>` and then pass `--auth-state <file>` next time; the
file holds live session cookies, so treat it like a password.

Credentials are bound to the task this command created. Another task already
queued for the same agent — for example, one left by an earlier failed run —
never inherits your session.

`Ctrl+C` sends `task.fail` with `Stopped by the operator (Ctrl+C).` before
disconnecting, so a run you interrupt is recorded as failed rather than left to
expire on its lease.

### Running the execution agent

```bash
pnpm --filter @luxray/agent-cli build
LUXRAY_AGENT_ID=... LUXRAY_AGENT_TOKEN=... LUXRAY_WORKSPACE_ID=... \
LUXRAY_WS_URL=ws://127.0.0.1:4001/v1/agent/socket \
  node packages/agent-cli/dist/bin/luxray-agent.js start
```

The agent receives task commands on the same authenticated socket. No Kafka
configuration is needed on the device; `--transport kafka` (or
`LUXRAY_TASK_TRANSPORT=kafka`) opts into the broker transport, and only then is
`KAFKA_BROKERS` (comma-separated, default `127.0.0.1:9092`) consulted. The
start-up banner prints the selected transport.

The agent connects, replays any pending offer, and executes `EXPLORATION` jobs
with the server-issued lease as the only authority. Dashboard-assigned crawls run
in the same isolated browser worker as `explore`. Local resource limits are
flags:

| Flag | Default | Purpose |
| --- | --- | --- |
| `--max-jobs <n>` | 1 | Concurrent jobs this agent runs |
| `--max-job-ms <ms>` | 120000 | Local per-job limit for `TEST`; exceeding it fails the task |
| `--max-exploration-ms <ms>` | 600000 | Local per-crawl limit for `EXPLORATION` |
| `--progress-interval-ms <ms>` | 1000 | Minimum gap between progress frames |
| `--lease-renew-ms <ms>` | one third of the lease | Explicit renewal interval |
| `--transport <mode>` | `socket` | Task channel: authenticated socket or `kafka` |
| `--out <dir>` | `~/.luxray/runs` | Artifact root for dashboard-assigned crawls |
| `--headed` | off | Show the browser window while crawling |
| `--test-steps <n>` | 5 | Steps in the M3 `TEST` job |
| `--test-step-delay-ms <ms>` | 200 | Per-step delay; useful for cancellation tests |

Cancellation and pause abort the running job immediately. `Ctrl+C` shuts down
without reporting a terminal state, so the lease expires and the queue decides
whether to retry instead of a task being falsely marked complete.

A paused job is stopped locally, not reported: the server already moved the task
to `PAUSED` and cleared its lease, so any frame the agent still sends is fenced
and answered with `task.nack`. `resume` returns the task to `QUEUED` without
consuming an attempt (a pause is not a failure), and the work resumes only when
the task is assigned a fresh lease. That re-run starts from the beginning:
checkpoints are durable evidence (a crawl records one every few pages), not yet a
resume point. An interrupted crawl inspects its own `run.json` from the previous
attempt at your discretion; the agent does not read it back automatically.

### Running the Capture Worker

Run the capture worker smoke test:

```bash
pnpm --filter @luxray/capture-worker start
```

