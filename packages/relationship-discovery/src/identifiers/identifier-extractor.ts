import { createHmac } from 'node:crypto';
import type {
  EndpointAggregate,
  EndpointSchemaAggregate,
  FieldMetadata,
  InferredArraySchema,
  InferredObjectSchema,
  InferredPrimitiveSchema,
  InferredSchema,
} from '@luxray/shared';
import type {
  DiscoveryEngineOptions,
  IdentifierCandidate,
  IdentifierLocation,
} from '../domain/types.js';
import {
  extractParamName,
  extractPathHierarchy,
  isParameterSegment,
} from '../resources/resource-identifier.js';

export const SENSITIVE_IDENTIFIER_SUBSTRINGS: readonly string[] = [
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'api_key',
  'privatekey',
  'private_key',
  'authkey',
  'auth_key',
  'authcode',
  'auth_code',
  'authtoken',
  'auth_token',
  'sessionkey',
  'bearer',
  'authorization',
  'cookie',
  'cvv',
  'cvc',
  'ssn',
  'pin',
  'otp',
  'passcode',
  'signature',
];

/**
 * Computes an HMAC-SHA-256 cryptographic fingerprint for an identifier sample value.
 * Requires an explicit secret key (e.g. per-workspace or per-tenant).
 * Never uses a hardcoded fallback.
 */
export function computeHmacFingerprint(
  val: string | number,
  secretKey: string,
): string {
  if (!secretKey || secretKey.trim().length === 0) {
    throw new Error(
      'computeHmacFingerprint requires an explicit, non-empty secretKey.',
    );
  }
  return createHmac('sha256', secretKey.trim())
    .update(String(val))
    .digest('hex')
    .slice(0, 32);
}

/**
 * Backward-compatible wrapper for keyed fingerprinting.
 */
export function computeSaltedFingerprint(
  val: string | number,
  secretKey?: string,
): string {
  if (!secretKey) {
    throw new Error(
      'Fingerprinting requires an explicit secret key. No hardcoded default fallback is permitted.',
    );
  }
  return computeHmacFingerprint(val, secretKey);
}

export interface EndpointInput {
  readonly id: string;
  readonly method: string;
  readonly pathTemplate: string;
  readonly queryParams?: EndpointAggregate['queryParams'];
  readonly sampleUrls?: readonly string[];
}

/**
 * Normalizes property name to a lowercase alphanumeric string for fuzzy comparison.
 * e.g. "userId", "user_id", "user-id", "UserID" -> "userid"
 */
export function canonicalizeIdentifierName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Checks whether a property or parameter name looks like an entity identifier.
 * Automatically rejects sensitive credentials and secret keywords.
 */
export function isIdentifierName(name: string): boolean {
  const lower = name.toLowerCase().replace(/[-_]/g, '');

  // Reject credentials, passwords, tokens, API keys, and OTPs
  for (const sensitive of SENSITIVE_IDENTIFIER_SUBSTRINGS) {
    if (lower.includes(sensitive.replace(/[-_]/g, ''))) {
      return false;
    }
  }

  if (lower === 'id' || lower === 'uuid' || lower === 'pk' || lower === 'slug') {
    return true;
  }
  return (
    lower.endsWith('id') ||
    lower.endsWith('uuid') ||
    lower.endsWith('slug') ||
    (lower.endsWith('key') && !lower.includes('secret') && !lower.includes('auth')) ||
    (lower.endsWith('code') && !lower.includes('pin') && !lower.includes('otp'))
  );
}

/**
 * Attempts to parse sample parameter values from sample URLs given a path template.
 */
export function extractPathSamplesFromUrls(
  pathTemplate: string,
  sampleUrls?: readonly string[],
): Map<string, string[]> {
  const paramSamples = new Map<string, string[]>();
  if (!sampleUrls || sampleUrls.length === 0) {
    return paramSamples;
  }

  const templateSegments = pathTemplate
    .split('/')
    .filter((s) => s.length > 0);

  for (const urlStr of sampleUrls) {
    try {
      const parsed = new URL(urlStr, 'https://example.local');
      const actualSegments = parsed.pathname
        .split('/')
        .filter((s) => s.length > 0);

      // Find offset if path template has prefixes or vice versa
      if (actualSegments.length >= templateSegments.length) {
        const offset = actualSegments.length - templateSegments.length;
        for (let i = 0; i < templateSegments.length; i++) {
          const tSeg = templateSegments[i]!;
          if (isParameterSegment(tSeg)) {
            const paramName = extractParamName(tSeg);
            const actualVal = actualSegments[offset + i];
            if (actualVal) {
              const existing = paramSamples.get(paramName) ?? [];
              if (!existing.includes(actualVal)) {
                existing.push(actualVal);
                paramSamples.set(paramName, existing);
              }
            }
          }
        }
      }
    } catch {
      // Ignore URL parsing errors
    }
  }

  return paramSamples;
}

/**
 * Normalizes endpoint input from either an EndpointAggregate or custom EndpointInput.
 */
