#!/usr/bin/env node
import * as os from 'node:os';
import * as readline from 'node:readline/promises';
import { CredentialVault, type StoredAgentCredentials } from '../vault/credential-vault.js';
import { AgentClient } from '../client/agent-client.js';
import { TaskExecutor } from '../execution/task-executor.js';
import {
  LuxrayApiError,
  login,
  registerAgent,
  type FetchLike,
} from '../client/luxray-api-client.js';
import type { LoginResponse, AgentPlatform, AgentArchitecture } from '@luxray/shared';

const DEFAULT_API_URL = 'http://localhost:4000';
const DEFAULT_WS_URL = 'ws://127.0.0.1:4001/v1/agent/socket';

const httpFetch: FetchLike = (url, init) => fetch(url, init);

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

function parsePositiveIntFlag(raw: string | undefined, fallback: number, max: number): number {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) {
    throw new Error(`Invalid numeric flag value "${raw}"; expected an integer between 1 and ${max}.`);
  }
  return parsed;
}

function parseNonNegativeIntFlag(
  raw: string | undefined,
  fallback: number,
  max: number,
): number {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > max) {
    throw new Error(`Invalid numeric flag value "${raw}"; expected an integer between 0 and ${max}.`);
  }
  return parsed;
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

/**
 * Reads a secret from an interactive terminal with echo disabled.
 * Used for passwords and agent tokens so they never land in scrollback.
 */
function readSecret(promptText: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;

    if (!stdin.isTTY) {
      reject(new Error('Cannot read a secret without a TTY. Use --password-stdin or --token-stdin.'));
      return;
    }

    stdout.write(promptText);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let value = '';
    let settled = false;

    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      stdout.write('\n');
      action();
    };

    const onData = (chunk: string): void => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          finish(() => resolve(value));
          return;
        }
        if (ch === '\u0003') {
          finish(() => reject(new Error('Cancelled.')));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        if (ch >= ' ') {
          value += ch;
        }
      }
    };

    stdin.on('data', onData);
  });
}

function printHelp(): void {
  console.log(`
Luxray Local Exploration Agent CLI

Usage:
  luxray-agent <command> [options]

Commands:
  register    Authenticate and register this machine with Luxray
  login       Store agent credentials issued elsewhere (dashboard or admin)
  start       Start the agent worker and connect to Luxray Cloud
  status      Inspect local registration and connectivity status
  logout      Clear stored credentials from this machine
  help        Show this help message

Options for 'register':
  --workspace <id>     Target Workspace ID (defaults to your only workspace)
  --name <name>        Agent device name (defaults to hostname)
  --url <url>          API base URL (defaults to ${DEFAULT_API_URL})
  --ws <url>           WebSocket URL (defaults to ${DEFAULT_WS_URL})
  --email <email>      Account email (prompts if omitted)
  --password-stdin     Read the account password from stdin
  --token <jwt>        Use an existing access token instead of logging in
                       (exposes the token in shell history; prefer prompting)

Options for 'login' (agent credentials issued by the dashboard):
  --agent-id <id>      Agent ID (prompts if omitted)
  --workspace <id>     Workspace ID (prompts if omitted)
  --token-stdin        Read the agent token securely from stdin
                       (e.g. echo $TOKEN | luxray-agent login --token-stdin)
  --allow-insecure     Allow saving credentials if OS ACLs cannot be applied

Options for 'start':
  --ws <url>                 Override WebSocket URL
  --config <path>            Path to credentials file
  --max-jobs <n>             Concurrent jobs this agent runs (default 1, max 16)
  --max-job-ms <ms>          Local execution limit per job (default 120000)
  --progress-interval-ms <ms> Minimum gap between progress frames (default 1000)
  --lease-renew-ms <ms>      Lease renewal interval (default: one third of the lease)
  --test-steps <n>           Steps in the M3 TEST job (default 5)
  --test-step-delay-ms <ms>  Delay per TEST step (default 200)

Environment Variables:
  LUXRAY_AGENT_TOKEN   Agent authentication token
  LUXRAY_AGENT_ID      Agent unique ID
  LUXRAY_WORKSPACE_ID  Workspace ID
  LUXRAY_WS_URL        WebSocket gateway URL
  LUXRAY_API_URL       API base URL
  LUXRAY_EMAIL         Account email (non-interactive registration)
  LUXRAY_PASSWORD      Account password (discouraged; prefer --password-stdin)
  LUXRAY_CREDENTIALS_PATH Custom credentials file location
`);
}

