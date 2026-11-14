import type { EndpointSchemaAggregate, InferredRequestDefinition } from '@luxray/shared';
import type {
  MediaTypeObject,
  OpenApiVersion,
  RequestBodyObject,
} from '../domain/openapi-types.js';
import {
  convertSchema,
  type SchemaRefResolver,
} from './schema-converter.js';

export interface RequestConverterOptions {
  readonly method?: string;
  readonly openApiVersion?: OpenApiVersion;
  readonly includeExtensions?: boolean;
  readonly includeExamples?: boolean;
  readonly refResolver?: SchemaRefResolver;
}

/**
 * Standardizes raw media types to clean content type keys (e.g. "application/json; charset=utf-8" -> "application/json").
 */
export function normalizeMediaType(rawType?: string): string {
  if (!rawType) return 'application/json';
  const clean = (rawType.split(';')[0] ?? '').trim().toLowerCase();
  return clean || 'application/json';
}

/**
 * Converts InferredRequestDefinition or EndpointSchemaAggregate requests to OpenAPI RequestBodyObject.
 * Employs defensible contract semantics: request body is only marked required when mutation method,
 * zero empty body observations, and high confidence evidence exist.
 */
export function convertRequestBody(
  schemaAggregate: EndpointSchemaAggregate | undefined,
  options: RequestConverterOptions = {},
): RequestBodyObject | undefined {
  if (!schemaAggregate) return undefined;

  const content: Record<string, MediaTypeObject> = {};
  let hasContent = false;

  // Primary request or multiple requests by media type
  const requests: InferredRequestDefinition[] = [];
  if (schemaAggregate.requests) {
    requests.push(...Object.values(schemaAggregate.requests));
  } else if (schemaAggregate.request) {
    requests.push(schemaAggregate.request);
  }

  if (requests.length === 0) return undefined;

  for (const reqDef of requests) {
    if (!reqDef || !reqDef.schema) continue;

    const mediaType = normalizeMediaType(reqDef.mediaType || reqDef.contentType);
    const schema = convertSchema(reqDef.schema, {
      openApiVersion: options.openApiVersion,
      includeExamples: options.includeExamples,
      refResolver: options.refResolver,
    });

    const mediaTypeObj: MediaTypeObject = {
      schema,
    };

    if (
      options.includeExtensions !== false &&
      reqDef.provenance?.confidence
    ) {
      (mediaTypeObj as Record<string, unknown>)['x-luxray-confidence'] =
        reqDef.provenance.confidence.score;
      (mediaTypeObj as Record<string, unknown>)['x-luxray-observations'] =
        reqDef.provenance.totalObservations;
    }

    content[mediaType] = mediaTypeObj;
    hasContent = true;
  }

  if (!hasContent) return undefined;

  // Defensible contract requiredness evaluation
  const upperMethod = (options.method || 'POST').toUpperCase();
  const isMutation = ['POST', 'PUT', 'PATCH'].includes(upperMethod);
  const totalObs = requests.reduce((acc, r) => acc + (r.provenance?.totalObservations ?? 0), 0);
  const emptyObs = requests.reduce((acc, r) => acc + (r.provenance?.emptyBodyObservations ?? 0), 0);
  const minConf = requests.length > 0
    ? Math.min(...requests.map((r) => r.provenance?.confidence?.score ?? 0))
    : 0;

  const isDefensiblyRequired = isMutation && totalObs >= 3 && emptyObs === 0 && minConf >= 0.75;

  const reqBodyObj: RequestBodyObject = {
    description: 'Request payload',
    required: isDefensiblyRequired,
    content,
  };

  if (options.includeExtensions !== false) {
    const ext = reqBodyObj as unknown as Record<string, unknown>;
    ext['x-luxray-empty-body-observations'] = emptyObs;
    ext['x-luxray-observed-presence'] = emptyObs === 0 ? 'always' : 'optional';
  }

  return reqBodyObj;
}
