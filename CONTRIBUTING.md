# Contributing to Luxray

Thanks for your interest in Luxray. Bug reports, documentation fixes, tests, and focused improvements are welcome.

## Before you start

- For small fixes and documentation changes, open a pull request directly.
- For larger features or architectural changes, open an issue first so the approach can be discussed before you invest time.
- Do not report security vulnerabilities in public issues. Use GitHub's private vulnerability reporting on the repository's **Security** tab instead.

## Project layout

| Path | Purpose |
| --- | --- |
| `apps/api` | NestJS control plane: auth, workspaces, agents, tasks, leases, reports and specs |
| `apps/web` | Next.js dashboard |
| `apps/capture-worker` | CDP capture engine for request/response correlation |
| `apps/exploration-worker` | Isolated browser exploration, BFS crawl, URL policy |
| `packages/normalization` | Endpoint normalization |
| `packages/schema-inference` | Request and response schema inference |
| `packages/relationship-discovery` | Resource classification and relationship inference |
| `packages/openapi-generator` | OpenAPI 3.1/3.0 generation |
| `packages/streaming` | Event-broker transport contracts |
| `packages/shared` | Shared domain types |
| `packages/agent-cli` | Local execution agent CLI |

## Local setup

Prerequisites: Node.js 22+, pnpm 10.15.1, PostgreSQL 16 (or Docker), and a reachable event broker for the API. The API refuses to start without a broker; see [docs/kafka/quickstart.md](docs/kafka/quickstart.md) for the broker API or ask the operator for a client URL and key.

```bash
pnpm install
docker compose up -d postgres

cp apps/api/.env.example apps/api/.env       # set JWT_SECRET and EVENT_BROKER_*
cp apps/web/.env.example apps/web/.env.local

pnpm --filter @luxray/capture-worker run install:browsers
pnpm --filter @luxray/api db:migrate

pnpm --filter @luxray/api start:dev         # HTTP :4000, agent WebSocket :4001
pnpm --filter @luxray/web dev               # dashboard :3000
```

Never commit `.env`, `.env.local`, credentials, or any other secret. Use the `.env.example` files as the template.

## Checks

Run the relevant checks before opening a pull request:

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm lint
```

- Most package tests do not require a database.
- PostgreSQL integration tests are gated behind `TEST_DATABASE_URL` and must point at a separate database from `DATABASE_URL`.
- Some worker tests may need Chromium installed via `pnpm --filter @luxray/capture-worker run install:browsers`.

## Pull requests

1. Branch from `main` using a descriptive branch name.
2. Keep each pull request focused on one change.
3. Add or update tests when changing behaviour, and update documentation when changing public usage or configuration.
4. Use clear commit messages. Conventional prefixes such as `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, and `chore:` are preferred.
5. Describe what changed, why it changed, and how you verified it.

## Code expectations

- Follow the existing TypeScript, NestJS, and Next.js patterns in each workspace.
- Keep business logic out of controllers and UI components where a service or repository already owns it.
- Validate external input at the boundary and never log secrets, tokens, passwords, cookies, or raw credentials.
- Keep the control plane free of target-site credentials; those stay in the local agent.

## License

By contributing, you agree that your contributions are licensed under the MIT License. See [LICENSE.md](LICENSE.md).
