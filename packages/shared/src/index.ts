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
