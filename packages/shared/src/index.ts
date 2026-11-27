/**
 * Standard HTTP methods recognized by Luxray traffic capture.
 */
export type HttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'HEAD'
  | 'OPTIONS';

/**
 * Normalized representation of HTTP headers.
 */
export type HttpHeaders = Record<string, string>;

/**
 * Captured HTTP request snapshot.
 */
export interface CapturedRequest {
  readonly id: string;
  readonly url: string;
  readonly method: HttpMethod | string;
  readonly headers: HttpHeaders;
  readonly postData?: string | null;
  readonly timestamp: number;
}

/**
 * Captured HTTP response snapshot.
 */
export interface CapturedResponse {
  readonly status: number;
  readonly statusText: string;
  readonly headers: HttpHeaders;
  readonly mimeType?: string;
  readonly body?: string | null;
  readonly bodyEncoding?: 'utf-8' | 'base64';
  readonly bodyTruncated?: boolean;
  readonly timestamp: number;
}

/**
 * Transaction lifecycle state.
 */
export type TransactionStatus = 'pending' | 'completed' | 'failed';

/**
 * High-resolution network timing details for captured transaction.
 */
export interface NetworkTiming {
  readonly startTime: number;
  readonly responseTime?: number;
  readonly endTime?: number;
  readonly durationMs?: number;
}

/**
 * Unified capture transaction pairing request and response.
 */
export interface CapturedTransaction {
  readonly id: string;
  readonly status: TransactionStatus;
  readonly request: CapturedRequest;
  readonly response?: CapturedResponse;
  readonly timing: NetworkTiming;
  readonly durationMs?: number;
  readonly initiator?: string;
  readonly resourceType?: string;
  readonly error?: string;
  readonly isRedirect?: boolean;
  readonly redirectUrl?: string;
  readonly parentTransactionId?: string;
}

/**
 * Worker lifecycle status states.
 */
export type WorkerLifecycleState =
  | 'uninitialized'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'error';

/**
 * Core runtime configuration for the browser capture worker.
 */
export interface CaptureWorkerConfig {
  readonly headless: boolean;
  readonly maxBodySizeBytes?: number;
  readonly maxStoredTransactions?: number;
  readonly viewport?: {
    readonly width: number;
    readonly height: number;
  };
  readonly userAgent?: string;
}

/* ========================================================================== */
/* Endpoint Normalization & Aggregation Contracts                             */
/* ========================================================================== */

/**
 * Unique, deterministic identity for a normalized API endpoint.
 * Combines HTTP method, origin, and normalized parameterized path.
 */
export interface EndpointIdentity {
  /**
   * Unique composite identifier, e.g. "GET https://api.example.com/api/users/:id"
   */
  readonly id: string;
  /**
   * HTTP Method (uppercase, e.g. GET, POST)
   */
  readonly method: HttpMethod | string;
  /**
   * Origin (protocol + host + explicit port if non-standard), e.g. "https://api.example.com"
   */
  readonly origin: string;
  /**
   * Parameterized path template, e.g. "/api/users/:id"
   */
  readonly pathname: string;
}

/**
 * Inferred data type of observed query parameter values.
 */
export type QueryParamInferredType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'array'
  | 'null';

/**
 * Analysis metadata for observed query parameters.
 */
export interface QueryParamMetadata {
  readonly name: string;
  readonly types: readonly QueryParamInferredType[];
  readonly isArray: boolean;
  readonly required: boolean;
  readonly occurrences: number;
  readonly sampleValues: readonly string[];
}

/**
 * Detailed representation of a normalized endpoint extracted from a request.
 */
export interface NormalizedEndpoint {
  readonly identity: EndpointIdentity;
  readonly rawUrl: string;
  readonly rawPath: string;
  readonly normalizedPath: string;
  readonly pathParameters: Record<string, string>;
  readonly queryParameters: Record<string, readonly string[]>;
}

/**
 * Latency summary statistics for an aggregated endpoint.
 */
export interface EndpointLatencyStats {
  readonly minMs: number;
  readonly maxMs: number;
  readonly avgMs: number;
  readonly p95Ms?: number;
}

/**
 * Aggregated API endpoint summarizing multiple observed transactions over time.
 */
export interface EndpointAggregate {
  readonly identity: EndpointIdentity;
  readonly observationCount: number;
  readonly firstObservedAt: number;
  readonly lastObservedAt: number;
  readonly statusCodes: Record<number, number>;
  readonly successCount: number;
  readonly failureCount: number;
  readonly latency?: EndpointLatencyStats;
  readonly queryParams: Record<string, QueryParamMetadata>;
  readonly sampleUrls: readonly string[];
  readonly transactionIds: readonly string[];
}

/* ========================================================================== */
/* Request & Response Schema Inference Contracts                             */
/* ========================================================================== */

/**
 * Primitive and structural data types supported by the Schema Inference Engine.
 */
export type InferredSchemaType =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'null'
  | 'object'
  | 'array'
  | 'union'
  | 'any';

/**
 * Deterministic confidence metrics based on observation frequency, stability, and evidence.
 */
export interface SchemaConfidence {
  /**
   * Deterministic confidence score between 0.0 (unverified) and 1.0 (fully verified).
   * Combines sample volume, parsing validity, and structural stability.
   */
  readonly score: number;
  /**
   * Qualitative confidence tier ('low' | 'medium' | 'high').
   */
  readonly level: 'low' | 'medium' | 'high';
  /**
   * Sample volume factor (0.0 to 1.0) measuring observation count sufficiency.
   */
  readonly volumeFactor: number;
  /**
   * Parsing validity ratio (0.0 to 1.0) measuring proportion of well-formed payloads.
   */
  readonly parsingValidityRatio: number;
  /**
   * Structural stability factor (0.0 to 1.0) measuring consistency across observed schemas.
   */
  readonly structuralStabilityRatio: number;
  /**
   * Transparent evidentiary factors explaining the confidence calculation.
   */
  readonly rationale: readonly string[];
}

