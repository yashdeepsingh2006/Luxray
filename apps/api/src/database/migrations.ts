import type { AgentStatus, ExplorationReport } from '@luxray/shared';
import type {
  MembershipRecord,
  UserRecord,
  WorkspaceRecord,
  WorkspaceRole,
} from '../modules/identity/domain';

export interface Migration {
  readonly id: string;
  readonly sql: string;
}

/**
 * Ordered, forward-only migrations. SQL lives in TypeScript so it is always
 * present in the build output without a copy step.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    id: '001_identity_and_agents',
    sql: `
      CREATE TABLE users (
        id            text   PRIMARY KEY,
        email         text   NOT NULL,
        password_hash text   NOT NULL,
        created_at    bigint NOT NULL
      );
      CREATE UNIQUE INDEX users_email_lower_uidx ON users (lower(email));

      CREATE TABLE workspaces (
        id         text   PRIMARY KEY,
        name       text   NOT NULL,
        created_at bigint NOT NULL
      );

      CREATE TABLE workspace_members (
        workspace_id text   NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        user_id      text   NOT NULL REFERENCES users(id)      ON DELETE CASCADE,
        role         text   NOT NULL,
        created_at   bigint NOT NULL,
        PRIMARY KEY (workspace_id, user_id),
        CONSTRAINT workspace_members_role_chk
          CHECK (role IN ('owner', 'admin', 'member', 'viewer'))
      );
      CREATE INDEX workspace_members_user_idx ON workspace_members (user_id);

      CREATE TABLE agents (
        id                          text    PRIMARY KEY,
        workspace_id                text    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        user_id                     text    NOT NULL REFERENCES users(id),
        name                        text    NOT NULL,
        platform                    text    NOT NULL,
        arch                        text    NOT NULL,
        version                     text    NOT NULL,
        status                      text    NOT NULL,
        token_hash                  text    NOT NULL,
        key_prefix                  text    NOT NULL,
        registered_at               bigint  NOT NULL,
        last_connected_at           bigint,
        last_heartbeat_at           bigint,
        revoked_at                  bigint,
        active_connection_id        text,
        active_connection_generation integer NOT NULL DEFAULT 0,
        metadata                    jsonb,
        CONSTRAINT agents_status_chk
          CHECK (status IN ('REGISTERED', 'CONNECTED', 'DISCONNECTED', 'REVOKED'))
      );
      CREATE UNIQUE INDEX agents_token_hash_uidx ON agents (token_hash);
      CREATE INDEX agents_workspace_idx ON agents (workspace_id);
    `,
  },
  {
    id: '002_exploration_tasks',
    sql: `
      CREATE TABLE exploration_tasks (
        id                    text    PRIMARY KEY,
        workspace_id          text    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        created_by_user_id    text    NOT NULL REFERENCES users(id),
        name                  text    NOT NULL,
        start_url             text    NOT NULL,
        scope                 jsonb   NOT NULL DEFAULT '{}'::jsonb,
        exploration_status    text    NOT NULL,
        processing_status     text    NOT NULL DEFAULT 'NOT_STARTED',
        assigned_agent_id     text    REFERENCES agents(id) ON DELETE SET NULL,
        lease_id              text,
        lease_expires_at      bigint,
        attempts              integer NOT NULL DEFAULT 0,
        max_attempts          integer NOT NULL DEFAULT 3,
        last_error            text,
        idempotency_key       text,
        request_fingerprint   text,
        created_at            bigint  NOT NULL,
        updated_at            bigint  NOT NULL,
        started_at            bigint,
        completed_at          bigint,
        paused_at             bigint,
        cancelled_at          bigint,
        last_checkpoint_at    bigint,
        CONSTRAINT exploration_tasks_status_chk
          CHECK (exploration_status IN (
            'QUEUED', 'INITIALIZING', 'RUNNING', 'WAITING_FOR_AUTHENTICATION',
            'PAUSED', 'COMPLETED', 'FAILED', 'CANCELLED'
          )),
        CONSTRAINT exploration_tasks_processing_status_chk
          CHECK (processing_status IN (
            'NOT_STARTED', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED'
          )),
        CONSTRAINT exploration_tasks_attempts_chk
          CHECK (attempts >= 0 AND attempts <= max_attempts AND max_attempts BETWEEN 1 AND 10),
        CONSTRAINT exploration_tasks_name_chk
          CHECK (char_length(name) BETWEEN 0 AND 120),
        CONSTRAINT exploration_tasks_start_url_chk
          CHECK (char_length(start_url) BETWEEN 1 AND 2048),
        CONSTRAINT exploration_tasks_idempotency_key_chk
          CHECK (idempotency_key IS NULL OR char_length(idempotency_key) BETWEEN 1 AND 200),
        CONSTRAINT exploration_tasks_lease_pair_chk
          CHECK ((lease_id IS NULL) = (lease_expires_at IS NULL))
      );

      -- Idempotency is scoped to the workspace: two tenants may pick the same
      -- key, but a tenant cannot create two tasks from one key.
      CREATE UNIQUE INDEX exploration_tasks_idempotency_uidx
        ON exploration_tasks (workspace_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;

      CREATE INDEX exploration_tasks_workspace_created_idx
        ON exploration_tasks (workspace_id, created_at DESC, id DESC);
      CREATE INDEX exploration_tasks_workspace_status_idx
        ON exploration_tasks (workspace_id, exploration_status);
      CREATE INDEX exploration_tasks_lease_expiry_idx
        ON exploration_tasks (lease_expires_at)
        WHERE lease_expires_at IS NOT NULL;
      CREATE INDEX exploration_tasks_assigned_agent_idx
        ON exploration_tasks (assigned_agent_id)
        WHERE assigned_agent_id IS NOT NULL;

      CREATE TABLE exploration_task_events (
        id             text    PRIMARY KEY,
        task_id        text    NOT NULL REFERENCES exploration_tasks(id) ON DELETE CASCADE,
        sequence       integer NOT NULL,
        type           text    NOT NULL,
        from_status    text,
        to_status      text,
        actor_user_id  text,
        actor_agent_id text,
        metadata       jsonb,
        created_at     bigint  NOT NULL,
        CONSTRAINT exploration_task_events_sequence_chk CHECK (sequence >= 1),
        CONSTRAINT exploration_task_events_task_sequence_uidx UNIQUE (task_id, sequence),
        CONSTRAINT exploration_task_events_type_chk
          CHECK (type IN (
            'CREATED', 'STATUS_CHANGED', 'ASSIGNED', 'LEASE_RENEWED', 'LEASE_EXPIRED',
            'CANCELLED', 'PAUSED', 'RESUMED', 'RETRY_SCHEDULED',
            'CHECKPOINT_RECORDED', 'PROCESSING_STATUS_CHANGED'
          ))
      );
      -- History is ordered by sequence, never by timestamp: two events in the
      -- same millisecond must still have a stable, meaningful order.
      CREATE INDEX exploration_task_events_task_idx
        ON exploration_task_events (task_id, sequence DESC);

      CREATE TABLE exploration_task_checkpoints (
        id         text    PRIMARY KEY,
        task_id    text    NOT NULL REFERENCES exploration_tasks(id) ON DELETE CASCADE,
        sequence   integer NOT NULL,
        label      text    NOT NULL,
        state      jsonb   NOT NULL,
        created_at bigint  NOT NULL,
        CONSTRAINT exploration_task_checkpoints_sequence_chk CHECK (sequence >= 1),
        CONSTRAINT exploration_task_checkpoints_label_chk
          CHECK (char_length(label) BETWEEN 1 AND 120),
        CONSTRAINT exploration_task_checkpoints_task_sequence_uidx UNIQUE (task_id, sequence)
      );
      CREATE INDEX exploration_task_checkpoints_task_idx
        ON exploration_task_checkpoints (task_id, created_at DESC);
    `,
  },
  {
    id: '003_agent_task_dispatch',
    sql: `
      ALTER TABLE exploration_tasks
        ADD COLUMN job_type        text  NOT NULL DEFAULT 'EXPLORATION',
        ADD COLUMN acknowledged_at bigint,
        ADD COLUMN progress        jsonb;

      ALTER TABLE exploration_tasks
        ADD CONSTRAINT exploration_tasks_job_type_chk
          CHECK (job_type IN ('TEST', 'EXPLORATION'));

      -- An acknowledgement only makes sense while a lease exists.
      ALTER TABLE exploration_tasks
        ADD CONSTRAINT exploration_tasks_ack_lease_chk
          CHECK (acknowledged_at IS NULL OR lease_id IS NOT NULL);

      -- Pending offers are found by agent + lease without an acknowledgement.
      CREATE INDEX exploration_tasks_pending_dispatch_idx
        ON exploration_tasks (assigned_agent_id, lease_expires_at)
        WHERE acknowledged_at IS NULL AND lease_id IS NOT NULL;

      ALTER TABLE exploration_task_events
        DROP CONSTRAINT exploration_task_events_type_chk;

      ALTER TABLE exploration_task_events
        ADD CONSTRAINT exploration_task_events_type_chk
          CHECK (type IN (
            'CREATED', 'STATUS_CHANGED', 'ASSIGNED', 'ACKNOWLEDGED', 'PROGRESS_REPORTED',
            'LEASE_RENEWED', 'LEASE_EXPIRED', 'CANCELLED', 'PAUSED', 'RESUMED',
            'RETRY_SCHEDULED', 'CHECKPOINT_RECORDED', 'PROCESSING_STATUS_CHANGED'
          ));
    `,
  },
  {
    id: '004_agent_initiated_tasks',
    sql: `
      -- A task can now be requested by the local agent itself (terminal-first
      -- exploration), which has no user identity on that machine.
      ALTER TABLE exploration_tasks
        ALTER COLUMN created_by_user_id DROP NOT NULL,
        ADD COLUMN created_by_agent_id text REFERENCES agents(id);

      -- Exactly one origin must be recorded: an operator or an agent.
      ALTER TABLE exploration_tasks
        ADD CONSTRAINT exploration_tasks_origin_chk
          CHECK ((created_by_user_id IS NULL) <> (created_by_agent_id IS NULL));

      CREATE INDEX exploration_tasks_created_by_agent_idx
        ON exploration_tasks (created_by_agent_id)
        WHERE created_by_agent_id IS NOT NULL;
    `,
  },
  {
    id: '005_exploration_task_pages',
    sql: `
      -- Page observations streamed by the agent while it crawls. The agent's
      -- artifact directory stays the full record; this table is what the
      -- dashboard queries, so it carries no headers, bodies or cookies.
      --
      -- The key is (task_id, url): a URL is observed at most once per task, and
      -- Kafka redelivery must not create a second row. Sequence is display
      -- order only, because a crashed browser restarts numbering at one while
      -- re-observing pages that already exist.
      CREATE TABLE exploration_task_pages (
        task_id          text    NOT NULL REFERENCES exploration_tasks(id) ON DELETE CASCADE,
        workspace_id     text    NOT NULL,
        sequence         integer NOT NULL,
        url              text    NOT NULL,
        depth            integer NOT NULL,
        http_status      integer,
        title            text,
        fingerprint      text    NOT NULL,
        duplicate_of     text,
        links_found      integer NOT NULL,
        transactions     integer NOT NULL,
        duration_ms      integer NOT NULL,
        auth_required    boolean NOT NULL,
        error            text,
        observed_at      bigint  NOT NULL,
        received_at      bigint  NOT NULL DEFAULT (extract(epoch FROM now()) * 1000)::bigint,
        PRIMARY KEY (task_id, url),
        CONSTRAINT exploration_task_pages_sequence_chk CHECK (sequence >= 1),
        CONSTRAINT exploration_task_pages_depth_chk CHECK (depth >= 0)
      );

      CREATE INDEX exploration_task_pages_workspace_idx
        ON exploration_task_pages (workspace_id, task_id, observed_at);
    `,
  },
  {
    id: '006_exploration_task_reports',
    sql: `
      -- One structured outcome per attempt, written in the same transaction as
      -- the COMPLETED transition. The primary key is (task_id, attempt) because
      -- every execution has its own attempt number; only one attempt can reach
      -- COMPLETED, so the latest row is the report of record.
      --
      -- Pages stay in exploration_task_pages. This table carries metadata only:
      -- a full page manifest could approach Kafka's 1 MB record limit, and the
      -- pages already arrive as their own ordered records.
      CREATE TABLE exploration_task_reports (
        task_id      text    NOT NULL REFERENCES exploration_tasks(id) ON DELETE CASCADE,
        attempt      integer NOT NULL,
        workspace_id text    NOT NULL,
        agent_id     text    NOT NULL,
        report       jsonb   NOT NULL,
        page_count   integer NOT NULL,
        page_digest  text    NOT NULL,
        received_at  bigint  NOT NULL,
        PRIMARY KEY (task_id, attempt),
        CONSTRAINT exploration_task_reports_attempt_chk CHECK (attempt >= 1),
        CONSTRAINT exploration_task_reports_page_count_chk CHECK (page_count >= 0),
        CONSTRAINT exploration_task_reports_digest_chk
          CHECK (page_digest ~ '^sha256:[0-9a-f]{64}$')
      );

      CREATE INDEX exploration_task_reports_workspace_idx
        ON exploration_task_reports (workspace_id, task_id, attempt DESC);
    `,
  },
  {
    id: '007_exploration_task_openapi_specs',
    sql: `
      -- One generated specification per attempt, written in the same
      -- transaction as the COMPLETED transition. The documents are stored
      -- separately by format so a download reads exactly the bytes the agent
      -- produced and never re-serializes them.
      --
      -- Content is nullable: a document that exceeded the agent's transport
      -- budget travels as metadata only, with the omission reason recorded.
      -- Truncating a specification would produce a file that lies about the
      -- API, which is worse than no file at all.
      CREATE TABLE exploration_task_openapi_specs (
        task_id             text    NOT NULL REFERENCES exploration_tasks(id) ON DELETE CASCADE,
        attempt             integer NOT NULL,
        workspace_id        text    NOT NULL,
        agent_id            text    NOT NULL,
        spec_version        text    NOT NULL,
        endpoint_count      integer NOT NULL,
        schema_count        integer NOT NULL,
        relationship_count  integer NOT NULL,
        source_transactions integer NOT NULL,
        json_content        text,
        yaml_content        text,
        json_digest         text,
        yaml_digest         text,
        json_bytes          integer NOT NULL,
        yaml_bytes          integer NOT NULL,
        omission_reason     text,
        omission_limit_bytes integer,
        omission_bytes      integer,
        generated_at        bigint  NOT NULL,
        received_at         bigint  NOT NULL,
        PRIMARY KEY (task_id, attempt),
        CONSTRAINT exploration_task_openapi_attempt_chk CHECK (attempt >= 1),
        CONSTRAINT exploration_task_openapi_version_chk CHECK (spec_version = '3.1.0'),
        CONSTRAINT exploration_task_openapi_counts_chk CHECK (
          endpoint_count >= 0 AND schema_count >= 0 AND
          relationship_count >= 0 AND source_transactions >= 0
        ),
        CONSTRAINT exploration_task_openapi_sizes_chk CHECK (
          json_bytes >= 0 AND yaml_bytes >= 0
        ),
        CONSTRAINT exploration_task_openapi_json_pair_chk CHECK (
          (json_content IS NULL) = (json_digest IS NULL)
        ),
        CONSTRAINT exploration_task_openapi_yaml_pair_chk CHECK (
          (yaml_content IS NULL) = (yaml_digest IS NULL)
        ),
        CONSTRAINT exploration_task_openapi_json_digest_chk CHECK (
          json_digest IS NULL OR json_digest ~ '^sha256:[0-9a-f]{64}$'
        ),
        CONSTRAINT exploration_task_openapi_yaml_digest_chk CHECK (
          yaml_digest IS NULL OR yaml_digest ~ '^sha256:[0-9a-f]{64}$'
        ),
        CONSTRAINT exploration_task_openapi_omission_chk CHECK (
          (omission_reason IS NULL AND omission_limit_bytes IS NULL AND omission_bytes IS NULL)
          OR (
            omission_reason = 'too-large' AND
            omission_limit_bytes > 0 AND
            omission_bytes > omission_limit_bytes
          )
        )
      );

      CREATE INDEX exploration_task_openapi_specs_workspace_idx
        ON exploration_task_openapi_specs (workspace_id, task_id, attempt DESC);
    `,
  },
  {
    id: '008_platform_administration',
    sql: `
      -- Disabling is an account-level state, separate from workspace roles: a
      -- disabled account cannot sign in or pass any authenticated request, no
      -- matter which workspace it belongs to.
      ALTER TABLE users
        ADD COLUMN disabled_at bigint;

      CREATE INDEX users_disabled_idx
        ON users (disabled_at)
        WHERE disabled_at IS NOT NULL;

      -- Platform-wide announcements rendered on the dashboard homepage. The
      -- optional window lets an operator schedule a banner without a worker.
      CREATE TABLE platform_notifications (
        id                 text    PRIMARY KEY,
        title              text    NOT NULL,
        body               text    NOT NULL,
        tone               text    NOT NULL,
        is_active          boolean NOT NULL DEFAULT true,
        starts_at          bigint,
        ends_at            bigint,
        created_by_user_id text    REFERENCES users(id) ON DELETE SET NULL,
        created_at         bigint  NOT NULL,
        updated_at         bigint  NOT NULL,
        CONSTRAINT platform_notifications_title_chk CHECK (char_length(title) BETWEEN 1 AND 120),
        CONSTRAINT platform_notifications_body_chk CHECK (char_length(body) BETWEEN 1 AND 2000),
        CONSTRAINT platform_notifications_tone_chk
          CHECK (tone IN ('info', 'success', 'warning', 'critical')),
        CONSTRAINT platform_notifications_window_chk
          CHECK (starts_at IS NULL OR ends_at IS NULL OR starts_at < ends_at)
      );

      CREATE INDEX platform_notifications_visibility_idx
        ON platform_notifications (is_active, created_at DESC);

      -- Business reports aggregate by time without a workspace prefix, so the
      -- existing workspace-leading indexes do not help these scans.
      CREATE INDEX exploration_tasks_created_at_idx
        ON exploration_tasks (created_at DESC);
      CREATE INDEX exploration_task_pages_observed_at_idx
        ON exploration_task_pages (observed_at DESC);
      CREATE INDEX exploration_task_openapi_generated_at_idx
        ON exploration_task_openapi_specs (generated_at DESC);
    `,
  },
];

export interface AgentRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly user_id: string;
  readonly name: string;
  readonly platform: string;
  readonly arch: string;
  readonly version: string;
  readonly status: AgentStatus;
  readonly token_hash: string;
  readonly key_prefix: string;
  readonly registered_at: string | number;
  readonly last_connected_at: string | number | null;
  readonly last_heartbeat_at: string | number | null;
  readonly revoked_at: string | number | null;
  readonly active_connection_id: string | null;
  readonly active_connection_generation: number;
  readonly metadata: Record<string, unknown> | null;
}

export interface UserRow {
  readonly id: string;
  readonly email: string;
  readonly password_hash: string;
  readonly created_at: string | number;
  readonly disabled_at: string | number | null;
}

export interface WorkspaceRow {
  readonly id: string;
  readonly name: string;
  readonly created_at: string | number;
}

export interface MembershipRow {
  readonly workspace_id: string;
  readonly user_id: string;
  readonly role: WorkspaceRole;
  readonly created_at: string | number;
}

export function toUserRecord(row: UserRow): UserRecord {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    createdAt: Number(row.created_at),
    disabledAt: row.disabled_at === null ? null : Number(row.disabled_at),
  };
}

export function toWorkspaceRecord(row: WorkspaceRow): WorkspaceRecord {
  return {
    id: row.id,
    name: row.name,
    createdAt: Number(row.created_at),
  };
}

export function toMembershipRecord(row: MembershipRow): MembershipRecord {
  return {
    workspaceId: row.workspace_id,
    userId: row.user_id,
    role: row.role,
    createdAt: Number(row.created_at),
  };
}

export interface ExplorationTaskRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly created_by_user_id: string | null;
  readonly created_by_agent_id: string | null;
  readonly name: string;
  readonly start_url: string;
  readonly job_type: string;
  readonly scope: Record<string, unknown> | null;
  readonly exploration_status: string;
  readonly processing_status: string;
  readonly assigned_agent_id: string | null;
  readonly lease_id: string | null;
  readonly lease_expires_at: string | number | null;
  readonly acknowledged_at: string | number | null;
  readonly progress: Record<string, unknown> | null;
  readonly attempts: number;
  readonly max_attempts: number;
  readonly last_error: string | null;
  readonly idempotency_key: string | null;
  readonly request_fingerprint: string | null;
  readonly created_at: string | number;
  readonly updated_at: string | number;
  readonly started_at: string | number | null;
  readonly completed_at: string | number | null;
  readonly paused_at: string | number | null;
  readonly cancelled_at: string | number | null;
  readonly last_checkpoint_at: string | number | null;
}

export interface ExplorationTaskEventRow {
  readonly id: string;
  readonly task_id: string;
  readonly sequence: number;
  readonly type: string;
  readonly from_status: string | null;
  readonly to_status: string | null;
  readonly actor_user_id: string | null;
  readonly actor_agent_id: string | null;
  readonly metadata: Record<string, unknown> | null;
  readonly created_at: string | number;
}

export interface ExplorationTaskCheckpointRow {
  readonly id: string;
  readonly task_id: string;
  readonly sequence: number;
  readonly label: string;
  readonly state: Record<string, unknown>;
  readonly created_at: string | number;
}

export interface ExplorationTaskPageRow {
  readonly task_id: string;
  readonly workspace_id: string;
  readonly sequence: number;
  readonly url: string;
  readonly depth: number;
  readonly http_status: number | null;
  readonly title: string | null;
  readonly fingerprint: string;
  readonly duplicate_of: string | null;
  readonly links_found: number;
  readonly transactions: number;
  readonly duration_ms: number;
  readonly auth_required: boolean;
  readonly error: string | null;
  readonly observed_at: string | number;
  readonly received_at: string | number;
}

export interface ExplorationTaskReportRow {
  readonly task_id: string;
  readonly attempt: number;
  readonly workspace_id: string;
  readonly agent_id: string;
  readonly report: ExplorationReport;
  readonly page_count: number;
  readonly page_digest: string;
  readonly received_at: string | number;
}

export interface ExplorationTaskOpenApiRow {
  readonly task_id: string;
  readonly attempt: number;
  readonly workspace_id: string;
  readonly agent_id: string;
  readonly spec_version: string;
  readonly endpoint_count: number;
  readonly schema_count: number;
  readonly relationship_count: number;
  readonly source_transactions: number;
  readonly json_content: string | null;
  readonly yaml_content: string | null;
  readonly json_digest: string | null;
  readonly yaml_digest: string | null;
  readonly json_bytes: number;
  readonly yaml_bytes: number;
  readonly omission_reason: string | null;
  readonly omission_limit_bytes: number | null;
  readonly omission_bytes: number | null;
  readonly generated_at: string | number;
  readonly received_at: string | number;
}
