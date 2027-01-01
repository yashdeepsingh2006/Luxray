# Broker User Quickstart

This guide is for anyone who has been issued an API key for the event broker.
Your operator creates the key and decides which topics and actions it can use.

## What you should have received

```text
Broker URL:   https://rust-event-broker.bot-keep.xyz
API key:      eb_live_<64 hex characters>
Permissions:  topic:orders:publish, topic:orders:consume
```

Ask the operator for the correct URL and permissions if anything is missing.

The key is a secret. Do not commit it to a repository, paste it into a chat, or
put it in a URL. Anyone with the key can use every permission it grants until
it is revoked.

## How authentication works

Send the key in the `Authorization` header on every client request:

```http
Authorization: Bearer eb_live_<64 hex characters>
```

The key is always a **header**, never a query parameter. The SSE endpoint
rejects keys supplied in the URL.

Each user or service should get its own key. Consumer groups are isolated per
key, and revoking one key does not affect the others.

## 1. Check connectivity

`/health` is public and needs no key:

```bash
curl https://rust-event-broker.bot-keep.xyz/health
```

Expected:

```json
{"status":"ok","version":"0.1.0"}
```

Then verify your key and list the topics it can access:

```bash
curl -H "Authorization: Bearer $KEY" \
  https://rust-event-broker.bot-keep.xyz/v1/topics
```

A `401` means the key is missing, wrong, expired, or revoked. A `403` means the
key is valid but does not have permission for the requested topic/action.

PowerShell equivalents:

```powershell
$BASE = "https://rust-event-broker.bot-keep.xyz"
$KEY  = "eb_live_..."
$H    = @{ Authorization = "Bearer $KEY" }

Invoke-RestMethod "$BASE/health"
Invoke-RestMethod "$BASE/v1/topics" -Headers $H
```

## 2. Create a topic (only if you have publish permission)

Topics may already be created by the operator. If not, and your key has
`publish` on the topic, create it once:

```bash
curl -X POST https://rust-event-broker.bot-keep.xyz/v1/topics \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"orders"}'
```

A `409 topic_already_exists` response is harmless if you only want to use the
topic.

## 3. Publish an event

Requires `publish` on the topic.

```bash
curl -X POST https://rust-event-broker.bot-keep.xyz/v1/topics/orders/events \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "event_id": "evt_100",
    "payload": {"order_id": "ORD-1"},
    "metadata": {"source": "checkout"}
  }'
```

`event_id` and `metadata` are optional. If you omit `event_id`, the broker
generates one. `payload` is required and cannot be `null`.

Response (`201 Created`):

```json
{
  "event_id": "evt_100",
  "topic": "orders",
  "offset": 0,
  "timestamp": "2026-12-04T10:15:30.000Z",
  "payload": {"order_id": "ORD-1"},
  "metadata": {"source": "checkout"}
}
```

The `offset` is the event's position in the topic. Offsets are assigned by the
broker and always increase.

If the topic does not exist, you get `404 topic_not_found`. Create it first
(if your key allows that), or ask the operator.

## 4. Read events

Requires `consume` on the topic. Reads are bounded pages:

```bash
curl -H "Authorization: Bearer $KEY" \
  "https://rust-event-broker.bot-keep.xyz/v1/topics/orders/events?from_offset=0&limit=10"
```

Response:

```json
{
  "events": [
    {
      "event_id": "evt_100",
      "topic": "orders",
      "offset": 0,
      "timestamp": "2026-12-04T10:15:30.000Z",
      "payload": {"order_id": "ORD-1"}
    }
  ],
  "next_offset": 1,
  "has_more": false
}
```

- `from_offset` defaults to `0`.
- `limit` defaults to `100` and is capped by the broker (normally `1000`).
- Use `next_offset` as the next `from_offset` to page forward.
- An empty `events` array at the tail is normal; poll again later or use SSE.
- Reading below the retained range is clamped forward. Deleted events are never
  returned.

## 5. Stream events live (SSE)

Requires `consume` on the topic.

```bash
curl -N -H "Authorization: Bearer $KEY" \
  "https://rust-event-broker.bot-keep.xyz/v1/topics/orders/events/stream?from_offset=0"
```

Frames look like:

```text
id: 0
event: event
data: {"event_id":"evt_100","topic":"orders","offset":0,"timestamp":"...","payload":{"order_id":"ORD-1"}}

: keepalive
```

