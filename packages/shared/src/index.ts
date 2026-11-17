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
  | 'agent.revoked';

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

export type AgentProtocolMessage =
  | AgentHelloMessage
  | AgentConnectedMessage
  | AgentHeartbeatMessage
  | AgentHeartbeatAckMessage
  | AgentStatusMessage
  | AgentErrorMessage
  | AgentRevokedMessage;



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