export function normalizeEndpointInput(
  endpoint: EndpointAggregate | EndpointInput,
): EndpointInput {
  if ('identity' in endpoint) {
    return {
      id: endpoint.identity.id,
      method: endpoint.identity.method,
      pathTemplate: endpoint.identity.pathname,
      queryParams: endpoint.queryParams,
      sampleUrls: endpoint.sampleUrls,
    };
  }
  return endpoint;
}

/**
 * Safely extracts primitive scalar sample values from schema or field metadata.
 */
export function sanitizeSampleValues(
  rawSamples?: readonly unknown[],
  maxCount = 50,
): readonly (string | number)[] {
  if (!rawSamples || !Array.isArray(rawSamples)) {
    return [];
  }
  const clean: (string | number)[] = [];
  const seen = new Set<string>();

  for (const val of rawSamples) {
    if (val === null || val === undefined) continue;
    if (typeof val === 'string' || typeof val === 'number') {
      const key = `${typeof val}:${val}`;
      if (!seen.has(key)) {
        seen.add(key);
        clean.push(val);
        if (clean.length >= maxCount) break;
      }
    }
  }

  return clean;
}

/**
 * Extracts candidate identifiers from an endpoint's path and query parameters.
 */
export function extractEndpointParamIdentifiers(
  endpoint: EndpointInput,
  options?: DiscoveryEngineOptions,
): IdentifierCandidate[] {
  const candidates: IdentifierCandidate[] = [];
  const hierarchy = extractPathHierarchy(endpoint.pathTemplate, {
    stripPrefixes: options?.stripPrefixes,
  });

  const pathSamples = extractPathSamplesFromUrls(
    endpoint.pathTemplate,
    endpoint.sampleUrls,
  );

  const secretKey = options?.fingerprintSecret?.trim();

  // Extract from path parameters
  for (const [resource, paramName] of hierarchy.resourceParams.entries()) {
    const canonical = canonicalizeIdentifierName(paramName);
    const samples = (pathSamples.get(paramName) ?? []).slice(
      0,
      options?.maxSampleValues ?? 50,
    );
    const fingerprints =
      secretKey && secretKey.length > 0
        ? samples.map((s) => computeHmacFingerprint(s, secretKey))
        : undefined;

    candidates.push({
      name: paramName,
      canonicalName: canonical,
      propertyPath: `path.${paramName}`,
      location: 'path_param',
      type: 'string', // Path segments default to string unless known
      sampleFingerprints: fingerprints,
      sampleValues: samples,
      endpointId: endpoint.id,
      isPrimaryKeyCandidate: true,
    });
  }

  // Also check raw segments for any other path params not tied to a recognized resource
  const rawSegments = endpoint.pathTemplate.split('/').filter((s) => s.length > 0);
  for (const seg of rawSegments) {
    if (isParameterSegment(seg)) {
      const paramName = extractParamName(seg);
      if (!candidates.some((c) => c.name === paramName)) {
        const canonical = canonicalizeIdentifierName(paramName);
        const samples = (pathSamples.get(paramName) ?? []).slice(
          0,
          options?.maxSampleValues ?? 50,
        );
        const fingerprints =
          secretKey && secretKey.length > 0
            ? samples.map((s) => computeHmacFingerprint(s, secretKey))
            : undefined;

        candidates.push({
          name: paramName,
          canonicalName: canonical,
          propertyPath: `path.${paramName}`,
          location: 'path_param',
          type: 'string',
          sampleFingerprints: fingerprints,
          sampleValues: samples,
          endpointId: endpoint.id,
          isPrimaryKeyCandidate: true,
        });
      }
    }
  }

  // Extract from query parameters
  if (endpoint.queryParams) {
    for (const [paramName, meta] of Object.entries(endpoint.queryParams)) {
      if (isIdentifierName(paramName)) {
        const canonical = canonicalizeIdentifierName(paramName);
        const inferredType = meta.types.includes('number')
          ? 'number'
          : meta.types.includes('string')
            ? 'string'
            : 'unknown';
        const cleanSamples = sanitizeSampleValues(
          meta.sampleValues,
          options?.maxSampleValues ?? 50,
        );
        const fingerprints =
          secretKey && secretKey.length > 0
            ? cleanSamples.map((s) => computeHmacFingerprint(s, secretKey))
            : undefined;

        candidates.push({
          name: paramName,
          canonicalName: canonical,
          propertyPath: `query.${paramName}`,
          location: 'query_param',
          type: inferredType,
          sampleFingerprints: fingerprints,
          sampleValues: cleanSamples,
          endpointId: endpoint.id,
          isForeignKeyCandidate: true,
        });
      }
    }
  }

  return candidates;
}

/**
 * Recursively traverses an inferred schema to find identifier properties.
 */
