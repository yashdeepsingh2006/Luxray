# Milestone 1 — Adversarial Audit Report

**Scope:** Agent Identity & Registration (`apps/api/src/modules/agents`, `packages/agent-cli`, dashboard surface)
**Date:** 2026-11-17
**Method:** source-level review + executable probes against the real classes
**Verdict:** **REJECTED** at audit time. Remediated and re-verified — see §10.

---

## 0. Verification status

| Item | Result |
|---|---|
| Existing test suite | 27 tests / 5 suites — **all pass** (`npx jest` in `apps/api`) |
| Defects confirmed by executable probe | 10 |
| Defects found by source review only | 6 |
| Independently verified by me | All findings below cite `file:line` and were read from source |

Per the project rule, agent-reported test counts are not treated as evidence of correctness. The existing suite passes while the system is critically insecure (see §2). That is the headline result.

---

## 1. Severity summary

| ID | Finding | Severity | Confirmed by |
|---|---|---|---|
| C-1 | Tenant authorization is a client-controlled header stub | **Critical** | probe A1–A3 |
| C-2 | Revocation is not durable; failed writes are swallowed | **Critical** | probe D1 |
| H-1 | Corrupt state is silently discarded and then overwritten | High | probe D2 |
| H-2 | No multi-instance safety (lost updates) | High | probe D3 |
| H-3 | API/CLI/dashboard port defaults are mutually inconsistent | High | source |
| H-4 | Registration input unvalidated + no rate limit | High | probe D4 |
| M-1 | `reconcileServerRestart()` is a no-op | Medium | probe C1 |
| M-2 | `recordHeartbeat()` has no connection fencing | Medium | probe B1 |
| M-3 | Credential rotation leaves stale `CONNECTED` + `activeConnectionId` | Medium | source |
| M-4 | Plaintext WS, no TLS/origin validation, token in hello frame | Medium | source |
| M-5 | `CORS origin: '*'` amplifies C-1 | Medium | source |
| M-6 | Interactive token prompt echoes the secret | Medium | source |
| L-1 | Unsalted linear token scan, non-constant-time pre-check | Low | source |
| L-2 | Concurrent `agent.hello` race | Low | source |
| L-3 | `userId` leaked in `AgentDevice` DTO; `keyPrefix` leaks 32 bits | Low | source |
| L-4 | No credential expiry / rotation policy / last-used tracking | Low | source |

---

## 2. Critical findings

### C-1 — Tenant authorization is a client-controlled header stub

**Files:** `apps/api/src/modules/agents/guards/tenant-auth.guard.ts:29,33-39,53-59,88,91-129`

The only authorization boundary in the entire API trusts headers the caller sets:

- `:29` identity = `x-user-id`
- `:97` role = `x-user-role` (defaults to `member`)
- `:99-108` membership = `x-user-workspaces`
- `:114-125` **when no membership header is present, the guard grants the caller the workspace ID taken from the URL path**, with the role from `x-user-role`
- `:88` any `Authorization: Bearer <anything>` is accepted and synthesized into a user id

**Confirmed impact (probes A1–A3):**

```
GET /v1/workspaces/ws_VICTIM/agents
x-user-id: total-stranger
  -> 200, lists victim's agents

DELETE /v1/workspaces/ws_VICTIM/agents/<id>
x-user-id: attacker
x-user-role: owner
  -> 200, revokes victim's agent

GET /v1/workspaces/ws_VICTIM/agents
Authorization: Bearer literally-anything
  -> 200
```

`x-user-role: owner` also satisfies the admin gate at `:53-59`, so the attacker gets register / rotate-credentials / revoke on **any** tenant's agent fleet. Because `:33` only requires the *presence* of a header, the system has no unauthenticated case — it has an unauthenticated-everything case.

**Root cause:** there is no user authentication subsystem in the repository. `apps/api/src` contains only `AppController` and `AgentsModule`; there is no JWT, passport, session store, users table, or membership lookup. The guard is a placeholder that was mistaken for an implementation.

