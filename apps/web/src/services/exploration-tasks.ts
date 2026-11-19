import type {
  ExplorationTask,
  ExplorationTaskEvent,
  ExplorationTaskPage,
  ExplorationTaskReport,
} from "@luxray/shared";
import { DASHBOARD_API_URL } from "@/lib/api-url";

/**
 * Failure carrying the HTTP status, so a view can distinguish "this task does
 * not exist" from "your session expired" from "the API is down".
 */
export class ExplorationApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ExplorationApiError";
  }

  get isAuthenticationError(): boolean {
    return this.status === 401 || this.status === 403;
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }
}

/** `GET .../tasks/:taskId` — the task plus its append-only event history. */
export interface ExplorationTaskDetail {
  readonly task: ExplorationTask;
  readonly events: readonly ExplorationTaskEvent[];
}

/**
 * Everything the task page renders, read from three endpoints that all defer
 * to the same Postgres rows. Pages and the report are separate reads on
 * purpose: the report is metadata and never embeds the page list.
 */
export interface ExplorationTaskSnapshot {
  readonly detail: ExplorationTaskDetail;
  readonly report: ExplorationTaskReport | null;
  readonly pages: readonly ExplorationTaskPage[];
}

interface RequestContext {
  readonly accessToken: string;
  readonly apiUrl?: string;
  readonly signal?: AbortSignal;
}

interface SnapshotRequest extends RequestContext {
  readonly workspaceId: string;
  readonly taskId: string;
}

async function readErrorMessage(response: Response): Promise<string | null> {
  try {
    const body = (await response.json()) as { message?: unknown };
    if (typeof body?.message === "string" && body.message.length > 0) {
      return body.message;
    }
    if (Array.isArray(body?.message) && typeof body.message[0] === "string") {
      return body.message[0];
    }
    return null;
  } catch {
    return null;
  }
}

function describeFailure(status: number, detail: string | null): string {
  if (status === 401) return "Your session expired. Sign in again to view this task.";
  if (status === 403) return "You do not have access to this workspace or task.";
  if (status === 404) return "This exploration task does not exist in this workspace.";
  if (detail) return detail;
  if (status >= 500) return `The Luxray API failed to answer (HTTP ${status}).`;
  return `Request failed (HTTP ${status}).`;
}

async function requestJson<T>(
  path: string,
  { accessToken, apiUrl = DASHBOARD_API_URL, signal }: RequestContext,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${apiUrl}${path}`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
      cache: "no-store",
      signal,
    });
  } catch (error) {
    // Aborts are control flow, not a transport failure the user needs to read.
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ExplorationApiError(
      0,
      `Could not reach the Luxray API at ${apiUrl}.`,
    );
  }

  if (!response.ok) {
    throw new ExplorationApiError(
      response.status,
      describeFailure(response.status, await readErrorMessage(response)),
    );
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new ExplorationApiError(
      response.status,
      "The Luxray API returned a response the dashboard could not read.",
    );
  }
}

function taskPath(workspaceId: string, taskId: string): string {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/tasks/${encodeURIComponent(taskId)}`;
}

export async function fetchExplorationTaskDetail(
  request: SnapshotRequest,
): Promise<ExplorationTaskDetail> {
  const data = await requestJson<{
    task?: ExplorationTask;
    events?: ExplorationTaskEvent[];
  }>(taskPath(request.workspaceId, request.taskId), request);

  if (!data?.task || data.task.id !== request.taskId) {
    throw new ExplorationApiError(
      502,
      "The Luxray API returned an unexpected task payload.",
    );
  }

  return {
    task: data.task,
    events: Array.isArray(data.events) ? data.events : [],
  };
}

export async function fetchExplorationTaskReport(
  request: SnapshotRequest,
): Promise<ExplorationTaskReport | null> {
  const data = await requestJson<{ report?: ExplorationTaskReport | null }>(
    `${taskPath(request.workspaceId, request.taskId)}/report`,
    request,
  );

  return data?.report ?? null;
}

export async function fetchExplorationTaskPages(
  request: SnapshotRequest,
): Promise<readonly ExplorationTaskPage[]> {
  const data = await requestJson<{ pages?: ExplorationTaskPage[] }>(
    `${taskPath(request.workspaceId, request.taskId)}/pages`,
    request,
  );

  const pages = Array.isArray(data?.pages) ? data.pages : [];
  // The server already orders by visit sequence; sorting keeps the table
  // honest if a future endpoint paginates or reorders.
  return [...pages].sort((left, right) => left.sequence - right.sequence);
}

export async function fetchExplorationTaskSnapshot(
  request: SnapshotRequest,
): Promise<ExplorationTaskSnapshot> {
  const { workspaceId, taskId, accessToken, apiUrl, signal } = request;
  const shared = { accessToken, apiUrl, signal };

  const [detail, report, pages] = await Promise.all([
    fetchExplorationTaskDetail({ workspaceId, taskId, ...shared }),
    fetchExplorationTaskReport({ workspaceId, taskId, ...shared }),
    fetchExplorationTaskPages({ workspaceId, taskId, ...shared }),
  ]);

  return { detail, report, pages };
}
