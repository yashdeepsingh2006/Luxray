import * as crypto from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  AdminBusinessReport,
  AdminDeletedResponse,
  AdminNotificationResponse,
  AdminNotificationsResponse,
  AdminReportDailyPoint,
  AdminUserListResponse,
  AdminUserResponse,
  AdminUserSummary,
  PlatformNotification,
  PlatformNotificationTone,
  PublicNotificationsResponse,
} from '@luxray/shared';
import { PLATFORM_NOTIFICATION_TONES } from '@luxray/shared';
import { CONFIG, isAdminEmail, type AppConfig } from '../../config/app-config';
import {
  ADMIN_REPOSITORY,
  type AdminRepository,
  type AdminUserRecord,
  type NotificationPatch,
} from './admin.repository';

const DAY_MS = 86_400_000;
const DEFAULT_RANGE_DAYS = 30;
const MAX_RANGE_DAYS = 366;
const DEFAULT_USER_PAGE_SIZE = 25;
const MAX_USER_PAGE_SIZE = 100;
const MAX_NOTIFICATION_TITLE = 120;
const MAX_NOTIFICATION_BODY = 2000;

export interface NotificationInput {
  readonly title: string;
  readonly body: string;
  readonly tone: string;
  readonly isActive?: boolean;
  readonly startsAt?: number | null;
  readonly endsAt?: number | null;
}

export interface NotificationUpdateInput {
  readonly title?: string;
  readonly body?: string;
  readonly tone?: string;
  readonly isActive?: boolean;
  readonly startsAt?: number | null;
  readonly endsAt?: number | null;
}

export interface UserListOptions {
  readonly search?: string;
  readonly limit?: string;
  readonly offset?: string;
}

export interface ReportOptions {
  readonly from?: string;
  readonly to?: string;
}

