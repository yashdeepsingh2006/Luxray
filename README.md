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

### Running the Capture Worker

Run the capture worker smoke test:

```bash
pnpm --filter @luxray/capture-worker start
```