/**
 * Field-level schema metadata within an object schema.
 */
export interface FieldMetadata {
  readonly name: string;
  readonly schema: InferredSchema;
  readonly isOptional: boolean;
  readonly isNullable: boolean;
  readonly occurrences: number;
  readonly totalParentObservations: number;
  readonly sampleValues: readonly unknown[];
  readonly confidence?: SchemaConfidence;
}

/**
 * Object schema structure with named fields.
 */
export interface InferredObjectSchema {
  readonly type: 'object';
  readonly fields: Record<string, FieldMetadata>;
  readonly isOptional?: boolean;
  readonly isNullable?: boolean;
}

/**
 * Array schema structure with homogeneous/merged item schema.
 */
export interface InferredArraySchema {
  readonly type: 'array';
  readonly itemSchema: InferredSchema;
  readonly isOptional?: boolean;
  readonly isNullable?: boolean;
}

/**
 * Primitive scalar schema structure.
 */
export interface InferredPrimitiveSchema {
  readonly type: 'string' | 'number' | 'integer' | 'boolean' | 'null' | 'any';
  readonly isOptional?: boolean;
  readonly isNullable?: boolean;
  readonly sampleValues?: readonly unknown[];
}

/**
 * Union schema representing conflicting or multi-type field observations.
 */
export interface InferredUnionSchema {
  readonly type: 'union';
  readonly variants: readonly InferredSchema[];
  readonly isOptional?: boolean;
  readonly isNullable?: boolean;
}

/**
 * Canonical Intermediate Representation (IR) of an inferred JSON schema.
 */
export type InferredSchema =
  | InferredPrimitiveSchema
  | InferredObjectSchema
  | InferredArraySchema
  | InferredUnionSchema;

/**
 * Statistical provenance tracking observation frequency, payload volume, transaction references, and timestamps.
 */
export interface SchemaProvenance {
  readonly totalObservations: number;
  readonly validJsonObservations: number;
  readonly emptyBodyObservations: number;
  readonly nonJsonObservations: number;
  readonly truncatedObservations?: number;
  readonly firstObservedAt: number;
  readonly lastObservedAt: number;
  readonly transactionIds: readonly string[];
  readonly samplePayloads: readonly string[];
  readonly confidence: SchemaConfidence;
}

/**
 * Inferred schema definition for an HTTP response payload.
 */
export interface InferredResponseDefinition {
  readonly statusCode: number;
  readonly contentType: string;
  readonly mediaType: string;
  readonly schema: InferredSchema;
  readonly provenance: SchemaProvenance;
}

/**
 * Inferred schema definition for an HTTP request payload.
 */
export interface InferredRequestDefinition {
  readonly contentType: string;
  readonly mediaType: string;
  readonly schema: InferredSchema;
  readonly provenance: SchemaProvenance;
}

/**
 * Aggregated schema model encompassing request and response schemas for a normalized endpoint.
 * Responses are grouped by status code and media type to preserve distinct content representations.
 */
export interface EndpointSchemaAggregate {
  readonly endpointId: string;
  readonly request?: InferredRequestDefinition;
  readonly requests?: Record<string, InferredRequestDefinition>;
  readonly responses: Record<number, Record<string, InferredResponseDefinition>>;
  readonly lastUpdatedAt: number;
}

/**
 * Canonical classification types for RESTful API endpoints.
 */
export type EndpointClassificationType =
  | 'COLLECTION_READ'
  | 'RESOURCE_READ'
  | 'RESOURCE_CREATE'
  | 'RESOURCE_UPDATE'
  | 'RESOURCE_DELETE'
  | 'NESTED_COLLECTION_READ'
  | 'NESTED_RESOURCE_READ'
  | 'ACTION'
  | 'UNKNOWN';

/**
 * Structural topology relationship between HTTP endpoint routes.
 * Distinct from entity-level data model cardinality.
 */
export type EndpointTopologyType =
  | 'COLLECTION_TO_INSTANCE'    // e.g. GET /users -> GET /users/:id
  | 'PARENT_TO_CHILD_PATH'      // e.g. GET /users/:id -> GET /users/:id/orders
  | 'ACTION_DISPATCH'           // e.g. GET /users/:id -> POST /users/:id/activate
  | 'CROSS_RESOURCE_REFERENCE'; // e.g. GET /users/:id <-> POST /orders

/**
 * Entity-level data relationship cardinality.
 * Strictly set to UNKNOWN unless empirical observations or schema constraints prove cardinality.
 */
export type EntityCardinality =
  | 'ONE_TO_ONE'
  | 'ONE_TO_MANY'
  | 'MANY_TO_ONE'
  | 'MANY_TO_MANY'
  | 'UNKNOWN';

/**
 * Resource-level semantic relationship between API resources.
 * Distinct from endpoint routing topology (how routes relate) and entity cardinality (data model constraints).
 */
export type RelationshipType =
  | 'COLLECTION_INSTANCE'  // Collection view to instance view of the same resource (e.g. GET /users -> GET /users/:id)
  | 'PARENT_CHILD'          // Structural containment between distinct parent and child resources (e.g. /users/:id/orders)
  | 'REFERENCES'            // Cross-resource property reference (e.g. order.userId -> user.id)
  | 'ACTION'                // Action execution / operation on a resource instance (e.g. POST /users/:id/activate)
  | 'UNKNOWN'
  /** @deprecated Use cardinality='ONE_TO_MANY' or type='COLLECTION_INSTANCE' */
  | 'ONE_TO_MANY'
  /** @deprecated Use cardinality='MANY_TO_ONE' */
  | 'MANY_TO_ONE'
  /** @deprecated Use cardinality='ONE_TO_ONE' */
  | 'ONE_TO_ONE'
  /** @deprecated Use cardinality='MANY_TO_MANY' */
  | 'MANY_TO_MANY';

