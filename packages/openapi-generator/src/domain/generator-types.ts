import type {
  ApiRelationship,
  EndpointAggregate,
  EndpointSchemaAggregate,
} from '@luxray/shared';
import type { InfoObject, OpenApiVersion, ServerObject } from './openapi-types.js';

export interface OpenApiGeneratorOptions {
  /** Target OpenAPI version specification (default: '3.1.0') */
  readonly openApiVersion?: OpenApiVersion;
  /** Document information metadata */
  readonly info?: Partial<InfoObject>;
  /** Server list. If omitted or empty, auto-derived from endpoint origins */
  readonly servers?: ServerObject[];
  /** Whether to output Luxray analytical extensions (x-luxray-*) (default: true) */
  readonly includeExtensions?: boolean;
  /** Whether to generate OpenAPI 3 Link objects from discovered relationships (default: true) */
  readonly generateLinks?: boolean;
  /** Minimum relationship confidence score required to generate Link objects (default: 0.5) */
  readonly minRelationshipConfidence?: number;
  /** Whether to extract and deduplicate common schemas into components.schemas (default: true) */
  readonly extractComponents?: boolean;
  /** Output formatting format (default: 'object') */
  readonly outputFormat?: 'object' | 'json' | 'yaml';
  /** Indentation spaces for JSON/YAML string serialization (default: 2) */
  readonly indent?: number;
  /** Custom operation ID generator function */
  readonly operationIdGenerator?: (
    method: string,
    pathTemplate: string,
    resourceName?: string,
  ) => string;
}

export interface GenerationInput {
  readonly endpoints: readonly EndpointAggregate[];
  readonly schemas?: readonly EndpointSchemaAggregate[];
  readonly relationships?: readonly ApiRelationship[];
}

export interface GenerationMetrics {
  readonly totalPaths: number;
  readonly totalOperations: number;
  readonly totalParameters: number;
  readonly totalSchemas: number;
  readonly totalComponents: number;
  readonly totalLinks: number;
  readonly generationTimeMs: number;
}
