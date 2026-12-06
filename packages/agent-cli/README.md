# luxray-agent

Official local execution agent CLI for **[Luxray](https://github.com/luxray)** — Autonomous API Intelligence & Reverse Engineering.

`luxray-agent` connects your local machine to the Luxray control plane, enabling headless browser crawling, network traffic interception, automated schema discovery, and deterministic OpenAPI 3.1 generation.

---

## Installation

### Run directly with `npx` (No installation needed)
```bash
npx luxray-agent --help
npx luxray-agent -v
```

### Install globally via `npm`
```bash
npm install -g luxray-agent
```

---

## Where It Connects

The published CLI talks to **hosted Luxray** by default:

```text
API: https://ugly-camel-yashdeepsingh-aeff104d.apps.mistral.run
WS:  wss://ugly-camel-yashdeepsingh-aeff104d.apps.mistral.run/v1/agent/socket
```

For local development, override both endpoints with flags or environment
variables:

```bash
luxray-agent register \
  --url http://localhost:4000 \
  --ws ws://127.0.0.1:4001/v1/agent/socket
```

| Flag | Environment variable | Purpose |
|---|---|---|
| `--url <url>` / `--api <url>` | `LUXRAY_API_URL` | API base URL |
| `--ws <url>` | `LUXRAY_WS_URL` | Agent WebSocket URL |

`explore` and `start` reuse the endpoints stored by `register`/`login`, so
registering against localhost keeps later commands local.

---

## Task Transport

By default the agent uses its authenticated WebSocket for task traffic. The same
agent token that registers the device also carries task offers, reports and
streamed pages, so a machine needs **no event-broker configuration** - no broker
address, credentials, or `.env` file.

The hosted event broker is opt-in for deployments that already have a key:

| Flag | Environment variable | Purpose |
|---|---|---|
| `--transport socket` | `LUXRAY_TASK_TRANSPORT=socket` | Default; task traffic on the agent WebSocket |
| `--transport kafka` | `LUXRAY_TASK_TRANSPORT=kafka` | Task traffic over the event broker (`EVENT_BROKER_*`) |

Only use `--transport kafka` when the broker is reachable from the device. The
hosted API does not distribute broker credentials; it keeps the event broker
internally as a durable transport and for older agents.

---

## Quick Start

### 1. Register Your Agent

#### Interactive Web Login (Recommended)
Register directly using your Luxray web account credentials:
```bash
luxray-agent register
```
This prompts for your email and password, provisions an Agent API Key, and securely stores it in your machine's local credential vault (`~/.luxray/credentials.json`).

#### Manual Registration with Dashboard Credentials
If the Luxray dashboard issued an agent ID, workspace ID, and token, import them
directly (the token is read from stdin so it stays out of shell history):
```bash
luxray-agent login --agent-id <AGENT_ID> --workspace <WORKSPACE_ID> --token-stdin
```

---

### 2. Connect & Listen for Tasks

Once registered, start the agent daemon to connect to the Luxray platform:
```bash
luxray-agent start
```

The agent maintains a resilient connection, streams heartbeats, receives exploration and testing tasks, and dispatches outcomes back to the control plane.

---

### 3. CLI Commands

| Command | Description |
|---|---|
| `luxray-agent register` | Register the machine with the Luxray platform and store credentials |
| `luxray-agent start` | Start the execution daemon and listen for dispatched tasks |
| `luxray-agent explore <url>` | Run an ad-hoc local exploration and OpenAPI generation job |
| `luxray-agent status` | Check registration status and local vault credentials |
| `luxray-agent logout` | Revoke and purge local agent credentials |
| `luxray-agent -v` / `--version` / `version` | Print the installed CLI version |

---

## Prerequisites

- **Node.js**: `v20.0.0` or higher
- **Chromium / Playwright**: The first exploration downloads the matching
  Chromium build automatically (one-time, about 150 MB). If the download is
  blocked, install it manually and retry:
  ```bash
  npx playwright install chromium
  ```

---

## License

MIT