/**
 * Lifecycle status of a discovered API relationship.
 * Inferred relationships must never automatically transition to confirmed without explicit human/consumer approval.
 */
export type RelationshipStatus = 'INFERRED' | 'CONFIRMED' | 'REJECTED';

/**
 * Categorical kind of evidence supporting or contradicting a relationship.
 */
export type EvidenceKind =
  | 'PATH_HIERARCHY'
  | 'IDENTIFIER_NAME_MATCH'
  | 'SCHEMA_TYPE_MATCH'
  | 'SAMPLE_VALUE_OVERLAP'
  | 'MULTI_OBSERVATION_CONSISTENCY'
  | 'CONTRADICTION';

/**
 * Structured evidence record documenting specific heuristic signals.
 */
export interface EvidenceRecord {
  readonly kind: EvidenceKind;
  readonly weight: number;
  readonly description: string;
  readonly details?: Record<string, unknown>;
}

/**
 * Confidence tier classification for discovered relationships.
 */
export type RelationshipConfidenceTier = 'LOW' | 'MEDIUM' | 'HIGH';

/**
 * Confidence score model with explainable reasons and penalties.
 */
export interface RelationshipConfidence {
  readonly score: number; // 0.0 to 1.0
  readonly tier: RelationshipConfidenceTier;
  readonly reasons: readonly string[];
  readonly penalties: readonly string[];
}

/**
 * Resource candidate identified from path segmentation.
 */
export interface ResourceCandidate {
  readonly name: string;
  readonly pluralName: string;
  readonly rawSegment: string;
  readonly path: string;
  readonly isNested: boolean;
  readonly parentResource?: string;
}

/**
 * Endpoint classification details.
 */
export interface EndpointClassification {
  readonly endpointId: string;
  readonly method: HttpMethod | string;
  readonly pathTemplate: string;
  readonly type: EndpointClassificationType;
  readonly primaryResource?: ResourceCandidate;
  readonly nestedResource?: ResourceCandidate;
  readonly actionName?: string;
  readonly confidence: number;
}

/**
 * Represents a discovered relationship between two API endpoints.
 */
export interface ApiRelationship {
  readonly id: string;
  readonly sourceEndpointId: string;
  readonly targetEndpointId: string;
  readonly type: RelationshipType;
  readonly topology?: EndpointTopologyType;
  readonly cardinality?: EntityCardinality;
  readonly status: RelationshipStatus;
  readonly confidence: RelationshipConfidence;
  readonly evidence: readonly EvidenceRecord[];
  readonly sourceProperty?: string;
  readonly targetProperty?: string;
  readonly metadata?: Record<string, unknown>;
  readonly discoveredAt: number;
  readonly updatedAt: number;
}

/* ========================================================================== */
/* Agent Identity, Registration, & WebSocket Protocol Contracts               */
/* ========================================================================== */

/**
 * Derived/Stored Lifecycle Status of a Local Exploration Agent.
 *
 * - REGISTERED: Initial state upon registration, prior to first successful live connection.
 * - CONNECTED: Agent currently maintains an active, authenticated WebSocket with recent heartbeats.
 * - DISCONNECTED: Registered agent whose connection has closed or whose heartbeats timed out.
 * - REVOKED: Terminal state. The agent's credentials have been permanently invalidated.
 */
export type AgentStatus = 'REGISTERED' | 'CONNECTED' | 'DISCONNECTED' | 'REVOKED';

/**
 * Operating system platform of the local agent runner.
 */
export type AgentPlatform = 'darwin' | 'linux' | 'win32' | 'unknown';

/**
 * Processor architecture of the local agent runner.
 */
export type AgentArchitecture = 'x64' | 'arm64' | 'ia32' | 'arm' | 'unknown';

/**
 * Metadata representation of the cryptographic credential issued to an agent.
 * Raw secrets are NEVER persisted or returned past the initial registration response.
 */
export interface AgentCredentialMetadata {
  /**
   * First characters of the secret token for human-readable audit and identification.
   */
  readonly keyPrefix: string;
  /**
   * Timestamp when the credential was created.
   */
  readonly createdAt: number;
  /**
   * Optional expiration timestamp.
   */
  readonly expiresAt?: number;
}

/**
 * Persistent identity record of a registered local Luxray agent device.
 */
export interface AgentDevice {
  /**
   * Unique identifier for the agent device.
   */
  readonly id: string;
  /**
   * Tenant isolation boundary: ID of the workspace that owns this agent.
   */
  readonly workspaceId: string;
  /**
   * ID of the user who registered this agent.
   */
  readonly userId: string;
  /**
   * Human-readable device label provided during registration (e.g. "Arun's MacBook M3").
   */
  readonly name: string;
  /**
   * Operating system platform.
   */
  readonly platform: AgentPlatform | string;
  /**
   * Machine architecture.
   */
  readonly arch: AgentArchitecture | string;
  /**
   * Version of the agent CLI software currently running.
   */
  readonly version: string;
  /**
   * Derived lifecycle status.
   */
  readonly status: AgentStatus;
  /**
   * Epoch timestamp when the agent was registered.
   */
  readonly registeredAt: number;
  /**
   * Epoch timestamp when the agent established its latest connection.
   */
  readonly lastConnectedAt?: number;
  /**
   * Epoch timestamp of the latest valid heartbeat received from the agent.
   */
  readonly lastHeartbeatAt?: number;
  /**
   * Epoch timestamp when the agent was revoked, if applicable.
   */
  readonly revokedAt?: number;
  /**
   * Credential audit metadata (safe to display).
   */
  readonly credential: AgentCredentialMetadata;
  /**
   * Optional audit metadata (e.g. registration IP, hostname).
   */
  readonly metadata?: Record<string, unknown>;
}

/**
 * Request payload submitted to register a new agent.
 */