async function resolveLoginCredentials(
  flags: Record<string, string>,
): Promise<{ email: string; password: string }> {
  let email = flags.email || process.env.LUXRAY_EMAIL || '';
  let password = '';

  if (flags['password-stdin'] === 'true' || flags['password-stdin'] === '') {
    password = await readStdin();
  } else if (process.env.LUXRAY_PASSWORD) {
    password = process.env.LUXRAY_PASSWORD;
  }

  if ((!email || !password) && process.stdin.isTTY) {
    if (!email) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      email = (await rl.question('Email: ')).trim();
      rl.close();
    }
    if (!password) {
      password = await readSecret('Password: ');
    }
  }

  if (!email || !password) {
    throw new Error(
      'Email and password are required. Use --email/--password-stdin or LUXRAY_EMAIL/LUXRAY_PASSWORD.',
    );
  }

  return { email, password };
}

async function resolveWorkspaceId(
  flags: Record<string, string>,
  session: LoginResponse,
): Promise<string> {
  const requested = flags.workspace || process.env.LUXRAY_WORKSPACE_ID;
  const available = session.workspaces;

  if (requested) {
    if (available.length > 0 && !available.some((workspace) => workspace.id === requested)) {
      throw new Error(`You are not a member of workspace "${requested}".`);
    }
    return requested;
  }

  if (available.length === 0) {
    throw new Error(
      'Your account does not belong to any workspace. Create one in the dashboard first.',
    );
  }

  const only = available[0];
  if (available.length === 1 && only) {
    return only.id;
  }

  if (!process.stdin.isTTY) {
    throw new Error(
      `Multiple workspaces available; pass --workspace. Options: ${available
        .map((workspace) => `${workspace.id} (${workspace.name})`)
        .join(', ')}`,
    );
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log('Available workspaces:');
  for (const workspace of available) {
    console.log(`  ${workspace.id}  ${workspace.name} [${workspace.role}]`);
  }
  const answer = (await rl.question('Enter Workspace ID: ')).trim();
  rl.close();

  if (!available.some((workspace) => workspace.id === answer)) {
    throw new Error(`You are not a member of workspace "${answer}".`);
  }
  return answer;
}

async function handleRegister(flags: Record<string, string>): Promise<void> {
  const apiUrl = (flags.url || process.env.LUXRAY_API_URL || DEFAULT_API_URL).replace(/\/$/, '');
  const wsUrl = flags.ws || process.env.LUXRAY_WS_URL || DEFAULT_WS_URL;
  const name = flags.name || process.env.LUXRAY_AGENT_NAME || os.hostname();
  const platform = os.platform() as AgentPlatform;
  const arch = os.arch() as AgentArchitecture;
  const version = '0.1.0';

  let session: LoginResponse | null = null;
  let accessToken: string;

  try {
    if (flags.token) {
      console.warn(
        '[SECURITY WARNING] Passing an access token via --token exposes it in your shell history and process list.',
      );
      accessToken = flags.token;
    } else {
      const { email, password } = await resolveLoginCredentials(flags);
      console.log(`Authenticating as ${email}...`);
      session = await login(httpFetch, apiUrl, email, password);
      accessToken = session.accessToken;
      console.log(`Authenticated as ${session.user.email}.`);
    }

    let workspaceId = flags.workspace || process.env.LUXRAY_WORKSPACE_ID;
    if (session) {
      workspaceId = await resolveWorkspaceId(flags, session);
    }
    if (!workspaceId) {
      throw new Error('Workspace ID is required. Use --workspace or LUXRAY_WORKSPACE_ID.');
    }

    console.log(`Registering agent "${name}" with workspace ${workspaceId} at ${apiUrl}...`);

    const data = await registerAgent(httpFetch, apiUrl, workspaceId, accessToken, {
      name,
      platform,
      arch,
      version,
    });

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
  } catch (err) {
    if (err instanceof LuxrayApiError) {
      console.error(`Registration failed: ${err.message}`);
    } else {
      console.error(`Registration failed: ${(err as Error).message}`);
    }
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
Prefer the interactive prompt or '--token-stdin' in automation scripts.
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
    rl.close();
    if (!token) {
      // Masked: the agent token must never be echoed to the terminal.
      token = await readSecret('Enter Agent Token (hidden): ');
    }
  }

  if (!agentId || !token || !workspaceId) {
    console.error('Error: Agent ID, Workspace ID, and Token are required.');
    process.exit(1);
  }

  const wsUrl = flags.ws || process.env.LUXRAY_WS_URL || DEFAULT_WS_URL;
  const apiUrl = (flags.url || process.env.LUXRAY_API_URL || DEFAULT_API_URL).replace(/\/$/, '');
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

  let client: AgentClient;
  const executor = new TaskExecutor({
    agentId: creds.agentId,
    send: (message) => client.sendTaskMessage(message),
    maxConcurrentJobs: parsePositiveIntFlag(flags['max-jobs'], 1, 16),
    maxJobDurationMs: parsePositiveIntFlag(flags['max-job-ms'], 120_000, 86_400_000),
    progressIntervalMs: parsePositiveIntFlag(flags['progress-interval-ms'], 1_000, 60_000),
    leaseRenewIntervalMs: flags['lease-renew-ms']
      ? parsePositiveIntFlag(flags['lease-renew-ms'], 30_000, 86_400_000)
      : undefined,
    // The TEST job is the only executable job in M3. Its shape is
    // configurable so operators can exercise cancellation and timeouts
    // against a real agent without waiting on a browser.
    testSteps: flags['test-steps']
      ? parsePositiveIntFlag(flags['test-steps'], 5, 10_000)
      : undefined,
    testStepDelayMs: flags['test-step-delay-ms']
      ? parseNonNegativeIntFlag(flags['test-step-delay-ms'], 200, 60_000)
      : undefined,
  });

  client = new AgentClient({
    wsUrl,
    agentId: creds.agentId,
    token: creds.token,
    onRevoked: (msg) => {
      console.error(`\nAgent credentials revoked: ${msg.reason}. Exiting.`);
      void executor.shutdown().finally(() => process.exit(1));
    },
    onDisconnect: (code, reason) => {
      if (code === 4401) {
        console.error('\nAuthentication failed: credentials invalid or revoked. Exiting.');
        void executor.shutdown().finally(() => process.exit(1));
      }
    },
    onTaskOffer: (msg) => executor.handleOffer(msg),
    onTaskCancel: (msg) => executor.handleCancel(msg),
    onTaskPause: (msg) => executor.handlePause(msg),
    onTaskRenewed: (msg) => executor.handleRenewed(msg),
    onTaskNack: (msg) => executor.handleNack(msg),
  });

  let stopping = false;
  const shutdown = (): void => {
    if (stopping) return;
    stopping = true;
    console.log('\nShutting down agent gracefully...');
    // Abort in-flight jobs first so the server sees the lease abandoned
    // rather than a completion that races the disconnect.
    void executor.shutdown().finally(() => {
      client.disconnect();
      setTimeout(() => process.exit(0), 200);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  try {
    await client.connect();
    console.log('Agent is online and waiting for exploration tasks.\nPress Ctrl+C to stop.');
  } catch (err: any) {
    console.error(`Failed to connect to gateway: ${err.message}`);
    await executor.shutdown();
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
