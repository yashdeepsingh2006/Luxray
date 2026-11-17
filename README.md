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

Apply migrations and create a demo user/workspace (idempotent):

```bash
pnpm --filter @luxray/api db:migrate
pnpm --filter @luxray/api db:seed
```

The seed prints the generated password for a new user; set `SEED_PASSWORD` to choose one.
Start the services:

```bash
pnpm --filter @luxray/api start:dev   # HTTP :3000, agent WebSocket :3001
pnpm --filter @luxray/web dev         # dashboard
```

The dashboard signs in against `POST /v1/auth/login`. The CLI registers agents
through the same account:

```bash
npx luxray-agent register --workspace <workspace-id>
```

Tests:

```bash
pnpm --filter @luxray/api test                      # unit tests, no database required
DATABASE_URL=postgres://luxray:luxray@localhost:5433/luxray \
  pnpm --filter @luxray/api test                    # includes PostgreSQL integration tests
pnpm --filter @luxray/agent-cli test
```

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

