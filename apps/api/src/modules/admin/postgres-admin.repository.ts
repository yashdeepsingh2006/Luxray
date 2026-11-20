import { Injectable } from '@nestjs/common';
import type {
  AdminReportStatusSlice,
  AdminReportTotals,
  AdminReportWorkspaceSlice,
  PlatformNotification,
  PlatformNotificationTone,
} from '@luxray/shared';
import { DatabaseService } from '../../database/database.service';
import type {
  AdminReportSnapshot,
  AdminRepository,
  AdminUserRecord,
  ListAdminUsersInput,
  ListAdminUsersResult,
  NotificationPatch,
} from './admin.repository';

interface AdminUserRow {
  readonly id: string;
  readonly email: string;
  readonly created_at: string | number;
  readonly disabled_at: string | number | null;
  readonly workspace_count: string | number;
}

interface NotificationRow {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly tone: string;
  readonly is_active: boolean;
  readonly starts_at: string | number | null;
  readonly ends_at: string | number | null;
  readonly created_at: string | number;
  readonly updated_at: string | number;
}

interface TotalsRow {
  readonly users: string | number;
  readonly disabled_users: string | number;
  readonly new_users: string | number;
  readonly workspaces: string | number;
  readonly agents: string | number;
  readonly connected_agents: string | number;
  readonly tasks: string | number;
  readonly completed_tasks: string | number;
  readonly failed_tasks: string | number;
  readonly pages_observed: string | number;
  readonly pages_with_errors: string | number;
  readonly auth_required_pages: string | number;
  readonly transactions: string | number | null;
  readonly openapi_specs: string | number;
  readonly openapi_endpoints: string | number | null;
}

interface StatusRow {
  readonly status: string;
  readonly count: string | number;
}

interface DailyRow {
  readonly date: string;
  readonly count: string | number;
}

interface WorkspaceRow {
  readonly workspace_id: string;
  readonly name: string;
  readonly tasks: string | number;
  readonly pages: string | number;
}

const ADMIN_USER_COLUMNS = `
  u.id,
  u.email,
  u.created_at,
  u.disabled_at,
  (SELECT count(*) FROM workspace_members wm WHERE wm.user_id = u.id) AS workspace_count
`;

@Injectable()
export class PostgresAdminRepository implements AdminRepository {
  constructor(private readonly db: DatabaseService) {}

  public async listUsers(input: ListAdminUsersInput): Promise<ListAdminUsersResult> {
    const hasSearch = input.search !== null;
    const filter = hasSearch ? 'WHERE position(lower($1) in lower(u.email)) > 0' : '';
    const listParameters = hasSearch
      ? [input.search, input.limit, input.offset]
      : [input.limit, input.offset];
    const listLimit = hasSearch ? 'LIMIT $2 OFFSET $3' : 'LIMIT $1 OFFSET $2';

    const [rows, total] = await Promise.all([
      this.db.query<AdminUserRow>(
        `SELECT ${ADMIN_USER_COLUMNS}
           FROM users u
           ${filter}
          ORDER BY u.created_at DESC, u.id ASC
          ${listLimit}`,
        listParameters,
      ),
      this.db.query<{ total: string | number }>(
        `SELECT count(*) AS total
           FROM users u
           ${filter}`,
        hasSearch ? [input.search] : [],
      ),
    ]);

    return {
      users: rows.rows.map(toAdminUser),
      total: Number(total.rows[0]?.total ?? 0),
    };
  }

  public async setUserDisabled(
    userId: string,
    disabledAt: number | null,
  ): Promise<AdminUserRecord | null> {
    const result = await this.db.query<AdminUserRow>(
      `WITH updated AS (
         UPDATE users
            SET disabled_at = $2
          WHERE id = $1
         RETURNING id, email, created_at, disabled_at
       )
       SELECT updated.id,
              updated.email,
              updated.created_at,
              updated.disabled_at,
              (SELECT count(*) FROM workspace_members wm WHERE wm.user_id = updated.id) AS workspace_count
         FROM updated`,
      [userId, disabledAt],
    );
    const row = result.rows[0];
    return row ? toAdminUser(row) : null;
  }

  public async listNotifications(): Promise<readonly PlatformNotification[]> {
    const result = await this.db.query<NotificationRow>(
      `SELECT id, title, body, tone, is_active, starts_at, ends_at, created_at, updated_at
         FROM platform_notifications
        ORDER BY created_at DESC, id ASC`,
    );
    return result.rows.map(toNotification);
  }