function traverseSchemaForIdentifiers(
  schema: InferredSchema,
  currentPath: string,
  location: IdentifierLocation,
  endpointId: string,
  results: IdentifierCandidate[],
  currentDepth: number,
  maxDepth: number,
  maxSampleValues: number,
  secretKey?: string,
): void {
  if (!schema || !schema.type || currentDepth > maxDepth) return;

  if (schema.type === 'object') {
    const obj = schema as InferredObjectSchema;
    if (!obj.fields) return;
    for (const [fieldName, fieldMeta] of Object.entries(obj.fields)) {
      if (!fieldMeta) continue;
      const fieldPath = currentPath ? `${currentPath}.${fieldName}` : fieldName;
      const childSchema = fieldMeta.schema;

      if (isIdentifierName(fieldName)) {
        let type:
          | 'string'
          | 'number'
          | 'integer'
          | 'boolean'
          | 'object'
          | 'array'
          | 'unknown' = 'unknown';
        let format: string | undefined;

        if (childSchema) {
          if (childSchema.type === 'string') {
            type = 'string';
          } else if (childSchema.type === 'integer') {
            type = 'integer';
          } else if (childSchema.type === 'number') {
            type = 'number';
          } else if (childSchema.type === 'boolean') {
            type = 'boolean';
          } else if (childSchema.type === 'object') {
            type = 'object';
          } else if (childSchema.type === 'array') {
            type = 'array';
          }
        }

        const isPk =
          fieldName.toLowerCase() === 'id' ||
          fieldName.toLowerCase() === '_id' ||
          fieldName.toLowerCase() === 'uuid';
        const isFk = !isPk && isIdentifierName(fieldName);

        const cleanSamples = sanitizeSampleValues(
          fieldMeta.sampleValues,
          maxSampleValues,
        );
        const fingerprints =
          secretKey && secretKey.length > 0
            ? cleanSamples.map((s) => computeHmacFingerprint(s, secretKey))
            : undefined;

        results.push({
          name: fieldName,
          canonicalName: canonicalizeIdentifierName(fieldName),
          propertyPath: `${location}.${fieldPath}`,
          location,
          type,
          format,
          sampleFingerprints: fingerprints,
          sampleValues: cleanSamples,
          endpointId,
          isPrimaryKeyCandidate: isPk,
          isForeignKeyCandidate: isFk,
        });
      }

      // Recurse into nested object or array
      if (childSchema && (childSchema.type === 'object' || childSchema.type === 'array')) {
        traverseSchemaForIdentifiers(
          childSchema,
          fieldPath,
          location,
          endpointId,
          results,
          currentDepth + 1,
          maxDepth,
          maxSampleValues,
          secretKey,
        );
      }
    }
  } else if (schema.type === 'array') {
    const arr = schema as InferredArraySchema & { items?: InferredSchema };
    const child = arr.itemSchema ?? arr.items;
    if (child) {
      const itemPath = `${currentPath}[]`;
      traverseSchemaForIdentifiers(
        child,
        itemPath,
        location,
        endpointId,
        results,
        currentDepth + 1,
        maxDepth,
        maxSampleValues,
        secretKey,
      );
    }
  } else if (schema.type === 'union') {
    for (const variant of schema.variants) {
      if (variant.type === 'object' || variant.type === 'array') {
        traverseSchemaForIdentifiers(
          variant,
          currentPath,
          location,
          endpointId,
          results,
          currentDepth + 1,
          maxDepth,
          maxSampleValues,
          secretKey,
        );
      }
    }
  }
}

/**
 * Extracts candidate identifiers from an endpoint schema aggregate.
 */
export function extractSchemaIdentifiers(
  endpointId: string,
  schemaAggregate: EndpointSchemaAggregate,
  options?: DiscoveryEngineOptions,
): IdentifierCandidate[] {
  const candidates: IdentifierCandidate[] = [];
  const maxDepth = options?.maxSchemaDepth ?? 5;
  const maxSamples = options?.maxSampleValues ?? 50;
  const secretKey = options?.fingerprintSecret?.trim();

  // Inspect request schema
  if (schemaAggregate.request?.schema) {
    traverseSchemaForIdentifiers(
      schemaAggregate.request.schema,
      'body',
      'request_body',
      endpointId,
      candidates,
      1,
      maxDepth,
      maxSamples,
      secretKey,
    );
  }

  // Inspect 2xx responses (prioritizing 200 and 201)
  const statusCodes = schemaAggregate.responses
    ? Object.keys(schemaAggregate.responses)
        .map(Number)
        .filter((code) => code >= 200 && code < 300)
        .sort((a, b) => a - b)
    : [];

  for (const status of statusCodes) {
    const mediaMap = schemaAggregate.responses[status];
    if (!mediaMap) continue;

    for (const resDef of Object.values(mediaMap)) {
      if (resDef.schema) {
        traverseSchemaForIdentifiers(
          resDef.schema,
          'body',
          'response_body',
          endpointId,
          candidates,
          1,
          maxDepth,
          maxSamples,
          secretKey,
        );
      }
    }
  }

  return candidates;
}
