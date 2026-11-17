#!/usr/bin/env node
import * as os from 'node:os';
import * as readline from 'node:readline/promises';
import { CredentialVault, type StoredAgentCredentials } from '../vault/credential-vault.js';
import { AgentClient } from '../client/agent-client.js';
import type { RegisterAgentResponse, AgentPlatform, AgentArchitecture } from '@luxray/shared';

function parseArgs(args: string[]): { command: string; flags: Record<string, string> } {
  const flags: Record<string, string> = {};
  let command = 'help';

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg) continue;

    if (i === 0 && !arg.startsWith('-')) {
      command = arg;
      continue;
    }

    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const nextArg = args[i + 1];
      if (nextArg && !nextArg.startsWith('-')) {
        flags[key] = nextArg;
        i++;
      } else {
        flags[key] = 'true';
      }
    } else if (arg.startsWith('-')) {
      const key = arg.slice(1);
      const nextArg = args[i + 1];
      if (nextArg && !nextArg.startsWith('-')) {
        flags[key] = nextArg;
        i++;
      } else {
        flags[key] = 'true';
      }
    }
  }

  return { command, flags };
}

async function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let content = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      content += chunk;
    });
    process.stdin.on('end', () => {
      resolve(content.trim());
    });
    process.stdin.on('error', reject);
  });
}

function printHelp(): void {
  console.log(`
Luxray Local Exploration Agent CLI

Usage:
  luxray-agent <command> [options]

Commands:
  register    Register this local machine with Luxray Cloud
  login       Authenticate agent interactively or via secure stdin
  start       Start the agent worker and connect to Luxray Cloud
  status      Inspect local registration and connectivity status
  logout      Clear stored credentials from this machine
  help        Show this help message

Options for 'register':
  --workspace <id>     Target Workspace ID (prompts if omitted)
  --name <name>        Agent device name (defaults to hostname)
  --url <url>          Luxray API base URL (defaults to http://localhost:3000)
  --ws <url>           Luxray WebSocket URL (defaults to ws://127.0.0.1:3001/v1/agent/socket)

Options for 'login':
  --agent-id <id>      Agent ID (prompts if omitted)
  --workspace <id>     Workspace ID (prompts if omitted)
  --token-stdin        Read secret token securely from stdin (e.g. echo $TOKEN | luxray-agent login --token-stdin)
  --allow-insecure     Allow unencrypted fallback if OS ACLs cannot be applied

Options for 'start':
  --ws <url>           Override WebSocket URL
  --config <path>      Path to credentials file

Environment Variables:
  LUXRAY_AGENT_TOKEN   Agent authentication token
  LUXRAY_AGENT_ID      Agent unique ID
  LUXRAY_WORKSPACE_ID  Workspace ID
  LUXRAY_WS_URL        WebSocket gateway URL
  LUXRAY_API_URL       API base URL
  LUXRAY_CREDENTIALS_PATH Custom credentials file location
`);
}

