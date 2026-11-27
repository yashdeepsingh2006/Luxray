#!/usr/bin/env node
import * as os from 'node:os';
import * as readline from 'node:readline/promises';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CredentialVault, type StoredAgentCredentials } from '../vault/credential-vault.js';
import { AgentClient } from '../client/agent-client.js';
import { TaskStream, type TaskStreamHandlers, type TaskTransport } from '../client/task-stream.js';
import { SocketTaskStream } from '../client/socket-task-stream.js';
import { streamConfigFromEnv } from '@luxray/streaming';
import { TaskExecutor, type JobFinishedInfo } from '../execution/task-executor.js';
import {
  createExplorationRunner,
  type ExploreAuthOptions,
} from '../execution/exploration-job.js';
import {
  DEFAULT_EXPLORATION_LIMITS,
  ExplorationWorker,
  type ExplorationOutcome,
} from '@luxray/exploration-worker';
import {
  LuxrayApiError,
  createAgentExplorationTask,
  login,
  registerAgent,
  type FetchLike,
} from '../client/luxray-api-client.js';
import type { LoginResponse, AgentPlatform, AgentArchitecture, AgentTaskNackMessage } from '@luxray/shared';

// Read from package.json so `-v`, help, and agent registration can never
// disagree with the published version. The bundle lives in dist/bin, two
// levels below the package root.
const VERSION = (
  JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

// The published CLI runs against the hosted Luxray API by default. Local
// development overrides these with --url/--ws or LUXRAY_API_URL/LUXRAY_WS_URL.
const DEFAULT_API_URL = 'https://ugly-camel-yashdeepsingh-aeff104d.apps.mistral.run';
const DEFAULT_WS_URL =
  'wss://ugly-camel-yashdeepsingh-aeff104d.apps.mistral.run/v1/agent/socket';
const DEFAULT_EXPLORE_MAX_PAGES = DEFAULT_EXPLORATION_LIMITS.maxPages;
const DEFAULT_EXPLORE_MAX_DEPTH = DEFAULT_EXPLORATION_LIMITS.maxDepth;
const DEFAULT_EXPLORE_JOB_MS = 10 * 60_000;
/** How long to wait for the server to hand over a task we just created. */
const OFFER_WAIT_MS = 90_000;
/**
 * How long to keep the task socket listening after a terminal frame.
 *
 * The server answers a rejected report with `task.nack`, but the job settles
 * as soon as the frame is written. Without this window the command can exit
 * successfully while the control plane keeps the task RUNNING.
 */
const TERMINAL_SETTLE_MS = 1_000;

const httpFetch: FetchLike = (url, init) => fetch(url, init);

function parseArgs(args: string[]): {
  command: string;
  flags: Record<string, string>;
  positionals: string[];
} {
  const flags: Record<string, string> = {};
  const positionals: string[] = [];
  let command = 'help';
  let commandSet = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg) continue;

    if (!arg.startsWith('-')) {
      if (!commandSet) {
        command = arg;
        commandSet = true;
      } else {
        positionals.push(arg);
      }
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
    } else {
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

  return { command, flags, positionals };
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

type TaskTransportName = 'socket' | 'kafka';

/**
 * Selects where task traffic travels.
 *
 * The socket is the default because it needs no extra configuration: the
 * device already holds an agent token for the gateway. Kafka remains an
 * opt-in for deployments that already run a broker.
 */
function resolveTaskTransportName(flags: Record<string, string>): TaskTransportName {
  const raw = (flags.transport || process.env.LUXRAY_TASK_TRANSPORT || 'socket').toLowerCase();
  if (raw === 'socket' || raw === 'kafka') return raw;
  throw new Error(`Unknown task transport "${raw}"; expected "socket" or "kafka".`);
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
Luxray Local Exploration Agent CLI ${VERSION}

Usage:
  luxray-agent <command> [options]

Commands:
  register    Authenticate and register this machine with Luxray
  login       Store agent credentials issued elsewhere (dashboard or admin)
  explore     Crawl a URL now from the terminal (also records it in Luxray)
  start       Start the agent worker and connect to Luxray Cloud
  status      Inspect local registration and connectivity status
  logout      Clear stored credentials from this machine
  version     Print the installed CLI version (also -v / --version)
  help        Show this help message

Options for 'explore':
  <url>                        Absolute http(s) URL to crawl (required)
  --max-pages <n>              Page limit for this run (default ${DEFAULT_EXPLORE_MAX_PAGES}, max 1000)
  --max-depth <n>              Link depth limit (default ${DEFAULT_EXPLORE_MAX_DEPTH}, max 10)
  --allowed-domains <a,b>      In-scope hostnames (default: the start URL host)
  --include-subdomains         Allow subdomains of the allowed domains
  --out <dir>                  Artifact root (default ~/.luxray/runs)
  --headed                     Show the browser window
  --include-secrets            Keep auth/cookie headers in artifacts (off by default)
  --max-job-ms <ms>            Hard run limit (default ${DEFAULT_EXPLORE_JOB_MS})
  --login-url <url>            Sign-in page (default: the start URL)
  --username <name>            Site username/email (prompts if omitted)
  --password-stdin             Read the site password from stdin
  --auth-timeout-ms <ms>       Time allowed for the site to accept the form (default 30000)
  --auth-header <h>            Send one request header, e.g. "Authorization: Bearer ..."
  --auth-headers-json <json>   Add several headers as a JSON object (or @path to a file)
  --auth-cookie <c>            Install cookies, e.g. "session=abc; csrftoken=xyz"
  --auth-state <file>          Reuse a saved session instead of signing in
  --save-auth-state <file>     Write the session to a file after signing in
  --no-auth                    Never send auth; crawl public pages and skip sign-in walls
  --api <url>                  API base URL (defaults to the stored one)
  --name <name>                Task name shown in the dashboard
  --transport <mode>           Task channel: socket (default) or kafka
  --config <path>              Path to credentials file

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
  --transport <mode>         Task channel: socket (default) or kafka
  --config <path>            Path to credentials file
  --max-jobs <n>             Concurrent jobs this agent runs (default 1, max 16)
  --max-job-ms <ms>          Local execution limit per TEST job (default 120000)
  --max-exploration-ms <ms>  Local execution limit per exploration (default ${DEFAULT_EXPLORE_JOB_MS})
  --progress-interval-ms <ms> Minimum gap between progress frames (default 1000)
  --lease-renew-ms <ms>      Lease renewal interval (default: one third of the lease)
  --out <dir>                Artifact root for dashboard-assigned crawls
  --headed                   Show the browser window while crawling
  --test-steps <n>           Steps in the M3 TEST job (default 5)
  --test-step-delay-ms <ms>  Delay per TEST step (default 200)

Environment Variables:
  LUXRAY_AGENT_TOKEN   Agent authentication token
  LUXRAY_AGENT_ID      Agent unique ID
  LUXRAY_WORKSPACE_ID  Workspace ID
  LUXRAY_WS_URL        WebSocket gateway URL
  LUXRAY_API_URL       API base URL
  LUXRAY_TASK_TRANSPORT Task channel: socket (default) or kafka
  LUXRAY_EMAIL         Account email (non-interactive registration)
  LUXRAY_PASSWORD      Account password (discouraged; prefer --password-stdin)
  LUXRAY_SITE_USERNAME Target-site username for --login-url crawls
  LUXRAY_SITE_PASSWORD Target-site password (discouraged; prefer --password-stdin)
  LUXRAY_AUTH_HEADER   Request header for protected pages ("Name: value")
  LUXRAY_AUTH_COOKIE   Cookie header for protected pages ("name=value; ...")
  LUXRAY_CREDENTIALS_PATH Custom credentials file location

Defaults:
  API: ${DEFAULT_API_URL}
  WS:  ${DEFAULT_WS_URL}
  Local development:
    --url http://localhost:4000 --ws ws://127.0.0.1:4001/v1/agent/socket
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

/** Reads one line from the terminal; used for usernames and confirmations. */
async function askLine(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/** `--flag value` omits the value, so `--flag` alone must not read as a path. */
function flagValue(flags: Record<string, string>, name: string): string | undefined {
  const value = flags[name];
  if (value === undefined || value === '' || value === 'true') return undefined;
  return value;
}

/** Parses one `Name: value` header. The value is never echoed back in errors. */
function parseAuthHeader(raw: string): { name: string; value: string } {
  const index = raw.indexOf(':');
  if (index <= 0) {
    throw new Error('Auth headers must look like "Name: value".');
  }
  const name = raw.slice(0, index).trim();
  const value = raw.slice(index + 1).trim();

  if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) {
    throw new Error(`"${name}" is not a valid HTTP header name.`);
  }
  if (value.length === 0) {
    throw new Error(`Header "${name}" has an empty value.`);
  }
  return { name, value };
}

/** Parses a `name=value; name2=value2` cookie header into context cookies. */
function parseAuthCookies(raw: string): Array<{ name: string; value: string }> {
  const cookies: Array<{ name: string; value: string }> = [];
  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    const index = trimmed.indexOf('=');
    if (index <= 0) {
      throw new Error('Auth cookies must look like "name=value; name2=value2".');
    }
    const name = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();
    if (name.length === 0 || value.length === 0) {
      throw new Error(`Cookie "${name || '(unnamed)'}" has an empty name or value.`);
    }
    cookies.push({ name, value });
  }
  return cookies;
}

/** `--auth-headers-json` accepts an inline object or `@path` to a JSON file. */
function parseAuthHeadersJson(raw: string): Record<string, string> {
  let text = raw;
  if (raw.startsWith('@')) {
    const path = raw.slice(1);
    if (!existsSync(path)) throw new Error(`Auth headers file not found: ${path}`);
    text = readFileSync(path, 'utf8');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`--auth-headers-json is not valid JSON: ${(error as Error).message}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('--auth-headers-json must be a JSON object of header names to values.');
  }

  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new Error(`Header "${name}" must have a non-empty string value.`);
    }
    // Round-trip through the single-header parser so validation is identical.
    const validated = parseAuthHeader(`${name}: ${value}`);
    headers[validated.name] = validated.value;
  }
  return headers;
}

/**
 * Collects the auth material for a terminal-initiated crawl.
 *
 * Nothing here reaches Postgres: a password is typed into the page, a header or
 * cookie is sent with each request, and every value is scrubbed from the
 * artifacts. The only durable trace is the fact that the run was authenticated.
 *
 * An empty answer means an anonymous crawl: public pages only, with sign-in
 * walls marked instead of recorded as content.
 */
async function resolveExploreAuth(
  flags: Record<string, string>,
  startUrl: URL,
  options: { readonly headless: boolean },
): Promise<ExploreAuthOptions | null> {
  const saveStorageStatePath = flagValue(flags, 'save-auth-state');
  const authStatePath = flagValue(flags, 'auth-state');

  if (authStatePath) {
    if (!existsSync(authStatePath)) {
      throw new Error(`--auth-state file not found: ${authStatePath}`);
    }
    return {
      storageStatePath: authStatePath,
      ...(saveStorageStatePath ? { saveStorageStatePath } : {}),
    };
  }

  const loginUrlFlag = flagValue(flags, 'login-url');
  let username = flagValue(flags, 'username') ?? process.env.LUXRAY_SITE_USERNAME ?? '';
  const passwordFromStdin = flags['password-stdin'] === 'true' || flags['password-stdin'] === '';
  const noAuth = flags['no-auth'] === 'true';
  const explicitForm = Boolean(loginUrlFlag || username || passwordFromStdin);

  const headerFlag = flagValue(flags, 'auth-header') ?? process.env.LUXRAY_AUTH_HEADER;
  const headersJsonFlag = flagValue(flags, 'auth-headers-json');
  const cookieFlag = flagValue(flags, 'auth-cookie') ?? process.env.LUXRAY_AUTH_COOKIE;
  const explicitKeys = Boolean(headerFlag || headersJsonFlag || cookieFlag);

  if (explicitForm && explicitKeys) {
    throw new Error(
      'Pass either a form sign-in (--login-url/--username/--password-stdin) or auth keys ' +
        '(--auth-header/--auth-headers-json/--auth-cookie), not both.',
    );
  }

  if (explicitKeys) {
    return buildKeyAuth(headerFlag, headersJsonFlag, cookieFlag, saveStorageStatePath);
  }

  if (!explicitForm) {
    if (noAuth || !process.stdin.isTTY) {
      // Non-interactive with no keys is an anonymous crawl by definition. It is
      // not an error: crawling a public site is the common case.
      return saveStorageStatePath ? { saveStorageStatePath } : null;
    }

    console.log(`
Authentication for ${startUrl.hostname}
  Press Enter to crawl public pages only; pages behind a sign-in wall are skipped.
  Credentials are held by this agent process and never reach the control plane.`);
    const headerLine = await readSecret('Auth header (Name: value, blank = anonymous): ');
    const cookieLine = await readSecret('Auth cookie (name=value; ..., blank = none): ');

    if (headerLine.trim().length === 0 && cookieLine.trim().length === 0) {
      return saveStorageStatePath ? { saveStorageStatePath } : null;
    }
    return buildKeyAuth(
      headerLine.trim() || undefined,
      undefined,
      cookieLine.trim() || undefined,
      saveStorageStatePath,
    );
  }

  let password = '';
  if (passwordFromStdin) {
    password = await readStdin();
  } else if (process.env.LUXRAY_SITE_PASSWORD) {
    password = process.env.LUXRAY_SITE_PASSWORD;
  }

  if (!username) {
    if (!process.stdin.isTTY) {
      throw new Error(
        'A sign-in was requested without a username. Pass --username (or LUXRAY_SITE_USERNAME).',
      );
    }
    username = await askLine('Username or email: ');
  }

  if (!password) {
    if (!process.stdin.isTTY) {
      throw new Error(
        'A sign-in was requested without a password. Use --password-stdin or LUXRAY_SITE_PASSWORD.',
      );
    }
    password = await readSecret('Site password: ');
  }

  if (!username || !password) {
    throw new Error('A username and password are required to sign in.');
  }

  const loginUrl = loginUrlFlag ?? startUrl.toString();
  let parsedLoginUrl: URL;
  try {
    parsedLoginUrl = new URL(loginUrl);
  } catch {
    throw new Error(`--login-url "${loginUrl}" is not an absolute URL.`);
  }
  if (parsedLoginUrl.protocol !== 'http:' && parsedLoginUrl.protocol !== 'https:') {
    throw new Error(`--login-url must be http(s) (got ${parsedLoginUrl.protocol}).`);
  }

  if (saveStorageStatePath) {
    await mkdir(dirname(saveStorageStatePath), { recursive: true });
  }

  return {
    credentials: { username, password },
    loginUrl: parsedLoginUrl.toString(),
    submitTimeoutMs: parsePositiveIntFlag(flags['auth-timeout-ms'], 30_000, 600_000),
    ...(saveStorageStatePath ? { saveStorageStatePath } : {}),
    // A captcha or 2FA prompt cannot be solved by a form fill. When the window
    // is visible the operator finishes it; otherwise the run fails with a clear
    // message instead of crawling the login wall.
    ...(options.headless
      ? {}
      : {
          manualAssist: async (): Promise<void> => {
            console.log(
              '\nFinish the sign-in in the browser window (captcha, two-factor, device approval).',
            );
            await askLine('Press Enter once you are signed in: ');
          },
        }),
  };
}

/**
 * Builds the auth-key answer from flags or prompt lines.
 *
 * A key that was supplied but cannot be parsed is an error, never silently
 * dropped: crawling anonymously after an operator handed over a token would
 * look like the token simply did not work.
 */
function buildKeyAuth(
  header: string | undefined,
  headersJson: string | undefined,
  cookies: string | undefined,
  saveStorageStatePath: string | undefined,
): ExploreAuthOptions {
  const headers: Record<string, string> = {};

  if (headersJson) Object.assign(headers, parseAuthHeadersJson(headersJson));
  if (header) {
    const parsed = parseAuthHeader(header);
    headers[parsed.name] = parsed.value;
  }

  const parsedCookies = cookies ? parseAuthCookies(cookies) : [];
  if (Object.keys(headers).length === 0 && parsedCookies.length === 0) {
    throw new Error('Auth keys were requested but no header or cookie was supplied.');
  }

  return {
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(parsedCookies.length > 0 ? { cookies: parsedCookies } : {}),
    ...(saveStorageStatePath ? { saveStorageStatePath } : {}),
  };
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
  const apiUrl = (flags.url || flags.api || process.env.LUXRAY_API_URL || DEFAULT_API_URL).replace(
    /\/$/,
    '',
  );
  const wsUrl = flags.ws || process.env.LUXRAY_WS_URL || DEFAULT_WS_URL;
  const name = flags.name || process.env.LUXRAY_AGENT_NAME || os.hostname();
  const platform = os.platform() as AgentPlatform;
  const arch = os.arch() as AgentArchitecture;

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
      version: VERSION,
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
      if (err.status === 0) {
        console.error(
          'Check your connection. For a local API, pass ' +
            '--url http://localhost:4000 --ws ws://127.0.0.1:4001/v1/agent/socket.',
        );
      }
    } else {
      console.error(`Registration failed: ${(err as Error).message}`);
    }
    // Let stdin close naturally: forcing the process out while a piped
    // password is still finishing trips a libuv assertion on Windows.
    process.exitCode = 1;
    return;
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
  const apiUrl = (flags.url || flags.api || process.env.LUXRAY_API_URL || DEFAULT_API_URL).replace(
    /\/$/,
    '',
  );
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
  const headless = flags.headed !== 'true';
  const artifactRoot = flags.out ? flags.out : join(os.homedir(), '.luxray', 'runs');
  const transportName = resolveTaskTransportName(flags);
  // Devices use the authenticated agent socket by default. Only a deployment
  // that opts into Kafka needs broker settings, and only then is the streaming
  // config (and its localhost fallback) ever consulted.
  const streamConfig =
    transportName === 'kafka'
      ? streamConfigFromEnv(process.env, {
          clientId: `luxray-agent-${creds.agentId}`,
        })
      : null;

  console.log(`
Starting Luxray Agent:
  Agent ID:   ${creds.agentId}
  Name:       ${creds.name}
  Workspace:  ${creds.workspaceId}
  Gateway:    ${wsUrl}
  Transport:  ${transportName}${streamConfig ? ` (${streamConfig.brokers.join(', ')})` : ' (authenticated socket)'}
  Artifacts:  ${artifactRoot}
`);

  const worker = new ExplorationWorker({ headless });
  const explorationLogger = {
    info: (...args: unknown[]) => console.log(...args),
    warn: (...args: unknown[]) => console.warn(...args),
    error: (...args: unknown[]) => console.error(...args),
    debug: () => {},
  };

  let stream: TaskTransport | null = null;
  const executor = new TaskExecutor({
    agentId: creds.agentId,
    // Reports leave over the selected transport. A transport that is not open
    // returns false, which the executor treats as a transient gap.
    send: (message) => stream?.report(message) ?? false,
    maxConcurrentJobs: parsePositiveIntFlag(flags['max-jobs'], 1, 16),
    maxJobDurationMs: parsePositiveIntFlag(flags['max-job-ms'], 120_000, 86_400_000),
    explorationMaxDurationMs: parsePositiveIntFlag(
      flags['max-exploration-ms'],
      DEFAULT_EXPLORE_JOB_MS,
      86_400_000,
    ),
    progressIntervalMs: parsePositiveIntFlag(flags['progress-interval-ms'], 1_000, 60_000),
    leaseRenewIntervalMs: flags['lease-renew-ms']
      ? parsePositiveIntFlag(flags['lease-renew-ms'], 30_000, 86_400_000)
      : undefined,
    // Dashboard-assigned EXPLORATION tasks run in the same isolated browser
    // worker the terminal `explore` command uses.
    explorationRunner: createExplorationRunner(worker, {
      artifactRoot,
      headless,
      logger: explorationLogger,
      onPage: (page) => {
        // A dashboard sees the crawl while it runs instead of after it ends.
        stream?.publishPage(page);
      },
    }),
    // The TEST job exists so dispatch, cancellation and timeouts can be
    // exercised without a browser.
    testSteps: flags['test-steps']
      ? parsePositiveIntFlag(flags['test-steps'], 5, 10_000)
      : undefined,
    testStepDelayMs: flags['test-step-delay-ms']
      ? parseNonNegativeIntFlag(flags['test-step-delay-ms'], 200, 60_000)
      : undefined,
  });

  const taskHandlers: TaskStreamHandlers = {
    onOffer: (msg) => executor.handleOffer(msg),
    onCancel: (msg) => executor.handleCancel(msg),
    onPause: (msg) => executor.handlePause(msg),
    onRenewed: (msg) => executor.handleRenewed(msg),
    onNack: (msg) => executor.handleNack(msg),
  };

  const client = new AgentClient({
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
  });

  stream =
    transportName === 'kafka'
      ? new TaskStream({
          // resolveTaskTransportName only allows kafka when the config exists.
          config: streamConfig!,
          agentId: creds.agentId,
          workspaceId: creds.workspaceId,
          handlers: taskHandlers,
          logger: explorationLogger,
        })
      : new SocketTaskStream({
          client,
          handlers: taskHandlers,
          logger: explorationLogger,
        });

  let stopping = false;
  const shutdown = (): void => {
    if (stopping) return;
    stopping = true;
    console.log('\nShutting down agent gracefully...');
    void (async () => {
      // Abort in-flight jobs first so the server sees the lease abandoned
      // rather than a completion that races the disconnect.
      await executor.shutdown().catch(() => {});
      // Flush the terminal report before the process disappears; the socket
      // only needs to close after that.
      await stream?.close().catch(() => {});
      await client.disconnect();
      await worker.dispose().catch(() => {});
      process.exit(0);
    })();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  try {
    // The socket authenticates the device, so it connects first for both
    // transports: a revoked token must fail before any task traffic starts.
    await client.connect();
  } catch (err) {
    console.error(`Failed to connect to the agent gateway: ${(err as Error).message}`);
    await client.disconnect().catch(() => {});
    await worker.dispose().catch(() => {});
    process.exitCode = 1;
    return;
  }

  try {
    await stream.connect();
  } catch (err) {
    const hint =
      transportName === 'kafka'
        ? ' Start it with `docker compose up -d kafka` or point KAFKA_BROKERS at a broker; the default socket transport needs neither.'
        : '';
    console.error(`Cannot start the ${transportName} task transport: ${(err as Error).message}.${hint}`);
    await client.disconnect().catch(() => {});
    await worker.dispose().catch(() => {});
    process.exitCode = 1;
    return;
  }

  console.log('Agent is online and waiting for exploration tasks.\nPress Ctrl+C to stop.');
}

async function handleExplore(
  positionals: readonly string[],
  flags: Record<string, string>,
): Promise<void> {
  const rawUrl = positionals[0];
  if (!rawUrl) {
    console.error('Usage: luxray-agent explore <url> [options]');
    console.error('Example: luxray-agent explore https://example.com --max-pages 20');
    process.exit(1);
  }

  let startUrl: URL;
  try {
    startUrl = new URL(rawUrl);
  } catch {
    console.error(`Error: "${rawUrl}" is not an absolute URL.`);
    process.exit(1);
  }
  if (startUrl.protocol !== 'http:' && startUrl.protocol !== 'https:') {
    console.error(`Error: only http(s) URLs can be explored (got ${startUrl.protocol}).`);
    process.exit(1);
  }

  const creds = await CredentialVault.loadCredentials(flags.config);
  if (!creds) {
    console.error(`
No valid agent credentials found.
Register or import this agent first:
  npx luxray-agent register
  npx luxray-agent login
`);
    process.exit(1);
  }

  const hostname = startUrl.hostname.toLowerCase();
  const allowedDomains = flags['allowed-domains']
    ? flags['allowed-domains']
        .split(',')
        .map((domain) => domain.trim().toLowerCase())
        .filter((domain) => domain.length > 0)
    : [hostname];
  if (allowedDomains.length === 0) {
    console.error('Error: --allowed-domains did not contain a single hostname.');
    process.exit(1);
  }

  const maxPages = parsePositiveIntFlag(flags['max-pages'], DEFAULT_EXPLORE_MAX_PAGES, 1_000);
  const maxDepth = parsePositiveIntFlag(flags['max-depth'], DEFAULT_EXPLORE_MAX_DEPTH, 10);
  const maxJobMs = parsePositiveIntFlag(flags['max-job-ms'], DEFAULT_EXPLORE_JOB_MS, 3_600_000);
  const includeSubdomains = flags['include-subdomains'] === 'true';
  const includeSecrets = flags['include-secrets'] === 'true';
  const headless = flags.headed !== 'true';
  const artifactRoot = flags.out
    ? flags.out
    : join(os.homedir(), '.luxray', 'runs');
  const apiUrl = (flags.api || flags.url || creds.apiUrl).replace(/\/$/, '');
  const wsUrl = flags.ws || creds.wsUrl;
  const transportName = resolveTaskTransportName(flags);
  const streamConfig =
    transportName === 'kafka'
      ? streamConfigFromEnv(process.env, {
          clientId: `luxray-agent-${creds.agentId}`,
        })
      : null;

  // Ask before touching the network or the control plane: a crawl that needs a
  // session should fail here, at the prompt, not 13 pages into a login wall.
  const auth = await resolveExploreAuth(flags, startUrl, { headless });

  // Warn before touching credentials: this changes what lands on disk.
  if (includeSecrets) {
    console.warn(
      '[SECURITY WARNING] --include-secrets keeps Authorization/Cookie headers in the run artifacts.',
    );
  }
  if (auth?.saveStorageStatePath) {
    console.warn(
      `[SECURITY WARNING] --save-auth-state writes live session cookies to ${auth.saveStorageStatePath}.`,
    );
  }

  const signInLine = auth?.credentials
    ? `${auth.loginUrl} (credentials used once, not stored)`
    : auth?.headers || auth?.cookies
      ? [
          auth.headers ? `${Object.keys(auth.headers).length} header(s)` : null,
          auth.cookies ? `${auth.cookies.length} cookie(s)` : null,
        ]
          .filter((part): part is string => part !== null)
          .join(' + ') + ' (used for this run, not stored)'
      : auth?.storageStatePath
        ? `saved session from ${auth.storageStatePath}`
        : 'none (public crawl)';

  console.log(`
Luxray exploration
  Start URL:    ${startUrl.toString()}
  Scope:        ${allowedDomains.join(', ')}${includeSubdomains ? ' (including subdomains)' : ''}
  Limits:       ${maxPages} pages, depth ${maxDepth}, ${Math.round(maxJobMs / 1000)}s
  Artifacts:    ${artifactRoot}
  Browser:      ${headless ? 'headless' : 'visible'}
  Sign-in:      ${signInLine}
  Transport:    ${transportName}${streamConfig ? ` (${streamConfig.brokers.join(', ')})` : ' (authenticated socket)'}
  Agent:        ${creds.agentId}
`);

  const worker = new ExplorationWorker({ headless });
  const logger = {
    info: (...args: unknown[]) => console.log(...args),
    warn: (...args: unknown[]) => console.warn(...args),
    error: (...args: unknown[]) => console.error(...args),
    debug: () => {},
  };

  let targetTaskId: string | null = null;
  let settleTargetTask: (taskId: string | null) => void = () => {};
  // The offer can beat the HTTP response that carries the task id. The sign-in
  // binding waits on this instead of reading a variable that may still be null.
  const targetTask = new Promise<string | null>((resolve) => {
    settleTargetTask = resolve;
  });
  let lastOutcome: ExplorationOutcome | null = null;
  let jobSettled = false;
  // Assigned from a socket callback after `finished` resolves, so it is read
  // through a function: TypeScript would otherwise narrow the variable to null.
  const terminalState: { rejection: AgentTaskNackMessage | null } = { rejection: null };
  const getTerminalRejection = (): AgentTaskNackMessage | null => terminalState.rejection;
  let resolveFinished: (info: JobFinishedInfo) => void = () => {};
  const finished = new Promise<JobFinishedInfo>((resolve) => {
    resolveFinished = resolve;
  });

  let stream: TaskTransport | null = null;
  const executor = new TaskExecutor({
    agentId: creds.agentId,
    send: (message) => stream?.report(message) ?? false,
    maxConcurrentJobs: 1,
    maxJobDurationMs: maxJobMs,
    explorationMaxDurationMs: maxJobMs,
    explorationRunner: createExplorationRunner(worker, {
      artifactRoot,
      headless,
      includeSecrets,
      // Only the task this command created may use the operator's session; a
      // stale queued task assigned to this agent must not inherit it.
      auth: auth
        ? {
            ...auth,
            appliesTo: async (taskId) => taskId === (await targetTask),
          }
        : undefined,
      logger,
      onPage: (page) => {
        stream?.publishPage(page);
      },
      onFinished: (result) => {
        lastOutcome = result.outcome;
      },
    }),
    onJobFinished: (info) => {
      // Unrelated tasks assigned to this agent may also come through; only the
      // one this command created decides when the command ends.
      if (targetTaskId !== null && info.taskId === targetTaskId) {
        jobSettled = true;
        resolveFinished(info);
      }
    },
    logger: {
      info: (...args: unknown[]) => console.log(...args),
      warn: (...args: unknown[]) => console.warn(...args),
      error: (...args: unknown[]) => console.error(...args),
      debug: () => {},
    },
  });

  const taskHandlers: TaskStreamHandlers = {
    onOffer: (msg) => executor.handleOffer(msg),
    onCancel: (msg) => executor.handleCancel(msg),
    onPause: (msg) => executor.handlePause(msg),
    onRenewed: (msg) => executor.handleRenewed(msg),
    onNack: (msg) => {
      executor.handleNack(msg);
      // The executor has already removed a settled job, so a rejection that
      // lands just after the terminal frame would otherwise be invisible.
      if (msg.taskId === targetTaskId && !msg.retryable) {
        terminalState.rejection = msg;
      }
    },
  };

  const client = new AgentClient({
    wsUrl,
    agentId: creds.agentId,
    token: creds.token,
    onRevoked: (msg) => {
      console.error(`\nAgent credentials revoked: ${msg.reason}. Exiting.`);
      executor.failActiveJobs('Agent credentials were revoked during the run.');
      void executor.shutdown().finally(() => process.exit(1));
    },
    onDisconnect: (code) => {
      if (code === 4401) {
        console.error('\nAuthentication failed: credentials invalid or revoked. Exiting.');
        void executor.shutdown().finally(() => process.exit(1));
      }
    },
  });

  stream =
    transportName === 'kafka'
      ? new TaskStream({
          config: streamConfig!,
          agentId: creds.agentId,
          workspaceId: creds.workspaceId,
          handlers: taskHandlers,
          logger,
        })
      : new SocketTaskStream({
          client,
          handlers: taskHandlers,
          logger,
        });

  let stopping = false;
  const interrupt = (): void => {
    if (stopping) return;
    stopping = true;
    console.error('\nStopped by the operator; reporting the failure to the control plane...');
    void (async () => {
      executor.failActiveJobs('Stopped by the operator (Ctrl+C).');
      await executor.shutdown().catch(() => {});
      // Flush the failure frame before the process disappears.
      await stream?.close().catch(() => {});
      await client.disconnect();
      await worker.dispose().catch(() => {});
      process.exit(130);
    })();
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);

  let exitCode = 0;

  try {
    // The socket authenticates the device, so it connects first for both
    // transports: a revoked token must fail before any task is created.
    await client.connect();
  } catch (err) {
    console.error(`Failed to connect to the agent gateway: ${(err as Error).message}`);
    await client.disconnect().catch(() => {});
    await worker.dispose().catch(() => {});
    process.exit(1);
  }

  try {
    await stream.connect();
  } catch (err) {
    const hint =
      transportName === 'kafka'
        ? ' Start it with `docker compose up -d kafka` or point KAFKA_BROKERS at a broker; the default socket transport needs neither.'
        : '';
    console.error(`Cannot start the ${transportName} task transport: ${(err as Error).message}.${hint}`);
    await client.disconnect().catch(() => {});
    await worker.dispose().catch(() => {});
    process.exit(1);
  }

  try {
    console.log(`Connected as agent ${creds.agentId}. Creating the exploration task...`);

    const { task } = await createAgentExplorationTask(httpFetch, apiUrl, creds.token, {
      startUrl: startUrl.toString(),
      jobType: 'EXPLORATION',
      name: flags.name,
      scope: {
        allowedDomains,
        includeSubdomains,
        maxPages,
        maxDepth,
      },
    });
    targetTaskId = task.id;
    settleTargetTask(task.id);
    console.log(`Task ${task.id} created and assigned. Watching the crawl:\n`);

    // Only the handoff is time-boxed. A crawl's duration is bounded by
    // --max-job-ms, so a slow site is allowed to finish instead of being
    // killed by a watchdog that was only meant to catch a missing offer.
    const start = await executor.waitForJobStarted(task.id, OFFER_WAIT_MS);
    if (start === 'timeout') {
      console.error(
        `The API did not hand task ${task.id} to this agent within ` +
          `${Math.round(OFFER_WAIT_MS / 1000)}s. It keeps its lease, which will expire and ` +
          'return the task to the queue; check that the gateway is reachable.',
      );
      exitCode = 1;
    } else {
      const result = await finished;

      if (result.outcome === 'completed') {
        // Keep the socket and its task handler alive briefly. The control
        // plane applies the completion asynchronously and answers a rejection
        // with a nack; exiting on the send alone can leave the task RUNNING.
        await new Promise((resolve) => setTimeout(resolve, TERMINAL_SETTLE_MS));
        const rejection = getTerminalRejection();
        if (rejection) {
          console.error(
            `\nThe control plane rejected the completion: ` +
              `${rejection.code} — ${rejection.message}`,
          );
          exitCode = 1;
        } else {
          printExplorationSummary(lastOutcome);
          exitCode = 0;
        }
      } else if (result.outcome === 'stopped') {
        console.error(`\nExploration stopped (${result.stopReason ?? 'unknown reason'}).`);
        exitCode = 130;
      } else {
        console.error(`\nExploration failed: ${result.error ?? 'unknown error'}`);
        exitCode = 1;
      }
    }
  } catch (err) {
    if (err instanceof LuxrayApiError) {
      console.error(`Could not create the exploration task: ${err.message}`);
    } else {
      console.error(`Exploration aborted: ${(err as Error).message}`);
    }
    exitCode = 1;
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    // A job that started before the task was created must not wait forever.
    settleTargetTask(targetTaskId);

    // Walking away from a task the server still believes is running must be
    // reported: otherwise the dashboard shows a phantom RUNNING job until the
    // lease expires and the queue silently retries it.
    if (targetTaskId !== null && !jobSettled && executor.getRunningJobCount() > 0) {
      executor.failActiveJobs('The agent stopped before the crawl finished.');
    }

    await executor.shutdown().catch(() => {});
    // Flushes the terminal frame; without this the DB can keep saying RUNNING
    // while the command exits successfully.
    await stream?.close().catch(() => {});
    await client.disconnect();
    await worker.dispose().catch(() => {});
  }

  process.exit(exitCode);
}

function printExplorationSummary(outcome: ExplorationOutcome | null): void {
  if (!outcome) {
    console.log('\nExploration completed.');
    return;
  }

  const summary = outcome.run.summary;
  console.log(`
Exploration completed.
  Pages visited:      ${summary.pagesVisited}
  Pages failed:       ${summary.pagesFailed}
  Duplicate templates: ${summary.duplicatePages}
  Requests captured:  ${outcome.transactionsCaptured}
  Links discovered:   ${summary.linksDiscovered}
  Frontier remaining: ${summary.frontierRemaining}
  Duration:           ${(summary.durationMs / 1000).toFixed(1)}s
  Artifacts:          ${outcome.paths.dir}
`);
  if (summary.truncatedByLimit) {
    console.log(
      `  Note: stopped by a limit with ${summary.frontierRemaining} URL(s) still queued. ` +
        'Raise --max-pages/--max-depth or --max-job-ms to go further.',
    );
  }

  const authentication = summary.authentication;
  if (authentication) {
    const parts: string[] = [authentication.strategy];
    if (authentication.loginUrl) parts.push(`at ${authentication.loginUrl}`);
    if (authentication.headers > 0) parts.push(`${authentication.headers} header(s)`);
    if (authentication.cookies !== null) parts.push(`${authentication.cookies} cookie(s)`);
    console.log(`  Auth:               ${parts.join(', ')}`);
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
  const args = process.argv.slice(2);
  if (args.includes('-v') || args.includes('--version') || args[0] === 'version') {
    console.log(`luxray-agent ${VERSION}`);
    return;
  }

  const { command, flags, positionals } = parseArgs(args);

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
    case 'explore':
      await handleExplore(positionals, flags);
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
      printHelp();
      break;
    default:
      printHelp();
      // An unknown command is an operator mistake, so it is not a success.
      process.exitCode = 1;
      break;
  }
}

main().catch((err) => {
  console.error('Fatal agent error:', err);
  process.exit(1);
});