@Injectable()
export class AdminService {
  constructor(
    @Inject(ADMIN_REPOSITORY) private readonly admin: AdminRepository,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  public async listUsers(options: UserListOptions): Promise<AdminUserListResponse> {
    const search = options.search?.trim() ?? '';
    const limit = clampInt(options.limit, DEFAULT_USER_PAGE_SIZE, 1, MAX_USER_PAGE_SIZE);
    const offset = clampInt(options.offset, 0, 0, Number.MAX_SAFE_INTEGER);

    const result = await this.admin.listUsers({
      search: search.length > 0 ? search : null,
      limit,
      offset,
    });

    return {
      users: result.users.map((user) => this.toUserSummary(user)),
      total: result.total,
    };
  }

  public async setUserDisabled(
    actorId: string,
    userId: string,
    disabled: boolean,
  ): Promise<AdminUserResponse> {
    if (disabled && actorId === userId) {
      throw new BadRequestException('You cannot disable your own account.');
    }

    const user = await this.admin.setUserDisabled(userId, disabled ? Date.now() : null);
    if (!user) throw new NotFoundException('User not found.');

    return { user: this.toUserSummary(user) };
  }

  public async listNotifications(): Promise<AdminNotificationsResponse> {
    return { notifications: await this.admin.listNotifications() };
  }

  public async createNotification(
    actorId: string,
    input: NotificationInput,
  ): Promise<AdminNotificationResponse> {
    const content = normalizeNotificationContent(input);
    const now = Date.now();

    const notification: PlatformNotification = {
      id: `ntf_${crypto.randomUUID()}`,
      title: content.title,
      body: content.body,
      tone: content.tone,
      isActive: input.isActive ?? true,
      startsAt: content.startsAt,
      endsAt: content.endsAt,
      createdAt: now,
      updatedAt: now,
    };

    return { notification: await this.admin.createNotification(notification, actorId) };
  }

  public async updateNotification(
    notificationId: string,
    input: NotificationUpdateInput,
  ): Promise<AdminNotificationResponse> {
    const existing = await this.admin.findNotificationById(notificationId);
    if (!existing) throw new NotFoundException('Notification not found.');

    const title = input.title === undefined ? existing.title : normalizeTitle(input.title);
    const body = input.body === undefined ? existing.body : normalizeBody(input.body);
    const tone = input.tone === undefined ? existing.tone : normalizeTone(input.tone);
    const startsAt = input.startsAt === undefined ? existing.startsAt : input.startsAt;
    const endsAt = input.endsAt === undefined ? existing.endsAt : input.endsAt;

    assertWindow(startsAt, endsAt);

    const patch: NotificationPatch = {
      title,
      body,
      tone,
      isActive: input.isActive,
      startsAt,
      endsAt,
    };

    const notification = await this.admin.updateNotification(notificationId, patch);
    if (!notification) throw new NotFoundException('Notification not found.');

    return { notification };
  }

  public async deleteNotification(notificationId: string): Promise<AdminDeletedResponse> {
    const deleted = await this.admin.deleteNotification(notificationId);
    if (!deleted) throw new NotFoundException('Notification not found.');
    return { deleted: true };
  }

  public async listActiveNotifications(): Promise<PublicNotificationsResponse> {
    return { notifications: await this.admin.listActiveNotifications(Date.now()) };
  }

  public async getBusinessReport(options: ReportOptions): Promise<AdminBusinessReport> {
    const now = Date.now();
    const to = parseEpoch(options.to, 'to') ?? now;
    const from = parseEpoch(options.from, 'from') ?? to - (DEFAULT_RANGE_DAYS - 1) * DAY_MS;

    if (from > to) {
      throw new BadRequestException('The report range starts after it ends.');
    }

    const days = Math.floor((to - from) / DAY_MS) + 1;
    if (days > MAX_RANGE_DAYS) {
      throw new BadRequestException(
        `The report range is too large; it may cover at most ${MAX_RANGE_DAYS} days.`,
      );
    }

    const snapshot = await this.admin.getBusinessReport(from, to);

    return {
      range: { from, to, days },
      totals: snapshot.totals,
      taskStatusBreakdown: snapshot.taskStatusBreakdown,
      daily: fillDaily(snapshot.dailyTasks, snapshot.dailyPages, from, to),
      topWorkspaces: snapshot.topWorkspaces,
    };
  }

  private toUserSummary(user: AdminUserRecord): AdminUserSummary {
    return {
      id: user.id,
      email: user.email,
      createdAt: user.createdAt,
      disabledAt: user.disabledAt,
      workspaceCount: user.workspaceCount,
      isAdmin: isAdminEmail(this.config, user.email),
    };
  }
}

function normalizeNotificationContent(input: NotificationInput): {
  readonly title: string;
  readonly body: string;
  readonly tone: PlatformNotificationTone;
  readonly startsAt: number | null;
  readonly endsAt: number | null;
} {
  const title = normalizeTitle(input.title);
  const body = normalizeBody(input.body);
  const tone = normalizeTone(input.tone);
  const startsAt = input.startsAt ?? null;
  const endsAt = input.endsAt ?? null;

  assertWindow(startsAt, endsAt);

  return { title, body, tone, startsAt, endsAt };
}

function normalizeTitle(value: string): string {
  const title = value.trim();
  if (title.length === 0 || title.length > MAX_NOTIFICATION_TITLE) {
    throw new BadRequestException(
      `Title must contain between 1 and ${MAX_NOTIFICATION_TITLE} characters.`,
    );
  }
  return title;
}

function normalizeBody(value: string): string {
  const body = value.trim();
  if (body.length === 0 || body.length > MAX_NOTIFICATION_BODY) {
    throw new BadRequestException(
      `Message must contain between 1 and ${MAX_NOTIFICATION_BODY} characters.`,
    );
  }
  return body;
}

function normalizeTone(value: string): PlatformNotificationTone {
  if (!(PLATFORM_NOTIFICATION_TONES as readonly string[]).includes(value)) {
    throw new BadRequestException(
      `Tone must be one of ${PLATFORM_NOTIFICATION_TONES.join(', ')}.`,
    );
  }
  return value as PlatformNotificationTone;
}

function assertWindow(startsAt: number | null, endsAt: number | null): void {
  if (startsAt !== null && endsAt !== null && startsAt >= endsAt) {
    throw new BadRequestException('The notification start must be before its end.');
  }
}

function clampInt(
  value: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(Math.max(parsed, minimum), maximum);
}

function parseEpoch(value: string | undefined, name: string): number | null {
  if (value === undefined || value.trim() === '') return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new BadRequestException(`${name} must be a non-negative epoch millisecond value.`);
  }
  return parsed;
}

function startOfUtcDay(timestamp: number): number {
  const date = new Date(timestamp);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function fillDaily(
  tasks: readonly { readonly date: string; readonly count: number }[],
  pages: readonly { readonly date: string; readonly count: number }[],
  from: number,
  to: number,
): AdminReportDailyPoint[] {
  const taskCounts = new Map(tasks.map((point) => [point.date, point.count]));
  const pageCounts = new Map(pages.map((point) => [point.date, point.count]));

  const firstDay = startOfUtcDay(from);
  const lastDay = startOfUtcDay(to);
  const daily: AdminReportDailyPoint[] = [];

  for (let day = firstDay; day <= lastDay; day += DAY_MS) {
    const date = new Date(day).toISOString().slice(0, 10);
    daily.push({
      date,
      tasks: taskCounts.get(date) ?? 0,
      pages: pageCounts.get(date) ?? 0,
    });
  }

  return daily;
}
