import type { PlatformNotification } from '@luxray/shared';
import type {
  AdminReportSnapshot,
  AdminRepository,
  AdminUserRecord,
  ListAdminUsersInput,
  ListAdminUsersResult,
  NotificationPatch,
} from './admin.repository';

export const EMPTY_REPORT_SNAPSHOT: AdminReportSnapshot = {
  totals: {
    users: 0,
    newUsers: 0,
    disabledUsers: 0,
    workspaces: 0,
    agents: 0,
    connectedAgents: 0,
    tasks: 0,
    completedTasks: 0,
    failedTasks: 0,
    pagesObserved: 0,
    pagesWithErrors: 0,
    authRequiredPages: 0,
    transactions: 0,
    openApiSpecs: 0,
    openApiEndpoints: 0,
  },
  taskStatusBreakdown: [],
  dailyTasks: [],
  dailyPages: [],
  topWorkspaces: [],
};

export interface InMemoryAdminSeed {
  readonly users?: readonly AdminUserRecord[];
  readonly notifications?: readonly PlatformNotification[];
  readonly report?: AdminReportSnapshot;
}

/** Deterministic adapter for unit tests; no PostgreSQL involved. */
export class InMemoryAdminRepository implements AdminRepository {
  private readonly users = new Map<string, AdminUserRecord>();
  private readonly notifications = new Map<string, PlatformNotification>();
  private reportSnapshot: AdminReportSnapshot;

  constructor(seed: InMemoryAdminSeed = {}) {
    for (const user of seed.users ?? []) this.users.set(user.id, user);
    for (const notification of seed.notifications ?? []) {
      this.notifications.set(notification.id, notification);
    }
    this.reportSnapshot = seed.report ?? EMPTY_REPORT_SNAPSHOT;
  }

  public setReportSnapshot(snapshot: AdminReportSnapshot): void {
    this.reportSnapshot = snapshot;
  }

  public async listUsers(input: ListAdminUsersInput): Promise<ListAdminUsersResult> {
    const search = input.search?.toLowerCase() ?? null;
    const matching = [...this.users.values()]
      .filter((user) => search === null || user.email.toLowerCase().includes(search))
      .sort((left, right) => right.createdAt - left.createdAt || left.id.localeCompare(right.id));

    return {
      users: matching.slice(input.offset, input.offset + input.limit),
      total: matching.length,
    };
  }

  public async setUserDisabled(
    userId: string,
    disabledAt: number | null,
  ): Promise<AdminUserRecord | null> {
    const existing = this.users.get(userId);
    if (!existing) return null;

    const updated: AdminUserRecord = { ...existing, disabledAt };
    this.users.set(userId, updated);
    return updated;
  }

  public async listNotifications(): Promise<readonly PlatformNotification[]> {
    return [...this.notifications.values()].sort(
      (left, right) => right.createdAt - left.createdAt || left.id.localeCompare(right.id),
    );
  }

  public async findNotificationById(id: string): Promise<PlatformNotification | null> {
    return this.notifications.get(id) ?? null;
  }

  public async createNotification(
    notification: PlatformNotification,
  ): Promise<PlatformNotification> {
    this.notifications.set(notification.id, notification);
    return notification;
  }

  public async updateNotification(
    id: string,
    patch: NotificationPatch,
  ): Promise<PlatformNotification | null> {
    const existing = this.notifications.get(id);
    if (!existing) return null;

    const updated: PlatformNotification = {
      ...existing,
      title: patch.title ?? existing.title,
      body: patch.body ?? existing.body,
      tone: patch.tone ?? existing.tone,
      isActive: patch.isActive ?? existing.isActive,
      startsAt: patch.startsAt !== undefined ? patch.startsAt : existing.startsAt,
      endsAt: patch.endsAt !== undefined ? patch.endsAt : existing.endsAt,
      updatedAt: Date.now(),
    };
    this.notifications.set(id, updated);
    return updated;
  }

  public async deleteNotification(id: string): Promise<boolean> {
    return this.notifications.delete(id);
  }

  public async listActiveNotifications(now: number): Promise<readonly PlatformNotification[]> {
    return (await this.listNotifications()).filter(
      (notification) =>
        notification.isActive &&
        (notification.startsAt === null || notification.startsAt <= now) &&
        (notification.endsAt === null || notification.endsAt >= now),
    );
  }

  public async getBusinessReport(_from: number, _to: number): Promise<AdminReportSnapshot> {
    return this.reportSnapshot;
  }
}