export interface RegisterAgentRequest {
  readonly workspaceId: string;
  readonly name: string;
  readonly platform: AgentPlatform | string;
  readonly arch: AgentArchitecture | string;
  readonly version: string;
  readonly metadata?: Record<string, unknown>;
}

/**
 * Registration response containing the plaintext secret token.
 * This secret token is returned EXACTLY ONCE upon successful registration.
 */
export interface RegisterAgentResponse {
  readonly agent: AgentDevice;
  /**
   * The cryptographically secure, high-entropy secret token (e.g. "lux_agt_...").
   * This is never stored in plaintext on the server and cannot be retrieved again.
   */
  readonly token: string;
}

/**
 * WebSocket Protocol Message Types (v1)
 */
export type AgentProtocolMessageType =
  | 'agent.hello'
  | 'agent.connected'
  | 'agent.heartbeat'
  | 'agent.heartbeat.ack'
  | 'agent.status'
  | 'agent.error'
  | 'agent.revoked'
  | 'task.offer'
  | 'task.ack'
  | 'task.progress'
  | 'task.checkpoint'
  | 'task.complete'
  | 'task.fail'
  | 'task.renew'
  | 'task.renewed'
  | 'task.cancel'
  | 'task.pause'
  | 'task.page'
  | 'task.nack';

export interface BaseAgentMessage {
  readonly type: AgentProtocolMessageType;
  readonly version: '1.0';
  readonly timestamp: number;
}

export interface AgentHelloMessage extends BaseAgentMessage {
  readonly type: 'agent.hello';
  readonly agentId: string;
  readonly token: string;
  readonly agentVersion: string;
  readonly platform: string;
  readonly arch: string;
}

export interface AgentConnectedMessage extends BaseAgentMessage {
  readonly type: 'agent.connected';
  readonly agentId: string;
  readonly connectionId: string;
  readonly heartbeatIntervalMs: number;
}

export interface AgentHeartbeatMessage extends BaseAgentMessage {
  readonly type: 'agent.heartbeat';
  readonly agentId: string;
  readonly memoryUsageMb?: number;
  readonly uptimeSeconds?: number;
}

export interface AgentHeartbeatAckMessage extends BaseAgentMessage {
  readonly type: 'agent.heartbeat.ack';
  readonly agentId: string;
  readonly receivedAt: number;
}

export interface AgentStatusMessage extends BaseAgentMessage {
  readonly type: 'agent.status';
  readonly agentId: string;
  readonly status: AgentStatus;
  readonly details?: Record<string, unknown>;
}

export interface AgentErrorMessage extends BaseAgentMessage {
  readonly type: 'agent.error';
  readonly code: string;
  readonly message: string;
  readonly fatal?: boolean;
}

export interface AgentRevokedMessage extends BaseAgentMessage {
  readonly type: 'agent.revoked';
  readonly agentId: string;
  readonly reason: string;
}

/* -------------------------------------------------------------------------- */
/* Task channel (M3)                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Assignment offer pushed to the agent that owns the task's lease.
 *
 * The full task is included so the agent never has to fetch it over HTTP
 * before it can start, and so the accepted work is captured by the same
 * message that authenticates the lease.
 */
export interface AgentTaskOfferMessage extends BaseAgentMessage {
  readonly type: 'task.offer';
  readonly agentId: string;
  readonly task: ExplorationTask;
  readonly leaseId: string;
  readonly leaseExpiresAt: number;
  /** One-based dispatch attempt, matching the task's consumed retry budget. */
  readonly attempt: number;
}

/**
 * Confirms that the agent accepted the lease and started the job. Idempotent:
 * replaying an acknowledgement for the current lease is not an error.
 */
export interface AgentTaskAckMessage extends BaseAgentMessage {
  readonly type: 'task.ack';
  readonly agentId: string;
  readonly taskId: string;
  readonly leaseId: string;
}

/**
 * Execution progress. Also renews the lease, so an agent that reports progress
 * does not need a separate renewal for the same interval.
 */
export interface AgentTaskProgressMessage extends BaseAgentMessage {
  readonly type: 'task.progress';
  readonly agentId: string;
  readonly taskId: string;
  readonly leaseId: string;
  /** Completion percentage, 0-100. */
  readonly percent: number;
  /** Short human-readable stage description. */
  readonly message?: string;
}

/** Durable recovery point written by the agent holding the lease. */
export interface AgentTaskCheckpointMessage extends BaseAgentMessage {
  readonly type: 'task.checkpoint';
  readonly agentId: string;
  readonly taskId: string;
  readonly leaseId: string;
  readonly label: string;
  readonly state: Record<string, unknown>;
}

export interface AgentTaskCompleteMessage extends BaseAgentMessage {
  readonly type: 'task.complete';
  readonly agentId: string;
  readonly taskId: string;
  readonly leaseId: string;
  /** Execution summary recorded in the task history. */
  readonly summary?: Record<string, unknown>;
  /**
   * Structured outcome of an exploration run.
   *
   * It travels inside the completion frame on purpose: both are applied in one
   * database transaction, so a task can never be COMPLETED without its report
   * and a report can never be stored for a task that did not complete. Page
   * observations precede this frame on the same task-keyed stream, so the
   * report also cannot be applied before the pages it describes.
   */
  readonly report?: ExplorationReport;
  /**
   * OpenAPI documents generated from the crawl's captured traffic.
   *
   * Separate from {@link report} because a specification is not crawl
   * metadata: it can be hundreds of kilobytes, while the report is capped at
   * 64 KiB. Both are still written in the same transaction as the COMPLETED
   * transition.
   */
  readonly openApi?: ExplorationOpenApiSpec;
}

export interface AgentTaskFailMessage extends BaseAgentMessage {
  readonly type: 'task.fail';
  readonly agentId: string;
  readonly taskId: string;
  readonly leaseId: string;
  readonly error: string;
}