async function handleRegister(flags: Record<string, string>): Promise<void> {
  let workspaceId = flags.workspace || process.env.LUXRAY_WORKSPACE_ID;

  if (!workspaceId) {
    if (process.stdin.isTTY) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      workspaceId = (await rl.question('Enter Target Workspace ID: ')).trim();
      rl.close();
    }
  }

  if (!workspaceId) {
    console.error('Error: Workspace ID is required for registration.');
    process.exit(1);
  }

  const name = flags.name || process.env.LUXRAY_AGENT_NAME || os.hostname();
  const apiUrl = (flags.url || process.env.LUXRAY_API_URL || 'http://localhost:3000').replace(/\/$/, '');
  const wsUrl = flags.ws || process.env.LUXRAY_WS_URL || 'ws://127.0.0.1:3001/v1/agent/socket';
  const platform = os.platform() as AgentPlatform;
  const arch = os.arch() as AgentArchitecture;
  const version = '0.1.0';

  console.log(`Registering agent "${name}" with Luxray at ${apiUrl}...`);

  try {
    const res = await fetch(`${apiUrl}/v1/workspaces/${workspaceId}/agents/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-user-id': process.env.LUXRAY_USER_ID || 'cli_user',
      },
      body: JSON.stringify({
        workspaceId,
        name,
        platform,
        arch,
        version,
      }),
    });

    if (!res.ok) {
      const errBody = await res.text();
      console.error(`Registration failed [HTTP ${res.status}]: ${errBody}`);
      process.exit(1);
    }

    const data = (await res.json()) as RegisterAgentResponse;

    const creds: StoredAgentCredentials = {
      apiUrl,
      wsUrl,
      workspaceId,
      agentId: data.agent.id,
      token: data.token,
      name,
      savedAt: new Date().toISOString(),
    };

    const savedPath = await CredentialVault.saveCredentials(
      creds,
      flags.config,
      flags['allow-insecure'] === 'true',
    );

    console.log(`
Agent successfully registered!
  Agent ID:     ${data.agent.id}
  Device Name:  ${data.agent.name}
  Workspace:    ${workspaceId}
  Credentials:  ${savedPath}

To start your agent, run:
  npx luxray-agent start
`);
  } catch (err: any) {
    console.error(`Failed to connect to Luxray API: ${err.message}`);
    process.exit(1);
  }
}

async function handleLogin(flags: Record<string, string>): Promise<void> {
  let agentId = flags['agent-id'] || flags.agentId;
  let workspaceId = flags.workspace;
  let token = flags.token;

  if (flags['token-stdin'] === 'true' || flags['token-stdin'] === '') {
    token = await readStdin();
  }

  // If token is provided in command line arguments, warn user about shell history leakage
  if (flags.token && !flags['token-stdin']) {
    console.warn(`
[SECURITY WARNING] Passing credentials via '--token' exposes secrets in your shell history and process list.
Prefer interactive prompt or '--token-stdin' in automation scripts.
`);
  }

  // Interactive prompts if fields are missing and stdin is a TTY
  if (process.stdin.isTTY && (!agentId || !workspaceId || !token)) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    if (!workspaceId) {
      workspaceId = (await rl.question('Enter Workspace ID: ')).trim();
    }
    if (!agentId) {
      agentId = (await rl.question('Enter Agent ID: ')).trim();
    }
    if (!token) {
      token = (await rl.question('Enter Secret Agent Token: ')).trim();
    }
    rl.close();
  }

  if (!agentId || !token || !workspaceId) {
    console.error('Error: Agent ID, Workspace ID, and Token are required.');
    process.exit(1);
  }

  const wsUrl = flags.ws || 'ws://127.0.0.1:3001/v1/agent/socket';
  const apiUrl = flags.url || 'http://localhost:3000';
  const name = flags.name || os.hostname();

  const creds: StoredAgentCredentials = {
    apiUrl,
    wsUrl,
    workspaceId,
    agentId,
    token,
    name,
    savedAt: new Date().toISOString(),
  };

  const savedPath = await CredentialVault.saveCredentials(
    creds,
    flags.config,
    flags['allow-insecure'] === 'true',
  );
  console.log(`Credentials saved securely to ${savedPath}`);
}

async function handleStart(flags: Record<string, string>): Promise<void> {
  const creds = await CredentialVault.loadCredentials(flags.config);
  if (!creds) {
    console.error(`
No valid agent credentials found.
Please register this agent first:
  npx luxray-agent register
Or login interactively:
  npx luxray-agent login
Or configure environment variables (LUXRAY_AGENT_ID, LUXRAY_AGENT_TOKEN, LUXRAY_WORKSPACE_ID).
`);
    process.exit(1);
  }

  const wsUrl = flags.ws || creds.wsUrl;

  console.log(`
Starting Luxray Agent:
  Agent ID:   ${creds.agentId}
  Name:       ${creds.name}
  Workspace:  ${creds.workspaceId}
  Gateway:    ${wsUrl}
`);

  const client = new AgentClient({
    wsUrl,
    agentId: creds.agentId,
    token: creds.token,
    onRevoked: (msg) => {
      console.error(`\nAgent credentials revoked: ${msg.reason}. Exiting.`);
      process.exit(1);
    },
    onDisconnect: (code, reason) => {
      if (code === 4401) {
        console.error('\nAuthentication failed: credentials invalid or revoked. Exiting.');
        process.exit(1);
      }
    },
  });

  const shutdown = () => {
    console.log('\nShutting down agent gracefully...');
    client.disconnect();
    setTimeout(() => process.exit(0), 500);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  try {
    await client.connect();
    console.log('Agent is online and waiting for exploration tasks.\nPress Ctrl+C to stop.');
  } catch (err: any) {
    console.error(`Failed to connect to gateway: ${err.message}`);
  }
}

async function handleStatus(flags: Record<string, string>): Promise<void> {
  const creds = await CredentialVault.loadCredentials(flags.config);
  const defaultPath = CredentialVault.getDefaultPath();

  console.log('Luxray Local Agent Status:');
  console.log(`  Credentials path: ${defaultPath}`);

  if (!creds) {
    console.log('  Status: NOT CONFIGURED (No credentials found)');
    return;
  }

  console.log('  Status:       CONFIGURED');
  console.log(`  Agent ID:     ${creds.agentId}`);
  console.log(`  Device Name:  ${creds.name}`);
  console.log(`  Workspace ID: ${creds.workspaceId}`);
  console.log(`  Gateway WS:   ${creds.wsUrl}`);
  console.log(`  Registered:   ${creds.savedAt}`);
}

async function handleLogout(flags: Record<string, string>): Promise<void> {
  const cleared = await CredentialVault.clearCredentials(flags.config);
  if (cleared) {
    console.log('Credentials cleared successfully.');
  } else {
    console.log('No credentials found to clear.');
  }
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));

  switch (command) {
    case 'register':
      await handleRegister(flags);
      break;
    case 'login':
      await handleLogin(flags);
      break;
    case 'start':
      await handleStart(flags);
      break;
    case 'status':
      await handleStatus(flags);
      break;
    case 'logout':
      await handleLogout(flags);
      break;
    case 'help':
    case '--help':
    case '-h':
    default:
      printHelp();
      break;
  }
}

main().catch((err) => {
  console.error('Fatal agent error:', err);
  process.exit(1);
});
