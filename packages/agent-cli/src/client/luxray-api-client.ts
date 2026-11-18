import type {
  AgentArchitecture,
  AgentPlatform,
  ExplorationJobType,
  ExplorationTask,
  ExplorationTaskScope,
  LoginResponse,
  RegisterAgentResponse,
} from '@luxray/shared';

/**
 * Minimal HTTP client for the Luxray API.
 *
 * Kept separate from the CLI entry point so the authentication and
 * registration flows can be tested without spawning a process or a server.
 * `fetch` is injected for exactly that reason.
 */

export interface HttpResponseLike {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export interface RequestOptionsLike {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export type FetchLike = (url: string, init: RequestOptionsLike) => Promise<HttpResponseLike>;

export class LuxrayApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'LuxrayApiError';
  }
}

export interface RegisterAgentPayload {
  readonly name: string;
  readonly platform: AgentPlatform | string;
  readonly arch: AgentArchitecture | string;
  readonly version: string;
  readonly metadata?: Record<string, unknown>;
}

function normalizeBaseUrl(apiUrl: string): string {
  return apiUrl.replace(/\/+$/, '');
}

async function postJson<T>(
  fetchImpl: FetchLike,
  url: string,
  body: unknown,
  accessToken?: string,
): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`;
  }

  let response: HttpResponseLike;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new LuxrayApiError(0, `Could not reach ${url}: ${(err as Error).message}`);
  }

  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.text()).trim();
    } catch {
      // A failure to read the error body must not hide the status code.
    }
    throw new LuxrayApiError(
      response.status,
      `HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
    );
  }

  return (await response.json()) as T;
}

/**
 * Exchanges user credentials for a short-lived access token.
 * This is the only way the CLI obtains authority to act on a workspace.
 */
export function login(
  fetchImpl: FetchLike,
  apiUrl: string,
  email: string,
  password: string,
): Promise<LoginResponse> {
  return postJson<LoginResponse>(fetchImpl, `${normalizeBaseUrl(apiUrl)}/v1/auth/login`, {
    email,
    password,
  });
}

/**
 * Registers a local agent. The workspace is part of the URL and is authorized
 * by the bearer token; it is deliberately NOT sent in the body (the API
 * rejects unknown body properties).
 */
export function registerAgent(
  fetchImpl: FetchLike,
  apiUrl: string,
  workspaceId: string,
  accessToken: string,
  payload: RegisterAgentPayload,
): Promise<RegisterAgentResponse> {
  return postJson<RegisterAgentResponse>(
    fetchImpl,
    `${normalizeBaseUrl(apiUrl)}/v1/workspaces/${encodeURIComponent(workspaceId)}/agents/register`,
    payload,
    accessToken,
  );
}

export interface CreateAgentTaskPayload {
  readonly startUrl: string;
  readonly jobType?: ExplorationJobType;
  readonly name?: string;
  readonly scope?: ExplorationTaskScope;
  readonly maxAttempts?: number;
}

/**
 * Asks the control plane to run a URL the operator typed in the terminal.
 *
 * Authenticated with the agent token rather than a user session: the machine
 * issuing the command may not have one, and the task it creates is leased to
 * that same agent in the same request.
 */
export function createAgentExplorationTask(
  fetchImpl: FetchLike,
  apiUrl: string,
  agentToken: string,
  payload: CreateAgentTaskPayload,
): Promise<{ task: ExplorationTask }> {
  return postJson<{ task: ExplorationTask }>(
    fetchImpl,
    `${normalizeBaseUrl(apiUrl)}/v1/agent/tasks/explore`,
    payload,
    agentToken,
  );
}
