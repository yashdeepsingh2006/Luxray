import type {
  AdminReportStatusSlice,
  AdminReportTotals,
  AdminReportWorkspaceSlice,
  PlatformNotification,
  PlatformNotificationTone,
} from '@luxray/shared';

export const ADMIN_REPOSITORY = Symbol('ADMIN_REPOSITORY');

/** An account row as platform administration reads it. */
export interface AdminUserRecord {
  readonly id: string;
  readonly email: string;
  readonly createdAt: number;
  readonly disabledAt: number | null;
  readonly workspaceCount: number;
}

export interface ListAdminUsersInput {
  /** Literal, case-insensitive substring; null lists every account. */
  readonly search: string | null;
  readonly limit: number;
  readonly offset: number;
}

export interface ListAdminUsersResult {
  readonly users: readonly AdminUserRecord[];
  readonly total: number;
}

/**
 * Raw aggregate pieces. Daily series are sparse — days with no activity are
 * absent — and the service fills the closed range so the report never hides a
 * quiet day.
 */
export interface AdminReportSnapshot {
  readonly totals: AdminReportTotals;
  readonly taskStatusBreakdown: readonly AdminReportStatusSlice[];
  readonly dailyTasks: readonly { readonly date: string; readonly count: number }[];
  readonly dailyPages: readonly { readonly date: string; readonly count: number }[];
  readonly topWorkspaces: readonly AdminReportWorkspaceSlice[];
}

/**
 * Partial notification update. `undefined` means "leave unchanged"; `null` on
 * a window field means "remove that bound".
 */
export interface NotificationPatch {
  readonly title?: string;
  readonly body?: string;
  readonly tone?: PlatformNotificationTone;
  readonly isActive?: boolean;
  readonly startsAt?: number | null;
  readonly endsAt?: number | null;
}

export interface AdminRepository {
  listUsers(input: ListAdminUsersInput): Promise<ListAdminUsersResult>;
  setUserDisabled(userId: string, disabledAt: number | null): Promise<AdminUserRecord | null>;

  listNotifications(): Promise<readonly PlatformNotification[]>;
  findNotificationById(id: string): Promise<PlatformNotification | null>;
  createNotification(
    notification: PlatformNotification,
    createdByUserId: string,
  ): Promise<PlatformNotification>;
  updateNotification(id: string, patch: NotificationPatch): Promise<PlatformNotification | null>;
  deleteNotification(id: string): Promise<boolean>;
  listActiveNotifications(now: number): Promise<readonly PlatformNotification[]>;

  getBusinessReport(from: number, to: number): Promise<AdminReportSnapshot>;
}
