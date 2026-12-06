# HTTP API Reference (`/v1`)

The Rust Event Broker exposes unauthenticated liveness/readiness probes plus bearer-authenticated client and admin JSON endpoints over HTTP/1.1. It also serves a dependency-free admin UI at `/admin` for API-key lifecycle operations.

## Authentication & Authorization

### Public Endpoints
- `GET /health` — No authentication required.
- `GET /ready` — No authentication required.

### Client Routes (`/v1/topics*`, `/v1/consumer-groups*`)
All topic, event, and consumer-group endpoints require a client API key in the `Authorization` header:

```text
Authorization: Bearer <API_KEY>
```

- Missing, malformed, or unknown tokens return `401 Unauthorized` (`"code": "unauthorized"`) with header `WWW-Authenticate: Bearer`.
- Expired keys return `401 Unauthorized` (`"code": "api_key_expired"`) with `WWW-Authenticate: Bearer`.
- Revoked keys return `401 Unauthorized` (`"code": "api_key_revoked"`) with `WWW-Authenticate: Bearer`. Revocation takes effect immediately via `BrokerCore`'s in-memory auth cache.
- Passing `BROKER_ADMIN_TOKEN` to a client route returns `401 Unauthorized`.
- Missing scope/action permission returns `403 Forbidden` (`"code": "forbidden"`). Authorization checks run before topic existence checks on single-topic endpoints.

#### Permission Scopes
Permissions use the format `topic:<topic>:<action>` where `<topic>` is a valid topic name or `*`, and `<action>` is `publish` or `consume`:
- `POST /v1/topics` — requires `publish` on the requested topic (or `topic:*:publish`).
- `GET /v1/topics` — requires any valid active API key; returns only topics matching at least one `publish` or `consume` permission on that key.
- `GET /v1/topics/{topic}` — requires `publish` or `consume` on `{topic}` (or `*`).
- `POST /v1/topics/{topic}/events` — requires `publish` on `{topic}` (or `*`).
- `GET /v1/topics/{topic}/events` — requires `consume` on `{topic}` (or `*`).
- `GET /v1/topics/{topic}/events/stream` — requires `consume` on `{topic}` (or `*`); `verify_session_auth` is re-checked before each replay batch and live event.
- All `/v1/consumer-groups*` routes — creation and every subsequent operation require `consume` on the group's bound topic (or `*`). Groups are owned by the authenticated key ID; another key receives `404 consumer_group_not_found` even when it uses the same group name.

### Admin Routes (`/v1/admin/*`)
Admin API-key lifecycle endpoints require the configured `BROKER_ADMIN_TOKEN` (minimum 16 bytes, compared in constant time via BLAKE3 digests):

```text
Authorization: Bearer <ADMIN_TOKEN>
```

- If `BROKER_ADMIN_TOKEN` is unset, all `/v1/admin/*` endpoints fail closed with `503 Service Unavailable` (`"code": "admin_disabled"`). Client routes remain active and still require valid API keys.
- Missing, malformed, wrong tokens, or client API keys on admin routes return `401 Unauthorized` (`"code": "admin_unauthorized"`) with `WWW-Authenticate: Bearer`.
- All `/v1/admin/*` responses include `Cache-Control: no-store`, including the one-time key creation response and error responses.

### Secret Handling
- Plaintext API keys (`eb_live_<64 hex chars>`) are generated from OS randomness and returned **only once** in the `201 Created` response from `POST /v1/admin/api-keys`.
- Only the BLAKE3 hex digest (`key_hash`) and 12-character `key_prefix` are stored in SQLite (`api_keys`). Plaintext secrets and hashes are omitted from logs, errors, `Debug` output, and `GET /v1/admin/api-keys`.
- Consumer session tokens (`eb_cons_<64 hex chars>`) are generated from OS randomness, stored in memory only as BLAKE3 hashes, and returned **only once** in the join response. They are never included in group list/info/offset responses, logs, errors, or `Debug` output. `poll`, `ack`, and `leave` compare them in constant time.

