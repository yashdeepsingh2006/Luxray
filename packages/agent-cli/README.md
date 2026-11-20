# luxray-agent

Official local execution agent CLI for **[Luxray](https://github.com/luxray)** — Autonomous API Intelligence & Reverse Engineering.

`luxray-agent` connects your local machine to the Luxray control plane, enabling headless browser crawling, network traffic interception, automated schema discovery, and deterministic OpenAPI 3.1 generation.

---

## Installation

### Run directly with `npx` (No installation needed)
```bash
npx luxray-agent --help
```

### Install globally via `npm`
```bash
npm install -g luxray-agent
```

---

## Quick Start

### 1. Register Your Agent

#### Interactive Web Login (Recommended)
Register directly using your Luxray web account credentials:
```bash
luxray-agent register
```
This prompts for your email and password, provisions an Agent API Key, and securely stores it in your machine's local credential vault (`~/.luxray/agent.json`).

#### Manual Registration with API Key
If you generated an Agent Key from the Luxray Web Dashboard:
```bash
luxray-agent register --api-key <YOUR_AGENT_API_KEY>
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

---

## Prerequisites

- **Node.js**: `v20.0.0` or higher
- **Chromium / Playwright**: For automated browser exploration, install browser binaries when prompted:
  ```bash
  npx playwright install chromium
  ```

---

## License

MIT
