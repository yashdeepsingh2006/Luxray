# Deploying the API to Koyeb

The API is a pnpm-workspace package that imports `@luxray/shared` and
`@luxray/streaming`. It must be built from the **repository root**, not from
`apps/api` on its own. The repository ships a multi-stage `Dockerfile` that does
this and produces a production-only image running as the unprivileged `node`
user.

The API has three hard runtime dependencies:

| Dependency | Why | Local default |
| --- | --- | --- |
| PostgreSQL | Identity, agents, tasks, migrations | `localhost:5433` via `docker-compose.yml` |
| Event broker | Task commands, reports, crawl results | `EVENT_BROKER_URL` (hosted service, see `docs/kafka`) |
| `JWT_SECRET` | Signs dashboard sessions | none — startup fails without it |

The event broker is not optional. The API refuses to start when the broker is
unreachable or the key is rejected, instead of accepting tasks that no agent can
receive.

## 1. Prepare the backing services

### PostgreSQL

Use a managed PostgreSQL instance (Neon, Aiven, Supabase, RDS, …). The API runs
its own migrations at startup inside a transaction-scoped advisory lock, so no
separate migration job is required.

- Prefer the **direct** connection string for a long-running service. Neon's
  `-pooler` endpoint also works: migrations use `pg_advisory_xact_lock`, which
  is safe behind transaction-mode poolers.
- Keep `?sslmode=require` when the provider requires TLS.

### Event broker

Use the hosted Rust Event Broker at `https://rust-event-broker.bot-keep.xyz`, or
a self-hosted instance. Ask the operator for a client API key with `publish` and
`consume` permissions on all four Luxray topics. The API creates the topics at
startup when they are missing.

The API and every execution agent that opts into `--transport kafka` must point
at the **same** broker and use a key that can see the same consumer groups.
Consumer groups are isolated per key, so do not split one deployment across
different keys.

## 2. Configure the Koyeb service

Create a **Web** service from the GitHub repository and choose the
**Dockerfile** builder.

| Setting | Value |
| --- | --- |
| Repository | `yashdeepsingh2006/Luxray` |
| Branch | `main` |
| Builder | Dockerfile |
| Work directory | `/` — **clear the `/apps/api` override** |
| Dockerfile location | `Dockerfile` |
| Instance type | Free (or larger) |
| Region | Pick the region closest to PostgreSQL and the event broker |

> The `/apps/api` work directory in the deployment form hides the workspace
> root, `pnpm-lock.yaml`, `packages/shared` and `packages/streaming`, so the
> image cannot build. Leave the work directory at the repository root.

### Exposed ports and health checks

The API uses two listeners on purpose: HTTP for the dashboard and a separate
WebSocket gateway for execution agents.

| Port | Public | Protocol | Route path | Health check |
| --- | --- | --- | --- | --- |
| `4000` | Yes | HTTP | `/` | HTTP `GET /` (expects 2xx) |
| `4001` | Yes | HTTP | `/v1/agent/socket` | TCP |

WebSocket upgrades travel over the HTTP route, so agents connect with `wss://`
on the normal Koyeb domain. Do not set the second port's health check to HTTP:
the gateway only answers WebSocket upgrades and will fail a plain HTTP probe.

Koyeb **strips the route path prefix** before forwarding. A request to
`/v1/agent/socket` therefore reaches the container as `/`, so set `WS_PATH=/`
on the API service. The public URL used by agents stays
`wss://<service>.koyeb.app/v1/agent/socket`; only the internal path changes.

## 3. Environment variables

Add these in the Koyeb **Environment variables and files** section. Values
marked “secret” should be stored as Koyeb secrets, not plaintext.