/** Explicit lease extension for long silent phases. */
export interface AgentTaskRenewMessage extends BaseAgentMessage {
  readonly type: 'task.renew';
  readonly agentId: string;
  readonly taskId: string;
  readonly leaseId: string;
}

export interface AgentTaskRenewedMessage extends BaseAgentMessage {
  readonly type: 'task.renewed';
  readonly taskId: string;
  readonly leaseId: string;
  readonly leaseExpiresAt: number;
}

/** Control-plane stop. The server has already cleared the lease. */
export interface AgentTaskCancelMessage extends BaseAgentMessage {
  readonly type: 'task.cancel';
  readonly taskId: string;
  /** Lease the server cancelled; null when the task held none. */
  readonly leaseId: string | null;
  readonly reason: string;
}

/** Control-plane pause. The server has already cleared the lease. */
export interface AgentTaskPauseMessage extends BaseAgentMessage {
  readonly type: 'task.pause';
  readonly taskId: string;
  readonly reason: string;
}

/**
 * Rejection of an agent task action. `retryable` is false for fencing errors:
 * the agent must stop, because another execution now owns the task.
 */
export interface AgentTaskNackMessage extends BaseAgentMessage {
  readonly type: 'task.nack';
  readonly taskId: string;
  readonly leaseId: string | null;
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
}

/**
 * One streamed page observation sent over the agent socket.
 *
 * Kept separate from {@link AgentTaskClientMessage}: pages are observations,
 * not lease actions, and the executor never produces them. On the socket they
 * share the connection and its ordering, so a completion can never overtake the
 * pages it describes.
 */
export interface AgentTaskPageMessage extends BaseAgentMessage {
  readonly type: 'task.page';
  readonly agentId: string;
  readonly page: CrawlPageResult;
}

/** Messages an authenticated agent may send for task execution. */
export type AgentTaskClientMessage =
  | AgentTaskAckMessage
  | AgentTaskProgressMessage
  | AgentTaskCheckpointMessage
  | AgentTaskCompleteMessage
  | AgentTaskFailMessage
  | AgentTaskRenewMessage;

/** Messages the server pushes to an authenticated agent for task execution. */
export type AgentTaskServerMessage =
  | AgentTaskOfferMessage
  | AgentTaskRenewedMessage
  | AgentTaskCancelMessage
  | AgentTaskPauseMessage
  | AgentTaskNackMessage;

export type AgentProtocolMessage =
  | AgentHelloMessage
  | AgentConnectedMessage
  | AgentHeartbeatMessage
  | AgentHeartbeatAckMessage
  | AgentStatusMessage
  | AgentErrorMessage
  | AgentRevokedMessage
  | AgentTaskClientMessage
  | AgentTaskPageMessage
  | AgentTaskServerMessage;



/* ========================================================================== */
/* Identity & Access Contracts                                                */
/* ========================================================================== */

/**
 * Role of a user inside a workspace. Ordered by increasing privilege:
 * viewer < member < admin < owner.
 */
export type WorkspaceRole = 'owner' | 'admin' | 'member' | 'viewer';

export interface AuthUser {
  readonly id: string;
  readonly email: string;
  /**
   * True when the account's email is listed in the deployment's
   * `ADMIN_EMAILS`. Derived from configuration on every session, never from a
   * client assertion or a stored role.
   */
  readonly isAdmin: boolean;
}

export interface AuthWorkspaceSummary {
  readonly id: string;
  readonly name: string;
  readonly role: WorkspaceRole;
}

export interface LoginRequest {
  readonly email: string;
  readonly password: string;
}

export interface LoginResponse {
  readonly accessToken: string;
  /** Epoch milliseconds at which the access token expires. */
  readonly expiresAt: number;
  readonly user: AuthUser;
  readonly workspaces: readonly AuthWorkspaceSummary[];
}

export interface RegisterRequest {
  readonly email: string;
  readonly password: string;
  /** Optional; defaults to a workspace named after the account. */
  readonly workspaceName?: string;
}

/** Registration signs the new account in, so the shape matches login. */
export type RegisterResponse = LoginResponse;

/**
 * Identity of the holder of a valid access token. Used by the dashboard to
 * refresh admin status without forcing a new sign-in when the deployment's
 * `ADMIN_EMAILS` changes.
 */
export interface AuthMeResponse {
  readonly user: AuthUser;
}

/* ========================================================================== */
/* Platform Administration Contracts                                          */
/* ========================================================================== */

export type PlatformNotificationTone = 'info' | 'success' | 'warning' | 'critical';

export const PLATFORM_NOTIFICATION_TONES: readonly PlatformNotificationTone[] = [
  'info',
  'success',
  'warning',
  'critical',
];

/**
 * A site-wide announcement. Only notifications that are active and inside
 * their optional time window are shown on the dashboard homepage.
 */
