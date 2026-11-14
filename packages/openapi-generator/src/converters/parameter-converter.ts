import { URL } from 'node:url';
import type { EndpointAggregate, QueryParamMetadata } from '@luxray/shared';
import type { ParameterObject, SchemaObject } from '../domain/openapi-types.js';
import { extractPathParameterNames } from './path-converter.js';

export interface ParameterConverterOptions {
  readonly includeExtensions?: boolean;
  readonly includeExamples?: boolean;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INTEGER_REGEX = /^-?\d+$/;

/**
 * Checks if a sample value is safe to expose in OpenAPI examples.
 * Rejects redacted tokens, JWTs, authorization headers, and secrets.
 */
export function isSafeExampleValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'boolean' || typeof value === 'number') return true;
  if (typeof value === 'string') {
    if (value.trim() === '') return false;
    if (value.includes('[REDACTED]') || value.includes('***')) return false;
    if (/^(bearer|basic)\s+/i.test(value)) return false;
    // JWT pattern
    if (/^[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/.test(value)) return false;
    // Common secret patterns
    if (/^(sk_live|sk_test|api_key|token)_[a-zA-Z0-9]+$/i.test(value)) return false;
    return true;
  }
  return false;
}

/**
 * Extracts sample values corresponding specifically to paramName from sample URLs based on pathTemplate.
 */
export function extractParamSampleValues(
  paramName: string,
  pathTemplate: string,
  sampleUrls: readonly string[] = [],
): string[] {
  const templateSegments = pathTemplate.split('/').filter(Boolean);
  const paramIndex = templateSegments.findIndex(
    (seg) => seg === `:${paramName}` || seg === `{${paramName}}`,
  );
  if (paramIndex === -1) return [];

  const samples: string[] = [];

  for (const urlStr of sampleUrls) {
    try {
      const url = new URL(urlStr, 'https://example.com');
      const segments = url.pathname.split('/').filter(Boolean);

      // 1. Direct index match if segment lengths align
      if (segments.length === templateSegments.length && segments[paramIndex]) {
        samples.push(segments[paramIndex]);
        continue;
      }

      // 2. Relative alignment matching adjacent static segments
      if (paramIndex > 0) {
        const prevStatic = templateSegments[paramIndex - 1];
        if (prevStatic && !prevStatic.startsWith(':') && !prevStatic.startsWith('{')) {
          const matchIdx = segments.indexOf(prevStatic);
          const nextVal = matchIdx !== -1 ? segments[matchIdx + 1] : undefined;
          if (nextVal) {
            samples.push(nextVal);
            continue;
          }
        }
      }

      // 3. Fallback: if paramIndex is within bounds
      const boundVal = segments[paramIndex];
      if (boundVal) {
        samples.push(boundVal);
      }
    } catch {
      // Ignore malformed URL
    }
  }

  return samples.filter((s): s is string => Boolean(s));
}

/**
 * Heuristically detects scalar type and format of a path parameter from actual observed samples.
 */
export function inferPathParameterSchema(
  paramName: string,
  pathTemplate: string,
  sampleUrls: readonly string[] = [],
): SchemaObject {
  const samples = extractParamSampleValues(paramName, pathTemplate, sampleUrls);

  if (samples.length > 0) {
    if (samples.every((s) => UUID_REGEX.test(s))) {
      return { type: 'string', format: 'uuid' };
    }

    if (samples.every((s) => INTEGER_REGEX.test(s))) {
      return { type: 'integer' };
    }

    return { type: 'string' };
  }

  return { type: 'string' };
}

/**
 * Converts observed path parameters to OpenAPI ParameterObject array.
 * Enforces OpenAPI requirement that path parameters MUST have required: true.
 */
export function convertPathParameters(
  endpoint: EndpointAggregate,
): ParameterObject[] {
  const pathTemplate = endpoint.identity?.pathname ?? '';
  const paramNames = extractPathParameterNames(pathTemplate);
  const parameters: ParameterObject[] = [];

  for (const name of paramNames) {
    const schema = inferPathParameterSchema(name, pathTemplate, endpoint.sampleUrls);
    const paramObj: ParameterObject = {
      name,
      in: 'path',
      required: true,
      description: `Path parameter ${name}`,
      schema,
    };
    parameters.push(paramObj);
  }

  return parameters;
}

/**
 * Converts QueryParamMetadata from endpoint aggregate into an OpenAPI ParameterObject.
 * Employs conservative contract semantics: observed presence does not imply contract requiredness.
 */
function convertQueryParam(
  paramName: string,
  meta: QueryParamMetadata,
  totalObservations: number,
  options: ParameterConverterOptions = {},
): ParameterObject {
  let schema: SchemaObject;

  if (meta.isArray) {
    const itemType = meta.types.includes('number')
      ? 'number'
      : meta.types.includes('boolean')
        ? 'boolean'
        : 'string';
    schema = {
      type: 'array',
      items: { type: itemType },
    };
  } else if (meta.types.includes('number') && meta.types.length === 1) {
    schema = { type: 'number' };
  } else if (meta.types.includes('boolean') && meta.types.length === 1) {
    schema = { type: 'boolean' };
  } else {
    schema = { type: 'string' };
  }

  // Contract requirement: query parameters are optional by default in REST APIs
  // Observed presence is recorded in analytical metadata
  const paramObj: ParameterObject = {
    name: paramName,
    in: 'query',
    required: false,
    description: `Query parameter ${paramName}`,
    schema,
  };

  if (options.includeExtensions !== false) {
    const ext = paramObj as unknown as Record<string, unknown>;
    const isAlwaysObserved = totalObservations > 0 && meta.occurrences >= totalObservations;
    ext['x-luxray-observed-presence'] = isAlwaysObserved ? 'always' : 'optional';
    ext['x-luxray-occurrences'] = meta.occurrences;
    ext['x-luxray-total-observations'] = totalObservations;
  }

  if (
    options.includeExamples !== false &&
    meta.sampleValues &&
    meta.sampleValues.length > 0 &&
    isSafeExampleValue(meta.sampleValues[0])
  ) {
    paramObj.example = meta.sampleValues[0];
  }

  return paramObj;
}

/**
 * Converts all query parameters of an endpoint aggregate to OpenAPI ParameterObjects.
 */
export function convertQueryParameters(
  endpoint: EndpointAggregate,
  options: ParameterConverterOptions = {},
): ParameterObject[] {
  const parameters: ParameterObject[] = [];
  const queryParams = endpoint.queryParams ?? {};

  for (const [name, meta] of Object.entries(queryParams)) {
    parameters.push(convertQueryParam(name, meta, endpoint.observationCount, options));
  }

  return parameters.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Extracts and combines all parameters (path and query) for an endpoint.
 */
export function convertEndpointParameters(
  endpoint: EndpointAggregate,
  options: ParameterConverterOptions = {},
): ParameterObject[] {
  const pathParams = convertPathParameters(endpoint);
  const queryParams = convertQueryParameters(endpoint, options);
  return [...pathParams, ...queryParams];
}
