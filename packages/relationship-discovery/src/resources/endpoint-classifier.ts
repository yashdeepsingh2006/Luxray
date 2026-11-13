import type {
  EndpointClassification,
  EndpointClassificationType,
  HttpMethod,
} from '../domain/types.js';
import {
  extractPathHierarchy,
  isParameterSegment,
  IDENTITY_ALIAS_SEGMENTS,
  type PathResourceHierarchy,
} from './resource-identifier.js';

export interface EndpointClassificationInput {
  readonly id: string;
  readonly method: HttpMethod | string;
  readonly pathTemplate: string;
}

export const SYSTEM_UTILITY_SEGMENTS: ReadonlySet<string> = new Set([
  'health',
  'healthz',
  'ping',
  'live',
  'livez',
  'ready',
  'readyz',
  'metrics',
  'version',
  'info',
  'docs',
  'openapi',
  'swagger',
]);

/**
 * Classifies an endpoint based on its HTTP method and path hierarchy.
 */
export function classifyEndpoint(
  endpoint: EndpointClassificationInput,
  options?: {
    stripPrefixes?: readonly string[];
    actionVerbs?: ReadonlySet<string>;
  },
): EndpointClassification {
  const method = (endpoint.method?.toUpperCase() ?? 'GET') as HttpMethod;

  const hierarchy: PathResourceHierarchy = extractPathHierarchy(
    endpoint.pathTemplate,
    options,
  );

  const rawSegments = hierarchy.normalizedPath
    .split('/')
    .filter((s) => s.length > 0);

  // If path is a recognized non-resource system check (e.g. /health, /ping)
  if (
    rawSegments.length === 1 &&
    SYSTEM_UTILITY_SEGMENTS.has(rawSegments[0]!.toLowerCase())
  ) {
    return {
      endpointId: endpoint.id,
      method,
      pathTemplate: endpoint.pathTemplate,
      type: 'UNKNOWN',
      confidence: 0.9,
    };
  }

  const lastSegment = rawSegments.length > 0 ? rawSegments[rawSegments.length - 1]! : '';
  const isTerminalParam =
    isParameterSegment(lastSegment) ||
    IDENTITY_ALIAS_SEGMENTS.has(lastSegment.toLowerCase());

  // If hierarchy identified an explicit action
  if (hierarchy.action) {
    return {
      endpointId: endpoint.id,
      method,
      pathTemplate: endpoint.pathTemplate,
      type: 'ACTION',
      primaryResource: hierarchy.primaryResource,
      nestedResource: hierarchy.nestedResource,
      actionName: hierarchy.action,
      confidence: 0.95,
    };
  }

  // Nested resource patterns (hierarchy has >= 2 resources)
  if (hierarchy.resources.length >= 2) {
    if (isTerminalParam) {
      if (method === 'GET') {
        return {
          endpointId: endpoint.id,
          method,
          pathTemplate: endpoint.pathTemplate,
          type: 'NESTED_RESOURCE_READ',
          primaryResource: hierarchy.primaryResource,
          nestedResource: hierarchy.nestedResource,
          confidence: 0.9,
        };
      }
      if (method === 'PUT' || method === 'PATCH') {
        return {
          endpointId: endpoint.id,
          method,
          pathTemplate: endpoint.pathTemplate,
          type: 'RESOURCE_UPDATE',
          primaryResource: hierarchy.primaryResource,
          nestedResource: hierarchy.nestedResource,
          confidence: 0.85,
        };
      }
      if (method === 'DELETE') {
        return {
          endpointId: endpoint.id,
          method,
          pathTemplate: endpoint.pathTemplate,
          type: 'RESOURCE_DELETE',
          primaryResource: hierarchy.primaryResource,
          nestedResource: hierarchy.nestedResource,
          confidence: 0.85,
        };
      }
    } else {
      if (method === 'GET') {
        return {
          endpointId: endpoint.id,
          method,
          pathTemplate: endpoint.pathTemplate,
          type: 'NESTED_COLLECTION_READ',
          primaryResource: hierarchy.primaryResource,
          nestedResource: hierarchy.nestedResource,
          confidence: 0.9,
        };
      }
      if (method === 'POST') {
        return {
          endpointId: endpoint.id,
          method,
          pathTemplate: endpoint.pathTemplate,
          type: 'RESOURCE_CREATE',
          primaryResource: hierarchy.primaryResource,
          nestedResource: hierarchy.nestedResource,
          confidence: 0.85,
        };
      }
    }
  }

  // Single resource patterns
  if (hierarchy.primaryResource) {
    if (isTerminalParam) {
      if (method === 'GET') {
        return {
          endpointId: endpoint.id,
          method,
          pathTemplate: endpoint.pathTemplate,
          type: 'RESOURCE_READ',
          primaryResource: hierarchy.primaryResource,
          confidence: 0.95,
        };
      }
      if (method === 'PUT' || method === 'PATCH') {
        return {
          endpointId: endpoint.id,
          method,
          pathTemplate: endpoint.pathTemplate,
          type: 'RESOURCE_UPDATE',
          primaryResource: hierarchy.primaryResource,
          confidence: 0.95,
        };
      }
      if (method === 'DELETE') {
        return {
          endpointId: endpoint.id,
          method,
          pathTemplate: endpoint.pathTemplate,
          type: 'RESOURCE_DELETE',
          primaryResource: hierarchy.primaryResource,
          confidence: 0.95,
        };
      }
    } else {
      if (method === 'GET') {
        return {
          endpointId: endpoint.id,
          method,
          pathTemplate: endpoint.pathTemplate,
          type: 'COLLECTION_READ',
          primaryResource: hierarchy.primaryResource,
          confidence: 0.95,
        };
      }
      if (method === 'POST') {
        return {
          endpointId: endpoint.id,
          method,
          pathTemplate: endpoint.pathTemplate,
          type: 'RESOURCE_CREATE',
          primaryResource: hierarchy.primaryResource,
          confidence: 0.95,
        };
      }
    }
  }

  // Fallbacks: non-GET terminal or root actions
  if (rawSegments.length > 0 && !isTerminalParam && method === 'POST') {
    return {
      endpointId: endpoint.id,
      method,
      pathTemplate: endpoint.pathTemplate,
      type: 'ACTION',
      actionName: lastSegment,
      confidence: 0.7,
    };
  }

  return {
    endpointId: endpoint.id,
    method,
    pathTemplate: endpoint.pathTemplate,
    type: 'UNKNOWN',
    confidence: 0.5,
  };
}