**Why the existing test does not catch this:** `agents.controller.spec.ts:52-65` supplies `x-user-workspaces: ws_beta,ws_gamma` and asserts a 403. It never exercises the *absent-header* path at `:114-125`, which is exactly the exploitable branch. The test encodes the guard's own assumptions.

**Required fix:** cannot be patched inside this module. Needs (a) a real identity provider, (b) server-side workspace membership resolved from durable storage, (c) removal of every `x-user-*` trust path. Recommendation in §5.

---

### C-2 — Revocation is not durable and persistence failures are swallowed

**Files:** `apps/api/src/modules/agents/storage/file-agent.repository.ts:98-100`; `services/agents.service.ts:253-284, 106-111, 149-157`

`persist()` catches every error, logs it, and resolves:

```ts
} catch (err) {
  this.logger.error(`Failed to persist agents database: ...`);
}
```

Every mutation awaits `persist()` and then returns success. So `create`, `update`, and `revokeAgent` report success whether or not anything reached disk. `revokeAgent` mutates the in-memory map, so the running process rejects the token — but after a restart the file still holds `status: 'REGISTERED'` and the **revoked token authenticates again**.

**Confirmed (probe D1):** pointing the repository at an unwritable path, `create()` returned the entity successfully while `EPERM` only appeared in the log. A fresh repository instance found nothing.

**Impact:** revocation is the security control the whole milestone is built on. A revocation that silently fails to persist is a credential-bypass after restart. The same swallow makes registration loss silent.

---

## 3. High findings

### H-1 — Corrupt state is silently discarded, then overwritten

**File:** `file-agent.repository.ts:20-62`

If `JSON.parse` throws, the error is logged and `isLoaded` is set to `true` with an empty map. The repository then behaves as a working empty store, and the next mutation writes an empty/near-empty array over both `agents.json` and `agents.json.bak`.

**Confirmed (probe D2):** a file containing `{ this is not json` yielded an empty repository with no error to the caller; the next `create()` overwrote it, destroying the original bytes.

**Also:** the "backup" at `:94-95` is written with the *same* serialized content as the primary, immediately before `rename`. It is never a previous known-good generation. It cannot protect against a valid-but-wrong write (e.g. the empty-map write above).

### H-2 — No multi-instance safety

**File:** `file-agent.repository.ts:14,64-104`

`writeLock` is a per-process promise chain. Each instance holds an in-memory snapshot and rewrites the entire file. Two replicas that loaded at boot will overwrite each other.

**Confirmed (probe D3):** replica A writes `from_a`, replica B (loaded earlier) writes `from_b`, final file contains only `from_b`.

Relevant to the documented deployment requirement ("can multiple API instances safely share the file?"). Answer: no.

### H-3 — Port defaults are mutually inconsistent; the product does not run as shipped

| Component | Default | File |
|---|---|---|
| API HTTP + WS (same server) | `PORT ?? 3001` | `apps/api/src/main.ts:9-14` |
| CLI `register` API URL | `http://localhost:3000` | `packages/agent-cli/src/bin/luxray-agent.ts:117` |
| CLI WS URL | `ws://127.0.0.1:3001/...` | `luxray-agent.ts:118,218` |
| CLI vault env default API | `http://localhost:3000` | `packages/agent-cli/src/vault/credential-vault.ts:94` |
| Dashboard API URL | `http://localhost:3000` | `apps/web/src/hooks/useAgents.ts:14` |

With defaults the CLI registers against `:3000` where nothing listens. Setting `PORT=3000` moves the WS gateway there too, breaking the CLI's `:3001` WS default. There is no configuration in which all three agree, and there are no `.env` files in the repo.

Additionally, the docs describe a *separate* WebSocket server on 3001. What exists is a `WebSocketServer` attached to the same HTTP server (`main.ts:9-11`, `agents-websocket.server.ts:79-87`). The separate-port `listen()` method at `:92-110` exists only for tests.

### H-4 — Registration input unvalidated; no rate limit

**File:** `agents.service.ts:71-106`