| Variable | Example / rule |
| --- | --- |
| `HTTP_PORT` | `4000` |
| `WS_HOST` | `0.0.0.0` (required in a container) |
| `WS_PORT` | `4001` |
| `WS_PATH` | `/` — Koyeb strips the `/v1/agent/socket` route prefix; the public agent URL is unchanged |
| `CORS_ORIGINS` | `https://your-dashboard.vercel.app` — comma-separated; `*` is rejected in production |
| `DATABASE_URL` | `postgres://user:password@host/db?sslmode=require` (secret) |
| `JWT_SECRET` | output of `openssl rand -base64 48` (secret, at least 32 bytes) |
| `JWT_TTL_SECONDS` | `3600` |
| `JWT_ISSUER` | `luxray-api` |
| `JWT_AUDIENCE` | `luxray-dashboard` |
| `EVENT_BROKER_URL` | `https://rust-event-broker.bot-keep.xyz` |
| `EVENT_BROKER_API_KEY` | client key with `publish` and `consume` on the Luxray topics (secret) |
| `EVENT_BROKER_CLIENT_ID` | `luxray-api` (use a distinct value per API instance) |
| `EVENT_BROKER_POLL_INTERVAL_MS` | `250` (optional) |
| `EVENT_BROKER_POLL_BATCH` | `100` (optional) |
| `EVENT_BROKER_ACK_TIMEOUT_MS` | `60000` (optional) |
| `ALLOW_REGISTRATION` | `true` for the first signup, then `false` if you want a closed instance |
| `REGISTRATION_LIMIT_PER_HOUR` | `10` |
| `ADMIN_EMAILS` | comma-separated platform administrator addresses |
| `MAX_AGENTS_PER_WORKSPACE` | `100` |
| `HEARTBEAT_TIMEOUT_MS` | `30000` |
| `TASK_LEASE_TTL_SECONDS` | `300` |

`NODE_ENV=production` is set by the image. In production, registration is
disabled unless `ALLOW_REGISTRATION=true` is set explicitly, and `CORS_ORIGINS`
must be provided without `*`.

## 4. Deploy and verify

1. Deploy the service and watch the build logs. The image builds
   `@luxray/shared`, `@luxray/streaming` and `@luxray/api` in order.
2. Watch the runtime logs for:
   - `Database schema is up to date.` or `Applied N migration(s).`
   - `Stream transport ready on ...`
   - `HTTP API listening on http://localhost:4000`
   - `Agent gateway listening on ws://0.0.0.0:4001/` (the public route is
     `/v1/agent/socket`; Koyeb strips that prefix before forwarding)
3. Verify the public HTTP endpoint:

   ```bash
   curl -i https://<service>.koyeb.app/
   # HTTP/1.1 200 OK
   # Hello World!
   ```

4. Create the first account through the dashboard (with
   `ALLOW_REGISTRATION=true`) or seed one:

   ```bash
   # From the Koyeb console, in /app/apps/api
   node dist/scripts/seed.js
   ```

   `SEED_EMAIL`, `SEED_PASSWORD` and `SEED_WORKSPACE_NAME` control the seed.
   If `SEED_PASSWORD` is omitted, a random password is printed once.

## 5. Point the dashboard and agents at the API

**Dashboard (Next.js, e.g. Vercel):**

```bash
NEXT_PUBLIC_API_URL=https://<service>.koyeb.app
```

Rebuild the dashboard after changing this value; `NEXT_PUBLIC_*` variables are
inlined at build time. Add the dashboard origin to `CORS_ORIGINS` on the API.

**Execution agent:**

```bash
LUXRAY_WS_URL=wss://<service>.koyeb.app/v1/agent/socket
```

No event-broker settings are needed on the device: task offers, reports and
crawl pages travel over the authenticated socket. The API still needs the event
broker (above) for its internal stream bridge and for agents that opt into
`--transport kafka`; those devices use the same `EVENT_BROKER_*` values the API
does.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Build fails with `ERR_PNPM_WORKSPACE_PKG_NOT_FOUND` or missing `pnpm-lock.yaml` | Work directory is `/apps/api`; clear it and build from the repository root. |
| `JWT_SECRET must be at least 32 bytes` | Generate one with `openssl rand -base64 48` and store it as a secret. |
| `CORS_ORIGINS is required in production` | Set the dashboard origin explicitly; `*` is refused. |
| Startup exits with a stream error | `EVENT_BROKER_URL` is wrong, `EVENT_BROKER_API_KEY` is missing/revoked, the key lacks topic permissions, or the broker is unreachable from Koyeb. |
| `Database migration failed` | `DATABASE_URL` is wrong, the database is suspended, or TLS is required but missing. |
| Dashboard calls fail with CORS errors | `CORS_ORIGINS` does not include the exact dashboard origin (scheme + host, no trailing slash). |
| Agents cannot connect | Port `4001` is not exposed, its route is not `/v1/agent/socket`, `WS_PATH` is not `/`, or `WS_HOST` is still `127.0.0.1`. |
| WebSocket health check fails | The second port is using an HTTP health check; switch it to TCP. |

Koyeb's free instance can scale to zero. The API and its WebSocket connections
keep it awake while in use, but expect a cold start after idle periods.