  public async findNotificationById(id: string): Promise<PlatformNotification | null> {
    const result = await this.db.query<NotificationRow>(
      `SELECT id, title, body, tone, is_active, starts_at, ends_at, created_at, updated_at
         FROM platform_notifications
        WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    return row ? toNotification(row) : null;
  }

  public async createNotification(
    notification: PlatformNotification,
    createdByUserId: string,
  ): Promise<PlatformNotification> {
    const result = await this.db.query<NotificationRow>(
      `INSERT INTO platform_notifications
         (id, title, body, tone, is_active, starts_at, ends_at, created_by_user_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, title, body, tone, is_active, starts_at, ends_at, created_at, updated_at`,
      [
        notification.id,
        notification.title,
        notification.body,
        notification.tone,
        notification.isActive,
        notification.startsAt,
        notification.endsAt,
        createdByUserId,
        notification.createdAt,
        notification.updatedAt,
      ],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Failed to persist notification.');
    return toNotification(row);
  }

  public async updateNotification(
    id: string,
    patch: NotificationPatch,
  ): Promise<PlatformNotification | null> {
    const result = await this.db.query<NotificationRow>(
      `UPDATE platform_notifications
          SET title      = COALESCE($2, title),
              body       = COALESCE($3, body),
              tone       = COALESCE($4, tone),
              is_active  = COALESCE($5, is_active),
              starts_at  = CASE WHEN $6 THEN $7 ELSE starts_at END,
              ends_at    = CASE WHEN $8 THEN $9 ELSE ends_at END,
              updated_at = $10
        WHERE id = $1
        RETURNING id, title, body, tone, is_active, starts_at, ends_at, created_at, updated_at`,
      [
        id,
        patch.title ?? null,
        patch.body ?? null,
        patch.tone ?? null,
        patch.isActive ?? null,
        patch.startsAt !== undefined,
        patch.startsAt ?? null,
        patch.endsAt !== undefined,
        patch.endsAt ?? null,
        Date.now(),
      ],
    );
    const row = result.rows[0];
    return row ? toNotification(row) : null;
  }

  public async deleteNotification(id: string): Promise<boolean> {
    const result = await this.db.query(
      'DELETE FROM platform_notifications WHERE id = $1',
      [id],
    );
    return (result.rowCount ?? 0) > 0;
  }

  public async listActiveNotifications(now: number): Promise<readonly PlatformNotification[]> {
    const result = await this.db.query<NotificationRow>(
      `SELECT id, title, body, tone, is_active, starts_at, ends_at, created_at, updated_at
         FROM platform_notifications
        WHERE is_active
          AND (starts_at IS NULL OR starts_at <= $1)
          AND (ends_at IS NULL OR ends_at >= $1)
        ORDER BY created_at DESC, id ASC
        LIMIT 20`,
      [now],
    );
    return result.rows.map(toNotification);
  }

  public async getBusinessReport(from: number, to: number): Promise<AdminReportSnapshot> {
    return this.db.withTransaction(async (client) => {
      const totalsResult = await client.query<TotalsRow>(
        `SELECT
           (SELECT count(*) FROM users) AS users,
           (SELECT count(*) FROM users WHERE disabled_at IS NOT NULL) AS disabled_users,
           (SELECT count(*) FROM users WHERE created_at BETWEEN $1 AND $2) AS new_users,
           (SELECT count(*) FROM workspaces) AS workspaces,
           (SELECT count(*) FROM agents) AS agents,
           (SELECT count(*) FROM agents WHERE status = 'CONNECTED') AS connected_agents,
           (SELECT count(*) FROM exploration_tasks WHERE created_at BETWEEN $1 AND $2) AS tasks,
           (SELECT count(*) FROM exploration_tasks
             WHERE created_at BETWEEN $1 AND $2 AND exploration_status = 'COMPLETED') AS completed_tasks,
           (SELECT count(*) FROM exploration_tasks
             WHERE created_at BETWEEN $1 AND $2 AND exploration_status = 'FAILED') AS failed_tasks,
           (SELECT count(*) FROM exploration_task_pages
             WHERE observed_at BETWEEN $1 AND $2) AS pages_observed,
           (SELECT count(*) FROM exploration_task_pages
             WHERE observed_at BETWEEN $1 AND $2 AND error IS NOT NULL) AS pages_with_errors,
           (SELECT count(*) FROM exploration_task_pages
             WHERE observed_at BETWEEN $1 AND $2 AND auth_required) AS auth_required_pages,
           (SELECT COALESCE(sum(transactions), 0) FROM exploration_task_pages
             WHERE observed_at BETWEEN $1 AND $2) AS transactions,
           (SELECT count(*) FROM exploration_task_openapi_specs
             WHERE generated_at BETWEEN $1 AND $2) AS openapi_specs,
           (SELECT COALESCE(sum(endpoint_count), 0) FROM exploration_task_openapi_specs
             WHERE generated_at BETWEEN $1 AND $2) AS openapi_endpoints`,
        [from, to],
      );

      const statusResult = await client.query<StatusRow>(
        `SELECT exploration_status AS status, count(*) AS count
           FROM exploration_tasks
          WHERE created_at BETWEEN $1 AND $2
          GROUP BY exploration_status
          ORDER BY count DESC, exploration_status ASC`,
        [from, to],
      );

      const dailyTasksResult = await client.query<DailyRow>(
        `SELECT to_char(
                  to_timestamp((created_at / 1000.0)::double precision) AT TIME ZONE 'UTC',
                  'YYYY-MM-DD'
                ) AS date,
                count(*) AS count
           FROM exploration_tasks
          WHERE created_at BETWEEN $1 AND $2
          GROUP BY 1
          ORDER BY 1 ASC`,
        [from, to],
      );

      const dailyPagesResult = await client.query<DailyRow>(
        `SELECT to_char(
                  to_timestamp((observed_at / 1000.0)::double precision) AT TIME ZONE 'UTC',
                  'YYYY-MM-DD'
                ) AS date,
                count(*) AS count
           FROM exploration_task_pages
          WHERE observed_at BETWEEN $1 AND $2
          GROUP BY 1
          ORDER BY 1 ASC`,
        [from, to],
      );

      const workspaceResult = await client.query<WorkspaceRow>(
        `SELECT w.id AS workspace_id,
                w.name,
                COALESCE(t.task_count, 0) AS tasks,
                COALESCE(p.page_count, 0) AS pages
           FROM workspaces w
           LEFT JOIN (
             SELECT workspace_id, count(*) AS task_count
               FROM exploration_tasks
              WHERE created_at BETWEEN $1 AND $2
              GROUP BY workspace_id
           ) t ON t.workspace_id = w.id
           LEFT JOIN (
             SELECT workspace_id, count(*) AS page_count
               FROM exploration_task_pages
              WHERE observed_at BETWEEN $1 AND $2
              GROUP BY workspace_id
           ) p ON p.workspace_id = w.id
          WHERE COALESCE(t.task_count, 0) > 0 OR COALESCE(p.page_count, 0) > 0
          ORDER BY tasks DESC, pages DESC, w.name ASC
          LIMIT 5`,
        [from, to],
      );

      const totals = totalsResult.rows[0];
      if (!totals) throw new Error('Failed to aggregate business report totals.');

      return {
        totals: toTotals(totals),
        taskStatusBreakdown: statusResult.rows.map(
          (row): AdminReportStatusSlice => ({
            status: row.status,
            count: Number(row.count),
          }),
        ),
        dailyTasks: dailyTasksResult.rows.map((row) => ({
          date: row.date,
          count: Number(row.count),
        })),
        dailyPages: dailyPagesResult.rows.map((row) => ({
          date: row.date,
          count: Number(row.count),
        })),
        topWorkspaces: workspaceResult.rows.map(
          (row): AdminReportWorkspaceSlice => ({
            workspaceId: row.workspace_id,
            name: row.name,
            tasks: Number(row.tasks),
            pages: Number(row.pages),
          }),
        ),
      };
    });
  }
}

function toAdminUser(row: AdminUserRow): AdminUserRecord {
  return {
    id: row.id,
    email: row.email,
    createdAt: Number(row.created_at),
    disabledAt: row.disabled_at === null ? null : Number(row.disabled_at),
    workspaceCount: Number(row.workspace_count),
  };
}

function toNotification(row: NotificationRow): PlatformNotification {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    tone: row.tone as PlatformNotificationTone,
    isActive: row.is_active,
    startsAt: row.starts_at === null ? null : Number(row.starts_at),
    endsAt: row.ends_at === null ? null : Number(row.ends_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function toTotals(row: TotalsRow): AdminReportTotals {
  return {
    users: Number(row.users),
    newUsers: Number(row.new_users),
    disabledUsers: Number(row.disabled_users),
    workspaces: Number(row.workspaces),
    agents: Number(row.agents),
    connectedAgents: Number(row.connected_agents),
    tasks: Number(row.tasks),
    completedTasks: Number(row.completed_tasks),
    failedTasks: Number(row.failed_tasks),
    pagesObserved: Number(row.pages_observed),
    pagesWithErrors: Number(row.pages_with_errors),
    authRequiredPages: Number(row.auth_required_pages),
    transactions: Number(row.transactions ?? 0),
    openApiSpecs: Number(row.openapi_specs),
    openApiEndpoints: Number(row.openapi_endpoints ?? 0),
  };
}
