import type {
  AdminBusinessReport,
  AdminDeletedResponse,
  AdminNotificationInput,
  AdminNotificationResponse,
  AdminNotificationsResponse,
  AdminNotificationUpdateRequest,
  AdminUserListResponse,
  AdminUserResponse,
  PublicNotificationsResponse,
} from "@luxray/shared";
import { DASHBOARD_API_URL } from "@/lib/api-url";

/**
 * Failure carrying the HTTP status.
 *
 * Every admin route answers `404` to a caller that is not a configured
 * administrator, so a `404` here means either "not an administrator" or "the
 * record is gone" — the API's message is the only way to tell them apart.
 */
export class AdminApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "AdminApiError";
  }

  get isAuthenticationError(): boolean {
    return this.status === 401 || this.status === 403;
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }
}

interface AdminRequestContext {
  readonly accessToken: string;
  readonly apiUrl?: string;
  readonly signal?: AbortSignal;
}

interface RequestOptions {
  readonly method?: "GET" | "POST";
  readonly body?: unknown;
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
  if (detail) return detail;
  if (status === 404) return "This administration surface is not available.";
  if (status === 401 || status === 403) return "Your session is no longer valid.";
  if (status >= 500) return `The Luxray API failed to answer (HTTP ${status}).`;
  return `Request failed (HTTP ${status}).`;
}

async function requestJson<T>(
  path: string,
  options: RequestOptions,
  { accessToken, apiUrl = DASHBOARD_API_URL, signal }: AdminRequestContext,
): Promise<T> {
  const hasBody = options.body !== undefined;

  let response: Response;
  try {
    response = await fetch(`${apiUrl}${path}`, {
      method: options.method ?? "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
        ...(hasBody ? { "Content-Type": "application/json" } : {}),
      },
      body: hasBody ? JSON.stringify(options.body) : undefined,
      cache: "no-store",
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new AdminApiError(0, `Could not reach the Luxray API at ${apiUrl}.`);
  }

  if (!response.ok) {
    throw new AdminApiError(
      response.status,
      describeFailure(response.status, await readErrorMessage(response)),
    );
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new AdminApiError(
      response.status,
      "The Luxray API returned a response the dashboard could not read.",
    );
  }
}

export interface ListAdminUsersOptions {
  readonly search?: string;
  readonly limit?: number;
  readonly offset?: number;
}

/** `GET /v1/admin/users` — every account, newest first. */
export async function listAdminUsers(
  request: AdminRequestContext,
  options: ListAdminUsersOptions = {},
): Promise<AdminUserListResponse> {
  const query = new URLSearchParams();
  const search = options.search?.trim() ?? "";
  if (search.length > 0) query.set("search", search);
  if (options.limit !== undefined) query.set("limit", String(options.limit));
  if (options.offset !== undefined) query.set("offset", String(options.offset));

  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  const data = await requestJson<AdminUserListResponse>(
    `/v1/admin/users${suffix}`,
    {},
    request,
  );

  return {
    users: Array.isArray(data?.users) ? data.users : [],
    total: typeof data?.total === "number" ? data.total : 0,
  };
}

/** `POST /v1/admin/users/:userId/status` — disable or re-enable an account. */
export async function setAdminUserDisabled(
  request: AdminRequestContext,
  userId: string,
  disabled: boolean,
): Promise<AdminUserResponse> {
  return requestJson<AdminUserResponse>(
    `/v1/admin/users/${encodeURIComponent(userId)}/status`,
    { method: "POST", body: { disabled } },
    request,
  );
}

/** `GET /v1/admin/notifications` — every notification, including paused ones. */
export async function listAdminNotifications(
  request: AdminRequestContext,
): Promise<AdminNotificationsResponse> {
  const data = await requestJson<AdminNotificationsResponse>(
    "/v1/admin/notifications",
    {},
    request,
  );
  return { notifications: Array.isArray(data?.notifications) ? data.notifications : [] };
}

export async function createAdminNotification(
  request: AdminRequestContext,
  input: AdminNotificationInput,
): Promise<AdminNotificationResponse> {
  return requestJson<AdminNotificationResponse>(
    "/v1/admin/notifications",
    { method: "POST", body: input },
    request,
  );
}

export async function updateAdminNotification(
  request: AdminRequestContext,
  notificationId: string,
  input: AdminNotificationUpdateRequest,
): Promise<AdminNotificationResponse> {
  return requestJson<AdminNotificationResponse>(
    `/v1/admin/notifications/${encodeURIComponent(notificationId)}`,
    { method: "POST", body: input },
    request,
  );
}

export async function deleteAdminNotification(
  request: AdminRequestContext,
  notificationId: string,
): Promise<AdminDeletedResponse> {
  return requestJson<AdminDeletedResponse>(
    `/v1/admin/notifications/${encodeURIComponent(notificationId)}/delete`,
    { method: "POST" },
    request,
  );
}

export interface AdminReportQuery {
  /** Epoch milliseconds. Omitted by the API when both bounds are absent. */
  readonly from?: number;
  readonly to?: number;
}

/**
 * Message for a failed admin call. Shared by the panels so one failure never
 * reads differently in two places.
 */
export function describeAdminError(error: unknown): string {
  if (error instanceof AdminApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return "The request failed.";
}

/** `GET /v1/admin/reports` — aggregates over a closed range of UTC days. */
export async function fetchAdminReport(
  request: AdminRequestContext,
  query: AdminReportQuery = {},
): Promise<AdminBusinessReport> {
  const params = new URLSearchParams();
  if (query.from !== undefined) params.set("from", String(query.from));
  if (query.to !== undefined) params.set("to", String(query.to));

  const suffix = params.size > 0 ? `?${params.toString()}` : "";
  return requestJson<AdminBusinessReport>(`/v1/admin/reports${suffix}`, {}, request);
}

/**
 * `GET /v1/notifications/active` — public, unauthenticated.
 *
 * Called from the homepage on mount. Any failure is swallowed by the caller:
 * a missing banner is a worse experience than a broken landing page, but only
 * slightly, and never worth an error dialog.
 */
export async function fetchActiveNotifications(
  options: { readonly apiUrl?: string; readonly signal?: AbortSignal } = {},
): Promise<PublicNotificationsResponse> {
  const { apiUrl = DASHBOARD_API_URL, signal } = options;

  let response: Response;
  try {
    response = await fetch(`${apiUrl}/v1/notifications/active`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new AdminApiError(0, `Could not reach the Luxray API at ${apiUrl}.`);
  }

  if (!response.ok) {
    throw new AdminApiError(response.status, "Notifications are unavailable.");
  }

  const data = (await response.json().catch(() => null)) as PublicNotificationsResponse | null;
  return { notifications: Array.isArray(data?.notifications) ? data.notifications : [] };
}
