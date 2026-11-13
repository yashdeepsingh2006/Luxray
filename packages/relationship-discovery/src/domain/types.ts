import type {
  ApiRelationship,
  EndpointAggregate,
  EndpointClassification,
  EndpointClassificationType,
  EndpointSchemaAggregate,
  EndpointTopologyType,
  EntityCardinality,
  EvidenceKind,
  EvidenceRecord,
  HttpMethod,
  RelationshipConfidence,
  RelationshipConfidenceTier,
  RelationshipStatus,
  RelationshipType,
  ResourceCandidate,
} from '@luxray/shared';

export type {
  ApiRelationship,
  EndpointAggregate,
  EndpointClassification,
  EndpointClassificationType,
  EndpointSchemaAggregate,
  EndpointTopologyType,
  EntityCardinality,
  EvidenceKind,
  EvidenceRecord,
  HttpMethod,
  RelationshipConfidence,
  RelationshipConfidenceTier,
  RelationshipStatus,
  RelationshipType,
  ResourceCandidate,
};

/**
 * Origin location of an identifier candidate within an endpoint contract.
 */
export type IdentifierLocation =
  | 'path_param'
  | 'query_param'
  | 'request_body'
  | 'response_body';

/**
 * Extracted candidate identifier attribute from path, query, or schema payload.
 */
export interface IdentifierCandidate {
  /** Original name of the property or parameter, e.g. "userId", "id", "author_id" */
  readonly name: string;
  /** Normalized name for fuzzy matching, e.g. "userid" */
  readonly canonicalName: string;
  /** Deep access path, e.g. "path.userId", "response.id", "response.items[].userId" */
  readonly propertyPath: string;
  /** Location where this identifier is observed */
  readonly location: IdentifierLocation;
  /** Primitive or structural type of the identifier */
  readonly type:
    | 'string'
    | 'number'
    | 'integer'
    | 'boolean'
    | 'object'
    | 'array'
    | 'unknown';
  /** Detected format, e.g. 'uuid', 'cuid', 'int32' */
  readonly format?: string;
  /**
   * Salted cryptographic fingerprints of observed values for privacy-preserving overlap matching.
   * Prevents leaking raw PII, emails, tokens, or UUIDs into relationship models.
   */
  readonly sampleFingerprints?: readonly string[];
  /** Redacted / sanitized sample values observed for value-overlap calculation */
  readonly sampleValues: readonly (string | number)[];
  /** Endpoint identifier that owns this identifier candidate */
  readonly endpointId: string;
  /** Heuristic marker indicating this is likely a primary key in its endpoint context */
  readonly isPrimaryKeyCandidate?: boolean;
  /** Heuristic marker indicating this is likely a foreign key reference in its endpoint context */
  readonly isForeignKeyCandidate?: boolean;
}

/**
 * Configuration options for the API Relationship Discovery Engine.
 */
export interface DiscoveryEngineOptions {
  /** Minimum confidence threshold to retain a relationship (0.0 to 1.0, default 0.3) */
  readonly minConfidence?: number;
  /** Maximum nesting depth to inspect in schema bodies (default 5) */
  readonly maxSchemaDepth?: number;
  /** Maximum number of sample values retained per identifier for overlap checking (default 50) */
  readonly maxSampleValues?: number;
  /**
   * Secret key used for HMAC-SHA-256 privacy-preserving identifier fingerprinting.
   * If not configured or empty, value-overlap fingerprinting is explicitly disabled.
   * Never falls back to plaintext comparisons or hardcoded insecure keys.
   *
   * SECURITY NOTE - PSEUDONYMIZATION VS ANONYMIZATION:
   * HMAC-SHA-256 produces pseudonymous digests, not irreversibly anonymized tokens.
   * When the underlying identifier domain is predictable or small (e.g., sequential
   * integer IDs 1..1000, short postal codes, or enumeration values), an adversary
   * with dictionary access can re-identify values via offline dictionary attacks.
   *
   * REQUIREMENTS & LIFECYCLE:
   * 1. Callers must supply high-entropy secrets (>= 32 bytes / 256 bits of cryptographically
   *    random data) per workspace or tenant.
   * 2. Key rotation: Callers can update the key via engine options or `setFingerprintSecret()`.
   *    Rotating the secret invalidates prior in-memory digests and recalculates value-overlap
   *    evidence on the next discovery execution, while preserving user CONFIRMED and REJECTED
   *    governance decisions.
   */
  readonly fingerprintSecret?: string;
  /** Path prefixes stripped when identifying domain resources (e.g. ['/api', '/v1']) */
  readonly stripPrefixes?: readonly string[];
  /** Action verbs that denote procedural endpoints rather than resource nouns */
  readonly actionVerbs?: readonly string[];
}

/**
 * Telemetry and performance metrics captured during relationship discovery.
 */
export interface DiscoveryMetrics {
  /** Total number of endpoints analyzed */
  readonly totalEndpoints: number;
  /** Number of endpoint pairs actually evaluated */
  readonly evaluatedPairs: number;
  /** Number of endpoint pairs pruned before detailed evaluation */
  readonly prunedPairs: number;
  /** Total number of identifier candidate pair comparisons evaluated */
  readonly evaluatedIdentifierComparisons: number;
  /** Number of valid relationships discovered */
  readonly discoveredRelationships: number;
  /** Milliseconds spent extracting parameters and schema identifiers */
  readonly extractionTimeMs: number;
  /** Milliseconds spent matching identifiers and scoring relationships */
  readonly scoringTimeMs: number;
  /** Total wall-clock time in milliseconds */
  readonly totalTimeMs: number;
}
