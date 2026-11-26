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
| Kafka | Task commands, reports, crawl results | `localhost:9092` via `docker-compose.yml` |
| `JWT_SECRET` | Signs dashboard sessions | none — startup fails without it |

Kafka is not optional. The API refuses to start when the broker is unreachable
instead of accepting tasks that no agent can receive.

## 1. Prepare the backing services

### PostgreSQL

Use a managed PostgreSQL instance (Neon, Aiven, Supabase, RDS, …). The API runs
its own migrations at startup inside a transaction-scoped advisory lock, so no
separate migration job is required.

- Prefer the **direct** connection string for a long-running service. Neon's
  `-pooler` endpoint also works: migrations use `pg_advisory_xact_lock`, which
  is safe behind transaction-mode poolers.
- Keep `?sslmode=require` when the provider requires TLS.

### Kafka

Use a managed Kafka broker with SASL over TLS (Aiven, Redpanda Cloud, Upstash,
Confluent Cloud, …). The API creates its topics at startup when they are
missing. On a single-node broker set `KAFKA_REPLICATION_FACTOR=1`; on a
multi-node cluster use `2` or `3` if your provider requires it.

The API and every execution agent must point at the **same** broker.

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
| Region | Pick the region closest to PostgreSQL and Kafka |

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
| `KAFKA_BROKERS` | `host:port` (comma-separated for multiple brokers) |
| `KAFKA_SSL` | `true` |
| `KAFKA_SSL_CA` | Optional. PEM contents or a file path for a broker with a private CA. The image includes the repository's `ca.pem` (Aiven), which is auto-detected from `/app`. |
| `KAFKA_SASL_MECHANISM` | `scram-sha-512` (Aiven default; use `scram-sha-256` if your user was created for it) |
| `KAFKA_SASL_USERNAME` | broker username (secret) |
| `KAFKA_SASL_PASSWORD` | broker password (secret) |
| `KAFKA_CLIENT_ID` | `luxray-api` |
| `KAFKA_TOPIC_PARTITIONS` | `3` (default; only affects newly created topics) |
| `KAFKA_REPLICATION_FACTOR` | `1` for a single-node broker, higher for a cluster |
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
KAFKA_BROKERS=<same-broker-as-the-api>
KAFKA_SSL=true
KAFKA_SASL_MECHANISM=scram-sha-512
KAFKA_SASL_USERNAME=<broker-user>
KAFKA_SASL_PASSWORD=<broker-password>
```

The agent uses the socket only for the hello handshake, heartbeats and
revocation notices; task offers, reports and crawl pages travel over Kafka.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Build fails with `ERR_PNPM_WORKSPACE_PKG_NOT_FOUND` or missing `pnpm-lock.yaml` | Work directory is `/apps/api`; clear it and build from the repository root. |
| `JWT_SECRET must be at least 32 bytes` | Generate one with `openssl rand -base64 48` and store it as a secret. |
| `CORS_ORIGINS is required in production` | Set the dashboard origin explicitly; `*` is refused. |
| Startup hangs or exits with a Kafka error | `KAFKA_BROKERS`, TLS or SASL settings are wrong, or the broker is unreachable from Koyeb. |
| `Database migration failed` | `DATABASE_URL` is wrong, the database is suspended, or TLS is required but missing. |
| Dashboard calls fail with CORS errors | `CORS_ORIGINS` does not include the exact dashboard origin (scheme + host, no trailing slash). |
| Agents cannot connect | Port `4001` is not exposed, its route is not `/v1/agent/socket`, `WS_PATH` is not `/`, or `WS_HOST` is still `127.0.0.1`. |
| WebSocket health check fails | The second port is using an HTTP health check; switch it to TCP. |

Koyeb's free instance can scale to zero. The API and its WebSocket connections
keep it awake while in use, but expect a cold start after idle periods.