Useful query parameters:

- `from_offset=<n>` — start replay at offset `n`.
- `subscriber=<id>` — stable 1–128 byte identifier (`A-Z`, `a-z`, `0-9`, `.`,
  `_`, `-`). The broker persists this subscriber's cursor, so a reconnect
  resumes where it left off.
- `Last-Event-ID: <n>` header — resume at `n + 1`; takes precedence over
  `from_offset` and the persisted cursor.

If the client falls too far behind, the broker sends an `event: error` frame
with code `lagged` and closes the stream. Reconnect with `Last-Event-ID` or
`from_offset` to resume. If the key is revoked or expires, the stream emits
`api_key_revoked` or `api_key_expired` and closes.

### Browser note

The browser's built-in `EventSource` cannot send an `Authorization` header, and
this broker does not accept API keys in URLs. Use `fetch` with a streaming body,
the `@microsoft/fetch-event-source` package, or a small proxy that adds the
header server-side.

Minimal browser `fetch` example:

```js
async function streamEvents(url, key) {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${key}` },
  });
  if (!res.ok) throw new Error(`stream failed: ${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let index;
    while ((index = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);

      if (frame.startsWith(":")) continue; // keepalive
      const data = frame
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (!data) continue;

      const message = JSON.parse(data);
      console.log(message.offset, message.event_id, message.payload);
    }
  }
}
```

## 6. Work sharing with consumer groups

Requires `consume` on the group's topic. Use a consumer group when multiple
workers should split one topic instead of every worker reading every event.

A group is owned by the API key that created it. Another key cannot see or use
the same group name.

### Create the group

```bash
curl -X POST https://rust-event-broker.bot-keep.xyz/v1/consumer-groups \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"order-workers","topic":"orders","ack_timeout_ms":30000}'
```

`ack_timeout_ms` is optional. `start_offset` is optional too; it defaults to the
first retained offset.

### Join

```bash
curl -X POST https://rust-event-broker.bot-keep.xyz/v1/consumer-groups/order-workers/join \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"consumer_id":"worker-1"}'
```

Response includes a `session_token` (`eb_cons_...`). It is shown only once.
Store it in memory for the worker session; it is separate from the API key.

### Poll

```bash
curl -X POST https://rust-event-broker.bot-keep.xyz/v1/consumer-groups/order-workers/poll \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "consumer_id": "worker-1",
    "session_token": "eb_cons_...",
    "max_events": 10
  }'
```

Process the returned events, then ack their offsets.

### Ack

```bash
curl -X POST https://rust-event-broker.bot-keep.xyz/v1/consumer-groups/order-workers/ack \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "consumer_id": "worker-1",
    "session_token": "eb_cons_...",
    "offsets": [0, 1, 2]
  }'
```

Delivery is **at-least-once**. An event can be redelivered after a lease or
session timeout, a rejoin, a restart, or `leave`. Deduplicate by
`(topic, offset)` or `event_id`.

### Leave

```bash
curl -X POST https://rust-event-broker.bot-keep.xyz/v1/consumer-groups/order-workers/leave \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"consumer_id":"worker-1","session_token":"eb_cons_..."}'
```

Leave returns `204 No Content` and releases that worker's unacked events.

## 7. Permission reference

| Operation | HTTP route | Required permission |
|---|---|---|
| Create topic | `POST /v1/topics` | `publish` on the topic |
| List accessible topics | `GET /v1/topics` | any valid active key |
| Inspect topic | `GET /v1/topics/{topic}` | `publish` or `consume` |
| Publish event | `POST /v1/topics/{topic}/events` | `publish` |
| Read events | `GET /v1/topics/{topic}/events` | `consume` |
| Stream events | `GET /v1/topics/{topic}/events/stream` | `consume` |
| Consumer groups | `/v1/consumer-groups/*` | `consume` on the group's topic |

A wildcard permission such as `topic:*:publish` covers every topic. Ask the
operator if you need a narrower or broader key.

## 8. Common errors

| Status | Code | Meaning |
|---|---|---|
| `401` | `unauthorized` | Missing, malformed, or unknown key |
| `401` | `api_key_expired` | The key has expired |
| `401` | `api_key_revoked` | The operator revoked the key |
| `403` | `forbidden` | Key is valid but lacks the required permission |
| `404` | `topic_not_found` | Topic does not exist yet |
| `409` | `topic_already_exists` | Topic already exists; safe to continue |
| `400` | `invalid_limit` | `limit` is `0` or above the broker maximum |
| `413` | `message_too_large` | Event payload exceeds the broker limit |
| `401` | `consumer_session_invalid` | Wrong or expired group session token |

Error body:

```json
{
  "error": {
    "code": "forbidden",
    "message": "..."
  }
}
```

## 9. JavaScript example

```js
const BASE = "https://rust-event-broker.bot-keep.xyz";
const KEY = "eb_live_...";

const headers = {
  Authorization: `Bearer ${KEY}`,
  "Content-Type": "application/json",
};

async function publish(payload) {
  const res = await fetch(`${BASE}/v1/topics/orders/events`, {
    method: "POST",
    headers,
    body: JSON.stringify({ payload }),
  });
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
  return res.json();
}

async function read(fromOffset = 0, limit = 10) {
  const url = new URL(`${BASE}/v1/topics/orders/events`);
  url.searchParams.set("from_offset", fromOffset);
  url.searchParams.set("limit", limit);

  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
  return res.json();
}

const event = await publish({ order_id: "ORD-1" });
console.log("published at offset", event.offset);

const page = await read(0, 10);
console.log(page.events, page.next_offset);
```

## 10. Python example

```python
import requests

BASE = "https://rust-event-broker.bot-keep.xyz"
KEY = "eb_live_..."
HEADERS = {"Authorization": f"Bearer {KEY}"}

published = requests.post(
    f"{BASE}/v1/topics/orders/events",
    headers=HEADERS,
    json={"payload": {"order_id": "ORD-1"}},
    timeout=10,
)
published.raise_for_status()
event = published.json()
print("published at offset", event["offset"])

page = requests.get(
    f"{BASE}/v1/topics/orders/events",
    headers=HEADERS,
    params={"from_offset": 0, "limit": 10},
    timeout=10,
)
page.raise_for_status()
body = page.json()
print(body["events"], body["next_offset"])
```

For SSE in Python, use `requests.get(..., stream=True)` or an SSE client
library, and pass the `Authorization` header.

## 11. Limits and retention

- Events can be trimmed by retention. `log_start_offset` in topic info is the
  first offset still available.
- `event_count` counts only retained events. `next_offset` keeps increasing.
- Published payload limits are configured by the operator (normally 1 MiB).
- Reads are paged; use `next_offset` rather than guessing offsets.
- Offsets are per-topic and monotonic. Reconnecting with `from_offset` or
  `Last-Event-ID` resumes without skipping events that are still retained.

## 12. Connection problems

- **Connection refused** — on a self-hosted broker, it may be listening on
  `127.0.0.1` only. Ask the operator to bind it to the LAN interface (`0.0.0.0`)
  and allow the port through the firewall. For the hosted broker, check that the
  server is running.
- **Works on the broker machine but not another device** — use the machine's
  LAN IP, not `127.0.0.1`, and check the firewall.
- **`401` on every route** — confirm the header is exactly
  `Authorization: Bearer eb_live_...`; regenerate the key if it was revoked or
  expired.
- **`403` on one topic** — the key's permissions do not cover that topic and
  action.
- **TLS** — the hosted broker is served over HTTPS at
  `https://rust-event-broker.bot-keep.xyz`. If you self-host, the broker itself
  does not terminate TLS; put it behind an HTTPS reverse proxy (Caddy, nginx) or
  a private tunnel such as Tailscale.

## 13. Native TCP (optional)

A self-hosted broker can also expose a versioned TCP protocol on port `9092`
for clients that prefer persistent binary frames. The same API key is sent in
the request authentication field. See the broker's TCP v1 protocol
documentation for the frame format and request types.

On the hosted deployment, TCP is bound to `127.0.0.1:9092` inside the container
and is not reachable from outside. Remote clients should use the HTTP API.

## Operator handoff checklist

Before sending a key to a user:

- [ ] The broker URL is reachable from the user's machine.
- [ ] The key has only the topic/action permissions the user needs.
- [ ] The key was created for this user or service, not shared.
- [ ] The plaintext key was delivered over a private channel.
- [ ] The user knows the key is shown only once and cannot be recovered.
- [ ] You know how to revoke it: `DELETE /v1/admin/api-keys/{id}` or the
      **Revoke** button in `/admin`.