export interface PlatformNotification {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly tone: PlatformNotificationTone;
  readonly isActive: boolean;
  /** Epoch milliseconds; null means "no start bound". */
  readonly startsAt: number | null;
  /** Epoch milliseconds; null means "no end bound". */
  readonly endsAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface PublicNotificationsResponse {
  readonly notifications: readonly PlatformNotification[];
}

/** One account as seen by platform administration. */
export interface AdminUserSummary {
  readonly id: string;
  readonly email: string;
  readonly createdAt: number;
  readonly disabledAt: number | null;
  readonly workspaceCount: number;
  /** Derived from the deployment's ADMIN_EMAILS, not stored on the row. */
  readonly isAdmin: boolean;
}

export interface AdminUserListResponse {
  readonly users: readonly AdminUserSummary[];
  readonly total: number;
}

export interface AdminSetUserDisabledRequest {
  readonly disabled: boolean;
}

export interface AdminUserResponse {
  readonly user: AdminUserSummary;
}

export interface AdminNotificationInput {
  readonly title: string;
  readonly body: string;
  readonly tone: PlatformNotificationTone;
  readonly isActive?: boolean;
  readonly startsAt?: number | null;
  readonly endsAt?: number | null;
}

export type AdminNotificationUpdateRequest = Partial<AdminNotificationInput>;

export interface AdminNotificationsResponse {
  readonly notifications: readonly PlatformNotification[];
}

export interface AdminNotificationResponse {
  readonly notification: PlatformNotification;
}

export interface AdminDeletedResponse {
  readonly deleted: boolean;
}

export interface AdminReportRange {
  readonly from: number;
  readonly to: number;
  readonly days: number;
}

export interface AdminReportTotals {
  readonly users: number;
  readonly newUsers: number;
  readonly disabledUsers: number;
  readonly workspaces: number;
  readonly agents: number;
  readonly connectedAgents: number;
  readonly tasks: number;
  readonly completedTasks: number;
  readonly failedTasks: number;
  readonly pagesObserved: number;
  readonly pagesWithErrors: number;
  readonly authRequiredPages: number;
  readonly transactions: number;
  readonly openApiSpecs: number;
  readonly openApiEndpoints: number;
}

export interface AdminReportStatusSlice {
  readonly status: string;
  readonly count: number;
}

export interface AdminReportDailyPoint {
  /** UTC calendar day, `YYYY-MM-DD`. */
  readonly date: string;
  readonly tasks: number;
  readonly pages: number;
}

export interface AdminReportWorkspaceSlice {
  readonly workspaceId: string;
  readonly name: string;
  readonly tasks: number;
  readonly pages: number;
}

/** Aggregates over a closed time range. Every number comes from stored rows. */
export interface AdminBusinessReport {
  readonly range: AdminReportRange;
  readonly totals: AdminReportTotals;
  readonly taskStatusBreakdown: readonly AdminReportStatusSlice[];
  readonly daily: readonly AdminReportDailyPoint[];
  readonly topWorkspaces: readonly AdminReportWorkspaceSlice[];
}

/* ========================================================================== */
/* Exploration Task Contracts                                                 */
/* ========================================================================== */

/**
 * Lifecycle of the exploration itself (browser crawling, discovery).
 *
 * This is deliberately separate from {@link TaskProcessingStatus}: a failed
 * OpenAPI/schema generation can be retried against the already-captured
 * evidence without crawling the site again.
 */
export type ExplorationTaskStatus =
  | 'QUEUED'
  | 'INITIALIZING'
  | 'RUNNING'
  | 'WAITING_FOR_AUTHENTICATION'
  | 'PAUSED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

/**
 * Lifecycle of the downstream intelligence pipeline that consumes an
 * exploration's evidence. Independent of {@link ExplorationTaskStatus}.
 */
export type TaskProcessingStatus =
  | 'NOT_STARTED'
  | 'QUEUED'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED';

/**
 * Crawl boundaries stored with the task so an execution agent receives a
 * complete, immutable dispatch payload rather than reconstructing defaults.
 */
export interface ExplorationTaskScope {
  /** Hostnames the agent may visit. Empty means "the start URL's hostname". */
  readonly allowedDomains?: readonly string[];
  /** Maximum link-follow depth from the start URL. */
  readonly maxDepth?: number;
  /** Maximum pages to visit during the exploration. */
  readonly maxPages?: number;
  /** Whether subdomains of an allowed domain are in scope. */
  readonly includeSubdomains?: boolean;
}

/**
 * What an execution agent is asked to do.
 *
 * M3 ships the deterministic `TEST` job so the dispatch, lease, progress,
 * cancellation and recovery paths can be proven without a browser. `EXPLORATION`
 * is reserved for the isolated browser worker in M4 and is not executable yet.
 */
export type ExplorationJobType = 'TEST' | 'EXPLORATION';

/**
 * Last progress an execution agent reported. Coarse by design: this is for
 * operator visibility, while durable recovery state belongs in checkpoints.
 */
export interface ExplorationTaskProgress {
  /** Completion percentage, 0-100. */
  readonly percent: number;
  readonly message: string | null;
  readonly updatedAt: number;
}

export interface ExplorationTask {
  readonly id: string;
  /** Tenant isolation boundary. */
  readonly workspaceId: string;
  /** Operator who requested the task; null when an agent requested it itself. */
  readonly createdByUserId: string | null;
  /** Agent that requested the task from its own CLI; null for operator tasks. */
  readonly createdByAgentId: string | null;
  readonly name: string;
  readonly startUrl: string;
  readonly jobType: ExplorationJobType;
  readonly scope: ExplorationTaskScope;
  readonly explorationStatus: ExplorationTaskStatus;
  readonly processingStatus: TaskProcessingStatus;
  readonly assignedAgentId: string | null;
  /** Fencing token for the current execution lease; null when unleased. */
  readonly leaseId: string | null;
  readonly leaseExpiresAt: number | null;
  /**
   * When the assigned agent confirmed it accepted the lease. Null means the
   * offer is still pending: the gateway re-sends pending offers on reconnect.
   */
  readonly acknowledgedAt: number | null;
  readonly progress: ExplorationTaskProgress | null;
  /** Number of times the task has been dispatched to an agent. */
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly lastError: string | null;
  readonly idempotencyKey: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly startedAt: number | null;
  readonly completedAt: number | null;
  readonly pausedAt: number | null;
  readonly cancelledAt: number | null;
  readonly lastCheckpointAt: number | null;
}

export type ExplorationTaskEventType =
  | 'CREATED'
  | 'STATUS_CHANGED'
  | 'ASSIGNED'
  | 'ACKNOWLEDGED'
  | 'PROGRESS_REPORTED'
  | 'LEASE_RENEWED'
  | 'LEASE_EXPIRED'
  | 'CANCELLED'
  | 'PAUSED'
  | 'RESUMED'
  | 'RETRY_SCHEDULED'
  | 'CHECKPOINT_RECORDED'
  | 'PROCESSING_STATUS_CHANGED';

/** Append-only audit record for a task's lifecycle. */
export interface ExplorationTaskEvent {
  readonly id: string;
  readonly taskId: string;
  /**
   * Monotonic per-task ordering key. History is sorted by this, not by
   * `createdAt`, so events that share a millisecond keep a stable order.
   */
  readonly sequence: number;
  readonly type: ExplorationTaskEventType;
  readonly fromStatus: ExplorationTaskStatus | null;
  readonly toStatus: ExplorationTaskStatus | null;
  readonly actorUserId: string | null;
  readonly actorAgentId: string | null;
  readonly metadata?: Record<string, unknown>;
  readonly createdAt: number;
}

/**
 * Durable recovery point. Checkpoints are ordered per task and are never
 * mutated; recovery replays the newest one an execution agent acknowledged.
 */
export interface ExplorationTaskCheckpoint {
  readonly id: string;
  readonly taskId: string;
  readonly sequence: number;
  readonly label: string;
  readonly state: Record<string, unknown>;
  readonly createdAt: number;
}

export interface CreateExplorationTaskRequest {
  /**
   * Absolute HTTP(S) URL. Optional for `TEST` jobs, which do not visit the
   * network and default to a reserved `.invalid` host.
   */
  readonly startUrl?: string;
  /** Defaults to EXPLORATION. M3 can only execute TEST. */
  readonly jobType?: ExplorationJobType;
  readonly name?: string;
  readonly scope?: ExplorationTaskScope;
  readonly maxAttempts?: number;
}

export interface ListExplorationTasksQuery {
  readonly status?: ExplorationTaskStatus;
  readonly agentId?: string;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface ListExplorationTasksResponse {
  readonly tasks: readonly ExplorationTask[];
  /** Opaque cursor; pass it back to fetch the next page. */
  readonly nextCursor: string | null;
}

export interface AssignExplorationTaskRequest {
  readonly agentId: string;
}

export interface RenewTaskLeaseRequest {
  /** Lease token returned by assignment. A stale token is rejected. */
  readonly leaseId: string;
}

export interface RecordCheckpointRequest {
  readonly label: string;
  readonly state: Record<string, unknown>;
  /**
   * Required while the task is leased. Prevents a superseded execution agent
   * from writing checkpoints over the current one's state.
   */
  readonly leaseId?: string;
}

export interface UpdateTaskProcessingStatusRequest {
  readonly status: TaskProcessingStatus;
}

/** Statuses an execution agent is allowed to report for itself. */
export type ReportableExplorationTaskStatus =
  | 'RUNNING'
  | 'WAITING_FOR_AUTHENTICATION'
  | 'COMPLETED'
  | 'FAILED';

export interface ReportExplorationTaskStatusRequest {
  readonly status: ReportableExplorationTaskStatus;
  /** Human-readable failure reason; required when `status` is FAILED. */
  readonly error?: string;
  /** Required while the task is leased; fences out a superseded agent. */
  readonly leaseId?: string;
}

/* ========================================================================== */
/* Stream transport (Kafka)                                                    */
/* ========================================================================== */

/**
 * Which stream a message belongs to. The envelope says what it is so a consumer
 * can reject a message delivered to the wrong topic instead of acting on it.
 */
export type StreamKind = 'task' | 'report' | 'event' | 'result';

/**
 * Wrapper for every Kafka record.
 *
 * The payload is the same protocol frame the WebSocket used to carry, so the
 * logic on both ends is unchanged. `agentId` and `workspaceId` travel with the
 * record because a Kafka consumer has no authenticated connection to read them
 * from: authority still comes from the leased task row, which is why a mismatched
 * identity is rejected there rather than trusted here.
 */
export interface StreamEnvelope<T> {
  readonly envelope: 1;
  readonly kind: StreamKind;
  readonly agentId: string;
  readonly workspaceId: string;
  readonly sentAt: number;
  readonly payload: T;
}

/**
 * One page observation as it streams out of a crawl.
 *
 * Exactly the fields the dashboard needs; bodies, headers and cookies stay in
 * the agent's artifacts.
 */
export interface CrawlPageResult {
  readonly taskId: string;
  /** One-based dispatch attempt that observed the page. Fences stale runs. */
  readonly attempt: number;
  /** One-based visit order within the run. */
  readonly sequence: number;
  readonly url: string;
  readonly depth: number;
  readonly httpStatus: number | null;
  readonly title: string | null;
  /** Structural hash; identical templates share it. */
  readonly fingerprint: string;
  readonly duplicateOf: string | null;
  readonly linksFound: number;
  readonly transactions: number;
  readonly durationMs: number;
  readonly observedAt: number;
  readonly error: string | null;
  /** True when the page showed a sign-in wall instead of its content. */
  readonly authRequired: boolean;
}

/** How an exploration attempt ended. Only a completed run emits a report. */
export type ExplorationReportOutcome = 'completed';

/** Limits the run actually executed under, after local clamping. */
export interface ExplorationReportLimits {
  readonly maxPages: number;
  readonly maxDepth: number;
  readonly pageTimeoutMs: number;
  readonly settleTimeoutMs: number;
  readonly maxDurationMs: number;
  readonly checkpointEveryPages: number;
}

/** What the crawl counted. All values are observed facts, never projections. */
export interface ExplorationReportTotals {
  readonly pagesVisited: number;
  readonly pagesFailed: number;
  readonly duplicatePages: number;
  /** Pages skipped because they were a sign-in wall on an anonymous crawl. */
  readonly authRequiredPages: number;
  readonly transactionsCaptured: number;
  readonly linksDiscovered: number;
  readonly frontierRemaining: number;
}

/**
 * What the run may say about authentication. Counts and URLs only: credential
 * values never leave the agent process.
 */
export interface ExplorationReportAuthentication {
  readonly strategy: 'form' | 'manual' | 'headers' | 'cookies' | 'session';
  readonly loginUrl: string | null;
  readonly finalUrl: string | null;
  readonly cookies: number | null;
  readonly headers: number;
}

/**
 * Structured outcome of one exploration attempt.
 *
 * Metadata only: pages have their own records on the same ordered stream, and a
 * thousand-URL manifest could approach Kafka's 1 MB record limit. The digest is
 * computed over the streamed `(sequence, url)` pairs, so a replay can be told
 * apart from a second, different execution of the same attempt.
 */
export interface ExplorationReport {
  /** Contract version; bump when a consumer could misread an older shape. */
  readonly version: 1;
  readonly taskId: string;
  /** Dispatch attempt this report belongs to. */
  readonly attempt: number;
  readonly outcome: ExplorationReportOutcome;
  readonly startUrl: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly durationMs: number;
  /** True when a page/depth/time limit stopped the crawl, not an empty frontier. */
  readonly truncatedByLimit: boolean;
  readonly limits: ExplorationReportLimits;
  readonly totals: ExplorationReportTotals;
  readonly authentication: ExplorationReportAuthentication | null;
  /** Pages the agent streamed for this attempt, deduplicated by URL. */
  readonly pageCount: number;
  /** `sha256:<hex>` over `sequence:url` in visit order. */
  readonly pageDigest: string;
  /** Agent-local artifact directory; never contains credential values. */
  readonly artifactDir: string | null;
}

/**
 * A report as stored by the control plane.
 *
 * The original payload is kept verbatim, plus the identity and receive time the
 * server observed. `pageCount`/`pageDigest` are also columns so idempotency is
 * checked without parsing JSON.
 */
export interface ExplorationTaskReport {
  readonly taskId: string;
  readonly attempt: number;
  readonly agentId: string;
  readonly receivedAt: number;
  readonly pageCount: number;
  readonly pageDigest: string;
  readonly report: ExplorationReport;
}

/**
 * A page observation as stored by the control plane.
 *
 * Same facts as {@link CrawlPageResult}, minus the run that produced it: this is
 * what `GET .../tasks/:id/pages` returns.
 */
export interface ExplorationTaskPage {
  readonly taskId: string;
  readonly sequence: number;
  readonly url: string;
  readonly depth: number;
  readonly httpStatus: number | null;
  readonly title: string | null;
  readonly duplicateOf: string | null;
  readonly linksFound: number;
  readonly transactions: number;
  readonly durationMs: number;
  readonly authRequired: boolean;
  readonly error: string | null;
  readonly observedAt: number;
}

/** Serialization format offered for a generated OpenAPI document. */
export type ExplorationOpenApiFormat = 'json' | 'yaml';

/**
 * One exportable OpenAPI document.
 *
 * `content` is the exact text the operator downloads. `byteLength` is the
 * UTF-8 size of that text, which is what the transport budget is measured in;
 * it is not the size of the in-memory document graph.
 */
export interface ExplorationOpenApiDocument {
  readonly format: ExplorationOpenApiFormat;
  readonly contentType: 'application/json' | 'application/yaml';
  readonly byteLength: number;
  readonly content: string;
}

/**
 * Why generated documents did not travel with the completion.
 *
 * Truncating an OpenAPI document would produce a file that lies about the API,
 * so an oversized spec is omitted whole and called out in the metadata.
 */
export interface ExplorationOpenApiOmission {
  readonly reason: 'too-large';
  /** Budget for both documents together, in bytes. */
  readonly limitBytes: number;
  /** Size both documents would have taken, in bytes. */
  readonly byteLength: number;
}

/** What the agent generated, independent of whether content was uploaded. */
export interface ExplorationOpenApiSummary {
  readonly version: '3.1.0';
  /** Distinct method + path operations in the document. */
  readonly endpointCount: number;
  /** Endpoints for which at least one request/response schema was inferred. */
  readonly schemaCount: number;
  /** Relationships discovered between those endpoints. */
  readonly relationshipCount: number;
  /** Captured transactions that survived filtering into the pipeline. */
  readonly sourceTransactions: number;
  readonly generatedAt: number;
  /** Serialized size of each document, even when its content was omitted. */
  readonly jsonBytes: number;
  readonly yamlBytes: number;
  /** Null when both documents travelled with the completion. */
  readonly omission: ExplorationOpenApiOmission | null;
}

/**
 * OpenAPI generation output carried in the completion frame.
 *
 * The task id and attempt make the payload self-describing, matching the
 * report it accompanies. A crawl that observed no API traffic emits no spec at
 * all rather than an empty document.
 */
export interface ExplorationOpenApiSpec {
  readonly version: 1;
  readonly taskId: string;
  readonly attempt: number;
  readonly summary: ExplorationOpenApiSummary;
  readonly json: ExplorationOpenApiDocument | null;
  readonly yaml: ExplorationOpenApiDocument | null;
}

/**
 * A spec as stored by the control plane.
 *
 * Metadata only; the documents are read from the format-specific endpoints so
 * a caller that only wants to know whether a download exists never transfers
 * the whole specification.
 */
export interface ExplorationTaskOpenApi {
  readonly taskId: string;
  readonly attempt: number;
  readonly agentId: string;
  readonly receivedAt: number;
  readonly summary: ExplorationOpenApiSummary;
}


/**
 * Mirror of a durable lifecycle change.
 *
 * PostgreSQL's event log stays the history of record; this is the same fact,
 * published for consumers that are not allowed to query the database: a
 * dashboard, an analytics sink, a webhook fan-out. `type` and `status` are
 * deliberately plain strings so a consumer never rejects a newer server.
 */
export interface TaskStreamEvent {
  readonly taskId: string;
  readonly workspaceId: string;
  /** Assigned agent, or an empty string while the task is unassigned. */
  readonly agentId: string;
  readonly type: string;
  readonly status: string;
  readonly occurredAt: number;
  readonly detail: Record<string, unknown> | null;
}