### Admin Web UI
`GET /admin` serves an embedded, dependency-free page for these admin endpoints. Open it in a browser and enter the configured `BROKER_ADMIN_TOKEN`; the page keeps the token in the tab's `sessionStorage` under `broker.admin.token`, clears the input after connecting, and sends it only as `Authorization: Bearer` to `/v1/admin/*`. The page supports listing/searching/filtering keys, creating keys with topic/action permission rows and an optional expiry, displaying the one-time plaintext secret, and revoking keys. The embedded assets never contain the configured token or any API-key secret, and are served with `Cache-Control: no-store`, a restrictive CSP (`default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `X-Frame-Options: DENY`.

---

## Endpoints

### Health & Readiness
- `GET /health` -> `200 OK`
- `GET /ready` -> `200 OK` (`{"ready": true, "status": "ready", ...}`) when serving traffic and storage is healthy, or `503 Service Unavailable` otherwise.

### Admin UI Assets
- `GET /admin`, `GET /admin/` -> `200 OK` (`text/html; charset=utf-8`): embedded API-key management page.
- `GET /admin/app.js` -> `200 OK` (`text/javascript; charset=utf-8`): page behavior.
- `GET /admin/styles.css` -> `200 OK` (`text/css; charset=utf-8`): page styles.
- These static assets require no authentication and contain no secrets; the page authenticates each admin API call with the bearer token. See [Admin Web UI](#admin-web-ui).

### Topics & Events

#### Create Topic
- `POST /v1/topics`
- Request limit: `BROKER_MAX_MESSAGE_BYTES + 4096` bytes
- Body: `{"name": "orders"}`
- Response `201 Created`: `TopicInfo` (`name`, `created_at`, `log_start_offset`, `event_count`, `next_offset`, `latest_offset`, `size_bytes`)
- Errors: `400 invalid_topic_name`, `400 bad_request`, `401 unauthorized|api_key_expired|api_key_revoked`, `403 forbidden`, `409 topic_already_exists`

#### List Topics
- `GET /v1/topics`
- Response `200 OK`: `{"topics": [TopicInfo, ...]}` filtered to topics the authenticated key can access.

#### Inspect Topic
- `GET /v1/topics/{topic}`
- Response `200 OK`: `TopicInfo`:
  ```json
  {
    "name": "orders",
    "created_at": "2026-12-03T12:00:00.000Z",
    "log_start_offset": 0,
    "event_count": 1200,
    "next_offset": 1200,
    "latest_offset": 1199,
    "size_bytes": 524288
  }
  ```
  `log_start_offset` is the first offset still retained (it advances when retention deletes old segments). `event_count` counts only retained events (`next_offset - log_start_offset`). `next_offset` continues to advance even if retention trims the entire log; `latest_offset` is `next_offset - 1` when at least one event is retained, otherwise `null`. `size_bytes` is the sum of retained `.log` segment lengths.
- Errors: `400 invalid_topic_name`, `401 ...`, `403 forbidden`, `404 topic_not_found`

#### Publish Event
- `POST /v1/topics/{topic}/events`
- Body:
  ```json
  {
    "event_id": "evt_100",
    "payload": {"order_id": "ORD-1"},
    "metadata": {"source": "api"}
  }
  ```
  (`event_id` and `metadata` are optional; `payload` cannot be `null`.)
- Response `201 Created`: canonical `Event` (`event_id`, `topic`, `offset`, `timestamp`, `payload`, `metadata`)
- Errors: `400 bad_request`, `400 invalid_topic_name`, `400 invalid_payload`, `401 ...`, `403 forbidden`, `404 topic_not_found`, `413 message_too_large`

#### Read Events (Bounded Paging)
- `GET /v1/topics/{topic}/events?from_offset=<u64>&limit=<usize>`
- Query parameters:
  - `from_offset` (optional `u64`, default `0`)
  - `limit` (optional `usize`, default `BROKER_DEFAULT_READ_LIMIT` clamped to `BROKER_MAX_READ_LIMIT`; broker defaults: default `100`, max `1000`)
- Response `200 OK`:
  ```json
  {
    "events": [],
    "next_offset": 0,
    "has_more": false
  }
  ```
- Validation & Errors:
  - `limit == 0` or `limit > BROKER_MAX_READ_LIMIT` -> `400 Bad Request` (`"code": "invalid_limit"`)
  - Non-numeric query parameters -> `400 Bad Request` (`"code": "bad_request"`)
  - `from_offset` below `TopicInfo.log_start_offset` is clamped up to `log_start_offset`; deleted events are never returned.
  - Reading at or beyond the topic tail returns `200 OK` with `"events": []`, `"next_offset": from_offset`, `"has_more": false`.
  - Other errors: `400 invalid_topic_name`, `401 ...`, `403 forbidden`, `404 topic_not_found`

#### Stream Events (Server-Sent Events)
- `GET /v1/topics/{topic}/events/stream?from_offset=<u64>&subscriber=<id>`
- Requires `Authorization: Bearer <API_KEY>` with `consume` scope (query-string API keys are **never** accepted).
- Response headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `X-Accel-Buffering: no`.
- Query & header precedence:
  1. `Last-Event-ID: <u64>` HTTP header (if present): resumes at `<u64> + 1`, taking precedence over `from_offset` and any persisted `subscriber` cursor.
  2. `from_offset=<u64>` query parameter (if present): starts replay at `from_offset`.
  3. Persisted cursor for `(api_key_id, topic, subscriber)` (if `subscriber` is provided and no explicit override was given), defaulting to `0`.
  4. `0` if none of the above are provided.
- Validation (checked before `200 text/event-stream` starts):
  - `subscriber` must be 1–128 bytes of ASCII letters, digits, `.`, `_`, or `-`, with no `..` path traversal (`400 invalid_subscriber_id`).
  - Invalid/empty/non-integer `Last-Event-ID` or `from_offset` -> `400 bad_request`.
  - Resolved starting offset `> topic.next_offset` -> `400 offset_out_of_range` including `"requested"` and `"next_offset"` in `"error"` (`start_offset == topic.next_offset` is valid for live-tail streaming).
  - A resolved starting offset below `topic.log_start_offset` (including a persisted `subscriber` cursor or `Last-Event-ID`) is clamped up to `log_start_offset`; trimmed events are not replayed.
- Event & keepalive frames:
  ```text
  id: 42
  event: event
  data: {"event_id":"evt_...","topic":"orders","offset":42,"timestamp":"...","payload":{...}}

  : keepalive

  ```
  - Historical events are replayed in bounded pages (`BROKER_STREAM_BATCH_SIZE`) after subscribing to the topic's live broadcast hub, then live events continue in strict ascending offset order with exact per-connection deduplication.
  - Keepalive comments (`: keepalive`) are emitted every `BROKER_SSE_KEEPALIVE_SECS`.
- Mid-stream error & termination behavior:
  - Slow client lag (`RecvError::Lagged` beyond `BROKER_SUBSCRIPTION_BUFFER`): emits `event: error` with `{"code":"lagged","message":"..."}` and closes the stream cleanly rather than silently skipping events.
  - Key revocation or expiration during the stream: emits `event: error` with `"api_key_revoked"` or `"api_key_expired"` and closes the stream.
- Delivery & cursor semantics:
  - Delivery is **at-least-once**. When `subscriber` is supplied, the broker persists monotonic cursors (`MAX(existing, offset + 1)`) every `BROKER_CURSOR_FLUSH_EVERY` delivered events and on clean stream exit/disconnect. An abrupt crash/disconnect may leave the stored cursor up to `BROKER_CURSOR_FLUSH_EVERY` events behind; `Last-Event-ID` / `from_offset` reconnect provides exact offset resume without skipping events. Consumers should remain idempotent by `(topic, offset)` or `event_id`.

### Consumer Groups

Consumer groups provide pull-based work sharing over one topic. A group is owned by the authenticated API key and is invisible to other keys. Phase 7 does not add a group-mode SSE or TCP push stream: clients `join`, `poll` small batches, `ack` processed offsets, and `leave`.

Delivery is **at-least-once**. Each event is leased to at most one member at a time, but it can be redelivered after lease expiry, `leave`, rejoin/replacement of a `consumer_id`, session expiry, or broker restart. Consumers must deduplicate by `(topic, offset)` or `event_id`.

All group routes use the standard structured error envelope below.

#### Create Group
- `POST /v1/consumer-groups`
- Body limit: `64 KiB`
- Body:
  ```json
  {
    "name": "order-processors",
    "topic": "orders",
    "start_offset": 0,
    "ack_timeout_ms": 30000
  }
  ```
  (`start_offset` and `ack_timeout_ms` are optional. `start_offset` defaults to the topic's `log_start_offset` (not `0`) and must be `<= topic.next_offset`; an explicit value below `log_start_offset` is rejected with `400 offset_out_of_range`. `ack_timeout_ms` defaults to `BROKER_GROUP_ACK_TIMEOUT_MS` and must be `100..=3600000`.)
- Response `201 Created`:
  ```json
  {
    "name": "order-processors",
    "topic": "orders",
    "ack_timeout_ms": 30000,
    "committed_offset": 0,
    "created_at": "2026-12-03T12:00:00.000Z",
    "updated_at": "2026-12-03T12:00:00.000Z"
  }
  ```
- Errors: `400 invalid_consumer_group_name`, `400 invalid_topic_name`, `400 invalid_ack_timeout`, `400 offset_out_of_range` (includes `requested` and `next_offset`), `400 bad_request`, `401 ...`, `403 forbidden`, `404 topic_not_found`, `409 consumer_group_exists`

#### List Groups
- `GET /v1/consumer-groups`
- Response `200 OK`: `{"consumer_groups": [ConsumerGroupSummary, ...]}` sorted by name and filtered to groups owned by the authenticated key. Summary fields: `name`, `topic`, `ack_timeout_ms`, `committed_offset`, `members`, `in_flight`, `created_at`, `updated_at`. No session tokens or hashes are returned.

#### Inspect Group
- `GET /v1/consumer-groups/{group}`
- Response `200 OK`:
  ```json
  {
    "name": "order-processors",
    "topic": "orders",
    "ack_timeout_ms": 30000,
    "committed_offset": 2,
    "next_assign_offset": 10,
    "topic_next_offset": 12,
    "lag": 10,
    "members": [
      {
        "consumer_id": "worker-1",
        "joined_at": "2026-12-03T12:01:00.000Z",
        "last_seen_at": "2026-12-03T12:01:05.000Z",
        "in_flight": 3
      }
    ],
    "in_flight": 3,
    "acked_out_of_order": 1,
    "created_at": "...",
    "updated_at": "..."
  }
  ```
  Members are sorted by `consumer_id`. Session tokens and hashes are never exposed.
- Errors: `400 invalid_consumer_group_name`, `401 ...`, `403 forbidden`, `404 consumer_group_not_found`

#### Read Committed Offset
- `GET /v1/consumer-groups/{group}/offset`
- Response `200 OK`: `{"group", "topic", "committed_offset", "topic_next_offset", "lag", "members", "in_flight"}`
- Errors: same as group info.

#### Join / Rejoin
- `POST /v1/consumer-groups/{group}/join`
- Body: `{"consumer_id": "worker-1"}` (`consumer_id` optional; generated as `consumer_<32 hex>` when omitted)
- Response `201 Created`:
  ```json
  {
    "group": "order-processors",
    "topic": "orders",
    "consumer_id": "worker-1",
    "session_token": "eb_cons_<64 hex>",
    "ack_timeout_ms": 30000,
    "committed_offset": 2,
    "topic_next_offset": 12,
    "members": 1,
    "joined_at": "2026-12-03T12:01:00.000Z"
  }
  ```
  `session_token` is returned only here. Rejoining with the same active `consumer_id` invalidates the previous token and releases its in-flight offsets for redelivery.
- Errors: `400 invalid_consumer_id`, `400 invalid_consumer_group_name`, `401 ...`, `403 forbidden`, `404 consumer_group_not_found`, `409 consumer_group_capacity`

#### Poll (Lease Events)
- `POST /v1/consumer-groups/{group}/poll`
- Body:
  ```json
  {
    "consumer_id": "worker-1",
    "session_token": "eb_cons_<64 hex>",
    "max_events": 10
  }
  ```
  (`max_events` optional; defaults to and is capped by `BROKER_GROUP_MAX_BATCH`.)
- Response `200 OK`:
  ```json
  {
    "consumer_id": "worker-1",
    "group": "order-processors",
    "topic": "orders",
    "events": [ ...Event... ],
    "ack_timeout_ms": 30000,
    "committed_offset": 2,
    "topic_next_offset": 12,
    "lag": 10
  }
  ```
  An empty `events` array means no events are currently assignable (tail reached, or the bounded uncommitted window is full). Redelivery candidates are returned before new offsets. Assigned events carry a lease of `ack_timeout_ms`; unacked leases return to the redelivery pool after expiry.
- Retention interaction: if the group's persisted `committed_offset` is below the topic's `log_start_offset`, the poll fast-forwards it to `log_start_offset`, discards out-of-order acks and leases below that offset, and persists the new committed offset monotonically before scanning. Trimmed events are skipped without an error.
- Poll responses are bounded by event count and serialized bytes (`BROKER_GROUP_MAX_BATCH_BYTES`, default 2 MiB). If the first candidate alone exceeds the byte budget, the request fails with `413 event_too_large_for_batch` and assigns nothing; later events that do not fit are left unassigned for a later poll.
- Errors: `400 invalid_consumer_id`, `400 invalid_limit`, `400 invalid_consumer_group_name`, `401 consumer_session_invalid`, `401 ...`, `403 forbidden`, `404 consumer_group_not_found`, `413 event_too_large_for_batch`

#### Ack
- `POST /v1/consumer-groups/{group}/ack`
- Body:
  ```json
  {
    "consumer_id": "worker-1",
    "session_token": "eb_cons_<64 hex>",
    "offsets": [2, 3, 4]
  }
  ```
  `offsets` must be non-empty, unique, and at most `BROKER_GROUP_MAX_UNCOMMITTED` entries.
- Response `200 OK`: `{"consumer_id", "group", "topic", "acked", "committed_offset", "in_flight", "acked_out_of_order", "topic_next_offset", "lag"}`
- Semantics:
  - Validation is all-or-nothing. Every offset must be in-flight to the calling consumer, already below `committed_offset`, or already acknowledged; otherwise the whole request fails with `409 offset_not_assigned` without partial mutation.
  - Re-acking committed/already-acked offsets is idempotent.
  - Out-of-order acks are held in memory and count toward `acked_out_of_order`; `committed_offset` advances only across the contiguous acknowledged prefix. The persisted committed offset is monotonic.
- Errors: `400 invalid_ack_batch`, `400 invalid_consumer_id`, `400 invalid_consumer_group_name`, `401 consumer_session_invalid`, `401 ...`, `403 forbidden`, `404 consumer_group_not_found`, `409 offset_not_assigned`

#### Leave
- `POST /v1/consumer-groups/{group}/leave`
- Body: `{"consumer_id": "worker-1", "session_token": "eb_cons_<64 hex>"}`
- Response `204 No Content` (empty body). Removes the member and releases all of its in-flight offsets for redelivery. Leaving when the member is already gone is harmless; a wrong active token returns `401 consumer_session_invalid`.
- Errors: `400 invalid_consumer_id`, `400 invalid_consumer_group_name`, `401 consumer_session_invalid`, `401 ...`, `403 forbidden`, `404 consumer_group_not_found`

#### Session, Lease & Restart Semantics
- A group's persisted state is only its metadata plus the contiguous `committed_offset` (SQLite schema `v5`, table `consumer_groups`; the group table itself is unchanged from `v4`). Membership, leases, and out-of-order acks are in memory.
- Members that do not call `poll`, `ack`, or `leave` within `BROKER_GROUP_SESSION_TIMEOUT_MS` are evicted lazily at the start of the next group operation. Leases expire after the group's `ack_timeout_ms`. No background reaper is required.
- After a broker restart, all offsets at or above the persisted `committed_offset` are eligible for redelivery, including offsets that had been acknowledged out of order. Rejoin to obtain a new session token.
- When retention has removed offsets at or above the persisted `committed_offset`, the next poll fast-forwards to `log_start_offset` as described under [Poll](#poll-lease-events). A group that cannot keep up with retention loses trimmed events by design; Phase 7 does not add per-group retention holds.
- A permanently failing event will be redelivered repeatedly (no dead-letter queue in Phase 7). The bounded assignment window (`BROKER_GROUP_MAX_UNCOMMITTED`) limits pending group state.

Example flow:

```bash
# create and join
curl -X POST localhost:8080/v1/consumer-groups \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"name":"workers","topic":"orders","ack_timeout_ms":30000}'
curl -X POST localhost:8080/v1/consumer-groups/workers/join \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"consumer_id":"worker-1"}'
# poll, process, then ack the returned offsets
curl -X POST localhost:8080/v1/consumer-groups/workers/poll \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"consumer_id":"worker-1","session_token":"$TOKEN","max_events":10}'
curl -X POST localhost:8080/v1/consumer-groups/workers/ack \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"consumer_id":"worker-1","session_token":"$TOKEN","offsets":[0,1,2]}'
```

### Admin API Keys

#### Create API Key
- `POST /v1/admin/api-keys` (body limit `64 KiB`)
- Body:
  ```json
  {
    "name": "orders-producer",
    "permissions": ["topic:orders:publish"],
    "expires_at": "2027-01-01T00:00:00Z"
  }
  ```
  (`expires_at` is optional strict RFC3339 UTC: `YYYY-MM-DDTHH:MM:SSZ` or `YYYY-MM-DDTHH:MM:SS.mmmZ`.)
- Response `201 Created`: `ApiKeyCreated` (`id`, `name`, `key_prefix`, `permissions`, `created_at`, `expires_at`, `revoked_at`, `status`, `key`)
- Errors: `400 invalid_permission`, `400 invalid_payload` (invalid name or `expires_at`), `400 bad_request`, `401 admin_unauthorized`, `503 admin_disabled`

#### List API Keys
- `GET /v1/admin/api-keys`
- Response `200 OK`: `{"api_keys": [ApiKeyView, ...]}` with `status` (`active`, `expired`, `revoked`), `key_prefix`, and no plaintext secrets or hashes.

#### Revoke API Key
- `DELETE /v1/admin/api-keys/{id}`
- Response `204 No Content` (empty body; idempotent if the key is already revoked).
- Errors: `401 admin_unauthorized`, `404 api_key_not_found`, `503 admin_disabled`

### Admin Metrics

#### Get Metrics Snapshot
- `GET /v1/admin/metrics`
- Requires `Authorization: Bearer <ADMIN_TOKEN>` (client API keys are rejected).
- Response `200 OK`: one bounded JSON snapshot. There is no streaming, range query, or historical retention.
  ```json
  {
    "version": "0.1.0",
    "uptime_secs": 42,
    "process_rss_bytes": 12345678,
    "counters": {
      "published_events": 1200,
      "delivered_events": 1180,
      "publish_errors": 2,
      "consume_errors": 1,
      "tcp_requests": 300,
      "http_requests": 900,
      "http_in_flight": 1,
      "tcp_active_connections": 3,
      "append_latency": {
        "count": 1200,
        "sum_micros": 31200000,
        "buckets": [
          {"le_micros": 50, "count": 40},
          {"le_micros": 100, "count": 120},
          {"le_micros": 250, "count": 500},
          {"le_micros": 500, "count": 900},
          {"le_micros": 1000, "count": 1120},
          {"le_micros": 2500, "count": 1180},
          {"le_micros": 5000, "count": 1195},
          {"le_micros": 10000, "count": 1200},
          {"le_micros": null, "count": 1200}
        ]
      },
      "retention": {
        "sweeps": 3,
        "errors": 0,
        "segments_deleted": 4,
        "events_deleted": 1200,
        "bytes_deleted": 7340032
      }
    },
    "topics": [
      {
        "name": "orders",
        "log_start_offset": 0,
        "event_count": 1200,
        "next_offset": 1200,
        "latest_offset": 1199,
        "size_bytes": 524288
      }
    ],
    "groups": [
      {
        "group": "workers",
        "topic": "orders",
        "committed_offset": 1000,
        "lag": 200,
        "members": 2,
        "in_flight": 10
      }
    ],
    "totals": {
      "topics": 1,
      "retained_events": 1200,
      "disk_bytes": 524288,
      "consumer_groups": 1,
      "active_consumers": 2
    }
  }
  ```
- Semantics:
  - Counters are fixed-cardinality atomics; the append-latency histogram has eight fixed microsecond buckets plus an overflow bucket, and bucket counts are cumulative.
  - `delivered_events` counts events returned by read pages, group polls, and stream delivery at the transport boundary.
  - `http_in_flight` includes the metrics request itself, so a snapshot taken during the request reports at least `1`.
  - `process_rss_bytes` is read from `/proc/self/status` on Linux and is `null` on other platforms.
  - The snapshot never includes API keys, admin tokens, consumer session tokens, event payloads, or request headers.
- Errors: `401 admin_unauthorized`, `503 admin_disabled`

See [Observability & Metrics](../architecture/observability.md) for counter definitions and boundedness guarantees.

---

## Structured Error Envelope

Every HTTP error response returns JSON:

```json
{
  "error": {
    "code": "forbidden",
    "message": "permission denied for topic 'payments' action 'publish'"
  }
}
```
