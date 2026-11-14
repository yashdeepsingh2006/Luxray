import type {
  EndpointAggregate,
  EndpointSchemaAggregate,
  InferredResponseDefinition,
} from '@luxray/shared';
import type {
  MediaTypeObject,
  OpenApiVersion,
  ResponseObject,
  ResponsesObject,
} from '../domain/openapi-types.js';
import {
  convertSchema,
  type SchemaRefResolver,
} from './schema-converter.js';
import { normalizeMediaType } from './request-converter.js';

export interface ResponseConverterOptions {
  readonly openApiVersion?: OpenApiVersion;
  readonly includeExtensions?: boolean;
  readonly includeExamples?: boolean;
  readonly refResolver?: SchemaRefResolver;
}

const HTTP_STATUS_DESCRIPTIONS: Record<number, string> = {
  200: 'OK - Successful response',
  201: 'Created - Resource created successfully',
  202: 'Accepted - Request accepted for processing',
  204: 'No Content - Request succeeded with no response body',
  301: 'Moved Permanently',
  302: 'Found',
  304: 'Not Modified',
  400: 'Bad Request - Client error in request parameters or body',
  401: 'Unauthorized - Authentication credentials required or invalid',
  403: 'Forbidden - Insufficient permissions to access resource',
  404: 'Not Found - The requested resource does not exist',
  405: 'Method Not Allowed',
  409: 'Conflict - Request conflict with current state of resource',
  422: 'Unprocessable Entity - Semantic errors in request payload',
  429: 'Too Many Requests - Rate limit exceeded',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

/**
 * Returns a human-friendly description for an HTTP status code.
 */
export function getStatusDescription(statusCode: number): string {
  return HTTP_STATUS_DESCRIPTIONS[statusCode] ?? `HTTP ${statusCode} response`;
}

/**
 * Converts InferredResponseDefinitions and EndpointAggregate status codes into OpenAPI ResponsesObject.
 */
export function convertResponses(
  schemaAggregate: EndpointSchemaAggregate | undefined,
  endpointAggregate: EndpointAggregate | undefined,
  options: ResponseConverterOptions = {},
): ResponsesObject {
  const responses: ResponsesObject = {};

  // First, extract schemas from EndpointSchemaAggregate if available
  const responseMap = schemaAggregate?.responses ?? {};
  const statusCodes = new Set<number>();

  for (const statusCodeStr of Object.keys(responseMap)) {
    const code = Number(statusCodeStr);
    if (!isNaN(code)) statusCodes.add(code);
  }

  // Also include status codes observed in EndpointAggregate
  if (endpointAggregate?.statusCodes) {
    for (const codeStr of Object.keys(endpointAggregate.statusCodes)) {
      const code = Number(codeStr);
      if (!isNaN(code)) statusCodes.add(code);
    }
  }

  // Default fallback if no status codes known
  if (statusCodes.size === 0) {
    statusCodes.add(200);
  }

  const sortedCodes = Array.from(statusCodes).sort((a, b) => a - b);

  for (const statusCode of sortedCodes) {
    const codeStr = statusCode.toString() as `${1 | 2 | 3 | 4 | 5}${number}${number}`;
    const mediaTypeDefinitions = (responseMap as Record<number, Record<string, InferredResponseDefinition>>)[statusCode] ?? {};
    const mediaTypeEntries = Object.entries(mediaTypeDefinitions) as [string, InferredResponseDefinition][];

    const description = getStatusDescription(statusCode);

    // 204 No Content has no body
    if (statusCode === 204) {
      responses[codeStr] = {
        description,
      };
      continue;
    }

    if (mediaTypeEntries.length === 0) {
      // Empty response or un-inferred schema
      responses[codeStr] = {
        description,
      };
      continue;
    }

    const content: Record<string, MediaTypeObject> = {};

    for (const [rawType, def] of mediaTypeEntries) {
      const mediaType = normalizeMediaType(rawType || def.mediaType || def.contentType);
      const schema = convertSchema(def.schema, {
        openApiVersion: options.openApiVersion,
        includeExamples: options.includeExamples,
        refResolver: options.refResolver,
      });

      const mediaTypeObj: MediaTypeObject = {
        schema,
      };

      if (
        options.includeExtensions !== false &&
        def.provenance?.confidence
      ) {
        (mediaTypeObj as Record<string, unknown>)['x-luxray-confidence'] =
          def.provenance.confidence.score;
        (mediaTypeObj as Record<string, unknown>)['x-luxray-observations'] =
          def.provenance.totalObservations;
      }

      content[mediaType] = mediaTypeObj;
    }

    const responseObj: ResponseObject = {
      description,
      content,
    };

    responses[codeStr] = responseObj;
  }

  return responses;
}