- `:75` only checks truthiness of `workspaceId`/`name`
- `:87` `dto.name.trim()` throws on a non-string → 500 (probe D4)
- no length cap on `name`; `metadata` (`:95`) is persisted verbatim with no size/shape bound
- no `ValidationPipe` or DTO class anywhere in the app
- no limit on registrations per workspace → unbounded file growth, each entry with a persisted credential hash

---

## 4. Medium / low findings

**M-1 — `reconcileServerRestart()` is a no-op** (`agents.service.ts:58-65`). It logs a line inside a `try` and does nothing. Probe C1: an agent persisted as `CONNECTED` with `activeConnectionId: 'conn_1'` is still `CONNECTED` after reconciliation. The only mitigation is `AgentEntity.getDerivedStatus()` (`agent.entity.ts:77-90`), which derives `DISCONNECTED` for *reads* after a 30 s heartbeat window; the stored row remains wrong, and `activeConnectionId` stays set indefinitely.

**M-2 — `recordHeartbeat()` has no fencing** (`agents.service.ts:162-178`). It takes no `connectionId` and unconditionally sets `CONNECTED` (`:173-175`). Probe B1: after connection 2 was recorded and disconnected, a fencing-less heartbeat flipped the status back to `CONNECTED` with no live socket. Exploitability is currently limited because the only caller pre-validates against its in-memory map (`agents-websocket.server.ts:294-299`), but the invariant lives in the wrong layer and will break the moment a second caller appears.

**M-3 — Rotation leaves stale connection state** (`agents-websocket.server.ts:360-378`). It closes the socket and deletes the map entry, but never calls `recordDisconnection`, so `status` stays `CONNECTED` and `activeConnectionId` stays set until the gateway's read-time derivation hides it.

**M-4 — No transport security.** `main.ts` never terminates TLS; the gateway accepts any origin (no `Origin`/`verifyClient` check in `:80-84`); the token travels in the `agent.hello` JSON frame (`agent-client.ts:169-180`). Over `ws://` that is plaintext. The documented target is `wss://` behind a reverse proxy — nothing enforces or documents that the deployment must provide it.

**M-5 — `app.enableCors({ origin: '*' })`** (`main.ts:7`). Combined with C-1, any web page in a victim's browser can enumerate and revoke their agents with a single `fetch`.

**M-6 — Interactive token prompt echoes the secret.** `luxray-agent.ts:207-209` uses `rl.question('Enter Secret Agent Token: ')`, which echoes to the terminal and to scrollback. The `--token` argv path is at least warned about (`:190-196`) and `--token-stdin` exists, but the default interactive path leaks.

**L-1** `findByTokenHash` (`file-agent.repository.ts:128-136`) is a linear scan with `===` compare; the timing-safe comparison in `agent-crypto.service.ts:67-81` happens *after* a non-constant-time lookup. Acceptance of a 256-bit random token with unsalted SHA-256 is otherwise correct per the docs.

**L-2** `ws.on('message')` is async and the unauthenticated gate at `:168` is checked before `authenticatedAgentId` is assigned, so two `agent.hello` frames sent back-to-back can both pass the gate. Result is connection churn (second replaces first), not a privilege escalation.

**L-3** `AgentEntity.toDto()` includes `userId` (`agent.entity.ts:105`), exposing the registering user id to any workspace member; `keyPrefix` (`agent-crypto.service.ts:26`) exposes 32 bits of the token in the dashboard.

**L-4** No credential expiry, rotation cadence, or `lastUsedAt`. Rotation is user-initiated only.

---

## 5. What is actually correct

Worth preserving — these are implemented properly:

- Token generation: 256-bit CSPRNG, prefixed, format-validated (`agent-crypto.service.ts:22-51`)
- Timing-safe hash comparison (`:67-81`)
- Revoked agents rejected at authentication (`agents.service.ts:128-130`)
- WebSocket: pre-auth message rejection, 10 s handshake timeout, 64 KB payload cap, sliding-window rate limit (`agents-websocket.server.ts:134-156, 168-172`)
- Duplicate-connection fencing via `connectionId` on close (`:321-334`, verified by the existing duplicate test)
- Instant revocation/rotation push to live sockets (`:336-378`)
- Token never returned by any read endpoint; DTO excludes the hash
- Dashboard correctly treats the token as show-once (`AgentManagementSection.tsx`)
- CLI `--token-stdin`, ACL application on save, `0600` on POSIX

---

## 6. Decisions required before any fix

The three blocking issues are architectural, not code-level. Choosing wrong here costs a milestone.

**D1 — Identity.** There is no auth system to plug into. Options:
  - (a) Build a minimal JWT + users/workspaces schema now, as part of M1 closure.
  - (b) Keep the header stub but hard-gate it behind `NODE_ENV !== 'production'` and block M1 approval until a real identity provider lands.
  Recommendation: **(a)**. M2 introduces Postgres anyway, and every downstream milestone needs a trustworthy caller identity. A dev-only stub that later has to be ripped out is the more expensive path.

**D2 — Persistence.** Options:
  - (a) Harden the JSON repository (propagate write errors, fsync, fail-closed on corrupt read, add a cross-process lock), knowing it is throwaway.
  - (b) Move agents to Postgres now, in the same change that adds tasks.
  Recommendation: **(b)**. The docs already mandate Postgres as the source of truth and forbid treating a queue/file as the record. Hardening a store scheduled for deletion is wasted work. `FileAgentRepository` should be deleted, not patched.

**D3 — Deployment topology.** One port or two? Decide and make all defaults derive from one config. Recommendation: **one HTTP server, WS upgraded on a path**, which is what the code already does; delete the misleading separate-port claim from `local-exploration-agent-architecture.md`.

---

## 7. Proposed fix order (post-decision)

1. Delete the `x-user-*` trust paths; introduce caller identity verified server-side (D1).
2. Replace `FileAgentRepository` with a Postgres-backed repository; make writes awaited and failures propagated (D2, C-2, H-1, H-2).
3. Implement `reconcileServerRestart()` against real rows (M-1).
4. Add `connectionId` to `recordHeartbeat`, and clear state on rotation (M-2, M-3).
5. Add request validation (`ValidationPipe` + DTOs) and registration rate limits (H-4).
6. Unify port configuration; document that TLS is terminated in front of the gateway (H-3, M-4).
7. Replace the interactive token prompt with masked input (M-6).
8. Add the regression suite described in §8.

---

## 8. Tests that must exist before re-approval

None of these exist today:

- Request with no `x-user-workspaces` header must **not** grant the URL's workspace (the C-1 regression).
- `Authorization: Bearer <junk>` must be rejected.
- A write failure must cause the mutation to reject, and revocation must survive a restart.
- Corrupt `agents.json` must fail startup rather than silently emptying state.
- Two repository instances must not lose writes.
- Heartbeat from a superseded connection must not resurrect `CONNECTED`.
- Restart reconciliation must clear `CONNECTED`/`activeConnectionId`.
- Rotation must leave the agent `DISCONNECTED` with no active connection id.
- Malformed `agent.hello` (wrong types, missing fields, oversized) must be rejected without a 500.
- Handshake timeout and rate-limit termination.

---

## 9. Out-of-scope confirmations

No crawling, Playwright, queues, task management, or LLM integration was performed. No existing work was reverted, staged, or committed. The uncommitted M1 tree was inspected read-only apart from a temporary probe suite and this report.

---

## 10. Remediation status (post-decision)

**Decisions taken:** D1 = build a minimal JWT + users/workspaces identity system now; D2 = move agents to PostgreSQL and delete the JSON repository; D3 = keep the WebSocket gateway on its own listener/port, as the architecture docs describe (this supersedes the §6 recommendation of a single port).

### 10.1 Finding-by-finding status

