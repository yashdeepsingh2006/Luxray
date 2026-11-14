import { singularize } from '@luxray/normalization';
import { extractPathHierarchy } from '@luxray/relationship-discovery';

/**
 * Converts Express-style colon parameters (/users/:userId) to OpenAPI braces (/users/{userId}).
 */
export function toOpenApiPath(pathTemplate: string): string {
  return pathTemplate.replace(/:([a-zA-Z0-9_]+)/g, '{$1}');
}

/**
 * Extracts parameter names from an Express-style or OpenAPI path template.
 */
export function extractPathParameterNames(pathTemplate: string): string[] {
  const params: string[] = [];
  // Match :param
  const colonMatches = pathTemplate.matchAll(/:([a-zA-Z0-9_]+)/g);
  for (const match of colonMatches) {
    if (match[1]) params.push(match[1]);
  }
  // Match {param}
  const braceMatches = pathTemplate.matchAll(/\{([a-zA-Z0-9_]+)\}/g);
  for (const match of braceMatches) {
    if (match[1] && !params.includes(match[1])) params.push(match[1]);
  }
  return params;
}

/**
 * Capitalizes the first letter of a string.
 */
function capitalize(str: string): string {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/**
 * Converts camelCase, snake_case, kebab-case to PascalCase words.
 */
function toPascalCase(str: string): string {
  return str
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((word) => capitalize(word.toLowerCase()))
    .join('');
}

/**
 * Generates a clean, deterministic operationId from method, path template, and resource semantics.
 */
export function generateOperationId(
  method: string,
  pathTemplate: string,
  resourceName?: string,
): string {
  const upperMethod = method.toUpperCase();
  const hierarchy = extractPathHierarchy(pathTemplate);
  const primary = resourceName ?? hierarchy.primaryResource?.name ?? 'Resource';
  const nested = hierarchy.nestedResource?.name;
  const action = hierarchy.action;
  const isTerminalParam =
    pathTemplate.endsWith('}') || /:[a-zA-Z0-9_]+$/.test(pathTemplate);

  // If terminal action verb (e.g. POST /users/:id/activate)
  if (action) {
    const actionPart = toPascalCase(action);
    const primaryPart = toPascalCase(singularize(primary));
    return `${action.toLowerCase()}${primaryPart}`;
  }

  // Nested resource (e.g. /users/:id/orders)
  if (nested) {
    const primarySingular = toPascalCase(singularize(primary));
    const nestedPlural = toPascalCase(hierarchy.nestedResource?.rawSegment ?? nested);
    const nestedSingular = toPascalCase(singularize(nested));

    if (upperMethod === 'GET') {
      return isTerminalParam
        ? `get${primarySingular}${nestedSingular}ById`
        : `list${primarySingular}${nestedPlural}`;
    }
    if (upperMethod === 'POST') {
      return `create${primarySingular}${nestedSingular}`;
    }
    if (upperMethod === 'PUT' || upperMethod === 'PATCH') {
      return `update${primarySingular}${nestedSingular}ById`;
    }
    if (upperMethod === 'DELETE') {
      return `delete${primarySingular}${nestedSingular}ById`;
    }
  }

  // Flat resource (e.g. /users or /users/:id)
  const primaryPlural = toPascalCase(hierarchy.primaryResource?.rawSegment ?? primary);
  const primarySingular = toPascalCase(singularize(primary));

  switch (upperMethod) {
    case 'GET':
      return isTerminalParam ? `get${primarySingular}ById` : `list${primaryPlural}`;
    case 'POST':
      return `create${primarySingular}`;
    case 'PUT':
      return `update${primarySingular}ById`;
    case 'PATCH':
      return `patch${primarySingular}ById`;
    case 'DELETE':
      return `delete${primarySingular}ById`;
    case 'HEAD':
      return `head${primaryPlural}`;
    case 'OPTIONS':
      return `options${primaryPlural}`;
    default:
      return `${method.toLowerCase()}${primarySingular}`;
  }
}

/**
 * Derives the OpenAPI tag for an endpoint based on its primary resource.
 */
export function deriveEndpointTag(pathTemplate: string): string {
  const hierarchy = extractPathHierarchy(pathTemplate);
  const raw = hierarchy.primaryResource?.rawSegment ?? hierarchy.primaryResource?.name;
  if (!raw) return 'Default';
  return toPascalCase(raw);
}

/**
 * Generates an informative summary for an operation.
 */
export function generateOperationSummary(
  method: string,
  pathTemplate: string,
  resourceName?: string,
): string {
  const hierarchy = extractPathHierarchy(pathTemplate);
  const primary = resourceName ?? hierarchy.primaryResource?.name ?? 'item';
  const nested = hierarchy.nestedResource?.name;
  const action = hierarchy.action;
  const upperMethod = method.toUpperCase();
  const isTerminalParam =
    pathTemplate.endsWith('}') || /:[a-zA-Z0-9_]+$/.test(pathTemplate);

  if (action) {
    return `${capitalize(action)} ${singularize(primary)}`;
  }

  if (nested) {
    const parentSing = singularize(primary);
    const childSing = singularize(nested);
    const childPlural =
      hierarchy.nestedResource?.pluralName ??
      (nested.endsWith('s') ? nested : `${nested}s`);

    if (upperMethod === 'GET') {
      return isTerminalParam
        ? `Retrieve a specific ${childSing} for a ${parentSing}`
        : `List ${childPlural} for a ${parentSing}`;
    }
    if (upperMethod === 'POST') return `Create a new ${childSing} for a ${parentSing}`;
    if (upperMethod === 'PUT' || upperMethod === 'PATCH') return `Update ${childSing} for a ${parentSing}`;
    if (upperMethod === 'DELETE') return `Delete ${childSing} for a ${parentSing}`;
  }

  const sing = singularize(primary);
  const plural =
    hierarchy.primaryResource?.pluralName ??
    (primary.endsWith('s') ? primary : `${primary}s`);

  switch (upperMethod) {
    case 'GET':
      return isTerminalParam ? `Retrieve a ${sing} by ID` : `List all ${plural}`;
    case 'POST':
      return `Create a new ${sing}`;
    case 'PUT':
    case 'PATCH':
      return `Update an existing ${sing}`;
    case 'DELETE':
      return `Delete a ${sing}`;
    default:
      return `${upperMethod} on ${primary}`;
  }
}

export const deriveResourceTag = deriveEndpointTag;
export const deriveOperationSummary = generateOperationSummary;