| ID | Status | Change and evidence |
|---|---|---|
| C-1 | **Fixed** | `x-user-*` trust paths deleted with `tenant-auth.guard.ts`. New `identity/workspace-access.guard.ts` verifies a fixed-algorithm HS256 JWT and resolves membership from PostgreSQL on every request. Roles: owner > admin > member > viewer. E2E: no token 401, junk bearer 401, legacy headers 401, foreign-workspace token 403, viewer register 403. |
| C-2 | **Fixed** | `FileAgentRepository` deleted. Mutations run against PostgreSQL and are awaited; failures reject. Verified: revoke via HTTP, kill the API, restart, re-list — the agent is still `REVOKED` with `revokedAt` preserved. |
| H-1 | **Fixed** | The failure mode ceased to exist with the file store. Schema is applied by versioned migrations under an advisory lock; a migration failure aborts startup. |
| H-2 | **Fixed** | Connection state is fenced in SQL: `markConnected` increments a generation; `touchHeartbeat`/`markDisconnected` require the active `connection_id`. Integration test uses two independent pools and observes each other's writes. |
| H-3 | **Fixed** | One validated config (`config/app-config.ts`): HTTP 4000, WS 4001, path `/v1/agent/socket`, no identical ports. Port 3000 is reserved for the Next.js dashboard, so the two processes can run together. CLI, dashboard, `.env.example`, and `docker-compose.yml` agree. |
| H-4 | **Fixed** | `class-validator` DTOs + global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`). Bounded name/platform/arch/version, 4 KB metadata cap, per-workspace agent cap. E2E: `name: 123` -> 400, unknown body property -> 400. |
| M-1 | **Fixed** | `reconcileConnectedStates()` clears `CONNECTED`/`active_connection_id` at boot, preserving `REVOKED`. Unit + integration tests. |
| M-2 | **Fixed** | `recordHeartbeat(agentId, connectionId)` is fenced; a heartbeat from a superseded connection is rejected. Unit + integration tests. |
| M-3 | **Fixed** | `rotateToken` atomically replaces the hash, clears the live binding, and sets `DISCONNECTED`; the gateway closes the socket. Unit + integration tests. |
| M-4 | **Partial** | The gateway now runs on its own port with an origin allow-list (`verifyClient`). The token still travels in the `agent.hello` frame; production must terminate TLS in front of the gateway. Not solved in code. |
| M-5 | **Fixed** | CORS origins come from config; `*` is rejected in production. |
| M-6 | **Fixed** | `readSecret()` disables echo for the account password and the agent token. |
| L-1 | **Fixed** | `token_hash` is uniquely indexed and looked up by index; timing-safe comparison retained. Unsalted SHA-256 remains appropriate for a 256-bit random secret. |
| L-2 | **Fixed** | `handshakeInFlight` prevents two `agent.hello` frames from racing. |
| L-3 | **Open** | `userId` is still returned in `AgentDevice`; `keyPrefix` still publishes 32 bits. Low impact inside a workspace; deferred. |
| L-4 | **Open** | No credential expiry, rotation cadence, or `lastUsedAt`. Deferred. |

### 10.2 Verification actually executed

| Check | Result |
|---|---|
| `npx tsc --noEmit` (apps/api) | pass |
| `npx jest` (apps/api, no database) | 7 suites, **66 tests pass**; integration suite skipped by gate |
| `npx jest` with `TEST_DATABASE_URL` | +1 suite, **14 PostgreSQL integration tests pass**; the suite refuses to run if `TEST_DATABASE_URL` equals `DATABASE_URL` |
| `pnpm --filter @luxray/agent-cli build` + `test` | build pass, **12 tests pass** (incl. 6 new API-client tests) |
| `npx tsc --noEmit` (apps/web) | pass |
| `pnpm --filter @luxray/web build` | pass — static prerender of `/` succeeds |
| `pnpm --filter @luxray/api build` | pass |
| Postgres 16 + live API | **27/27 end-to-end checks pass** (auth, tenancy, validation, WS handshake, heartbeat, revocation push, reconnect denial, role gates) |
| Restart durability | revocation survived an API restart; startup reconciliation ran |
| Boot from `.env` only | API starts, migrates, and serves all three seeded accounts with **zero exported variables** |

> Build note: `next build` fails during prerender (`Cannot read properties of null (reading 'useContext')`) if the shell exports a non-standard `NODE_ENV` such as `development`. That is the documented Next.js hazard, not a defect in this code: with `NODE_ENV` unset (or `production`) the build completes and `/` prerenders as static content. Do not export `NODE_ENV=development` in a shell used for production builds.

### 10.3 New gaps identified during remediation

These were not in the original audit because the subsystem did not exist.

1. **No login rate limiting.** `/v1/auth/login` uses a memory-hard hash and burns comparable CPU for unknown accounts, but there is no attempt counter or IP throttle. Add before exposing the API publicly.
2. **JWTs cannot be revoked before expiry.** Logout is client-side. If immediate session termination is required, add a session table or a per-user token version.
3. **Dashboard stores the access token in `sessionStorage`.** It dies with the tab but is XSS-readable. The documented Next.js pattern is a server-set HttpOnly cookie via a route handler; that is the next dashboard task.
4. **No account/workspace provisioning API or UI.** `pnpm db:seed` creates users and memberships; everything else is SQL.
5. **Multi-replica gateway revocation is eventually consistent.** A revocation handled by replica A closes the socket it owns; a socket on replica B is rejected at its next heartbeat (`touchHeartbeat` requires `status <> 'REVOKED'`), i.e. within one heartbeat interval rather than instantly.
6. **The WebSocket listener defaults to `127.0.0.1`.** Set `WS_HOST=0.0.0.0` to accept agents from other machines; keep it loopback when a TLS proxy runs on the same host.

### 10.5 Setup defects found while verifying the documented path

These were found by following the README as a new user would, not by reading code.

| Defect | Impact | Fix |
|---|---|---|
| `.env` was documented but never loaded (no `dotenv`, no loader) | Every documented command failed with "DATABASE_URL is required" unless the caller exported each variable by hand | `config/load-env.ts` parses `.env` with `util.parseEnv`, searches `cwd` then the repository root, honours `LUXRAY_ENV_FILE`, and never overrides real environment variables. 7 tests, including UTF-8 BOM handling (PowerShell and Notepad write one) |
| API defaulted to port 3000, which is the Next.js dashboard's port | `pnpm start:dev` and `pnpm dev` could not run at the same time; the API died with `EADDRINUSE` | API moved to **4000** (HTTP) and **4001** (WS); dashboard keeps 3000 |
| Integration suite truncated whatever `DATABASE_URL` pointed at | Running tests against a dev or staging database deleted its users, workspaces, and agents | Suite now requires `TEST_DATABASE_URL` and throws if it equals `DATABASE_URL`; a separate `luxray_test` database is used |
| `.env.example` shipped `NODE_ENV=development` | Reproduced a `next build` prerender crash (`reading 'useContext'`) for anyone who copied it | Line removed, with a comment explaining why |
| No documented way to create an account | The dashboard and CLI had no usable credentials on a fresh instance | README "Creating accounts" section covering the two seed paths and role meanings |

### 10.4 Files added / removed

Added: `config/`, `database/` (service + migrations), `modules/identity/` (domain, repositories, JWT, password, auth, guard, decorators, controller), `modules/agents/storage/postgres-agent.repository.ts`, `modules/agents/dto/register-agent.dto.ts`, `src/scripts/{migrate,seed}.ts`, `src/test-support/`, `packages/agent-cli/src/client/luxray-api-client.ts`, `apps/web/src/lib/dashboard-session.ts`, `apps/web/src/components/luxray/AgentSignInCard.tsx`, `docker-compose.yml`, `.env.example`.

Removed: `modules/agents/guards/tenant-auth.guard.ts`, `modules/agents/storage/file-agent.repository.ts`, its spec, and the `x-user-*` calls in the CLI and dashboard.

Out of scope and untouched: crawling, Playwright execution, task queues, task management, LLM integration.
