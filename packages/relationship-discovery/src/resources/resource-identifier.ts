import { singularize } from '@luxray/normalization';
import type { ResourceCandidate } from '../domain/types.js';

export { singularize };

export const DEFAULT_STRIP_PREFIXES: readonly string[] = [
  '/api',
  '/v1',
  '/v2',
  '/v3',
  '/v4',
  '/v5',
  '/rest',
  '/public',
  '/internal',
];

export const DEFAULT_ACTION_VERBS: ReadonlySet<string> = new Set([
  'activate',
  'deactivate',
  'enable',
  'disable',
  'verify',
  'checkout',
  'search',
  'export',
  'import',
  'login',
  'logout',
  'sync',
  'reset',
  'cancel',
  'archive',
  'unarchive',
  'publish',
  'unpublish',
  'clone',
  'fork',
  'submit',
  'validate',
  'confirm',
  'reorder',
  'download',
  'upload',
  'lock',
  'unlock',
  'process',
  'approve',
  'reject',
  'history',
  'stats',
  'summary',
  'overview',
  'preview',
  'details',
  'feed',
  'recent',
]);

/**
 * Common REST pseudo-parameters representing the caller's identity (e.g. /users/me).
 */
export const IDENTITY_ALIAS_SEGMENTS: ReadonlySet<string> = new Set([
  'me',
  'self',
  'current',
  'mine',
]);

/**
 * Result of decomposing a path into its resource hierarchy and optional terminal action.
 */
export interface PathResourceHierarchy {
  /** The clean path with prefixes stripped */
  readonly normalizedPath: string;
  /** Primary resource candidate (e.g. 'user' for /users/:userId) */
  readonly primaryResource?: ResourceCandidate;
  /** Secondary/nested resource candidate (e.g. 'order' for /users/:userId/orders) */
  readonly nestedResource?: ResourceCandidate;
  /** All resource candidates found along the path in hierarchical order */
  readonly resources: readonly ResourceCandidate[];
  /** Action verb if terminal segment is an operational action rather than a resource */
  readonly action?: string;
  /** Parameter segments mapped to their preceding resource, e.g. { user: 'userId', order: 'orderId' } */
  readonly resourceParams: ReadonlyMap<string, string>;
}

/**
 * Strips configured API prefixes from the beginning of a URL path.
 */
export function stripApiPrefixes(
  pathname: string,
  prefixes: readonly string[] = DEFAULT_STRIP_PREFIXES,
): string {
  let cleaned = pathname.trim();
  if (!cleaned.startsWith('/')) {
    cleaned = `/${cleaned}`;
  }

  let matched = true;
  while (matched) {
    matched = false;
    for (const prefix of prefixes) {
      const normalizedPrefix = prefix.startsWith('/') ? prefix : `/${prefix}`;
      if (cleaned.toLowerCase().startsWith(normalizedPrefix.toLowerCase())) {
        const nextChar = cleaned[normalizedPrefix.length];
        if (nextChar === '/' || nextChar === undefined) {
          cleaned = cleaned.slice(normalizedPrefix.length);
          if (!cleaned.startsWith('/')) {
            cleaned = `/${cleaned}`;
          }
          matched = true;
          break;
        }
      }
    }
  }

  return cleaned === '' ? '/' : cleaned;
}

/**
 * Checks whether a path segment represents a parameter (e.g. `:userId`, `{id}`).
 */
export function isParameterSegment(segment: string): boolean {
  if (!segment) return false;
  return (
    segment.startsWith(':') ||
    (segment.startsWith('{') && segment.endsWith('}')) ||
    (segment.startsWith('[') && segment.endsWith(']'))
  );
}

/**
 * Extracts the clean parameter name without parameter syntax delimiters.
 */
export function extractParamName(segment: string): string {
  if (segment.startsWith(':')) {
    return segment.slice(1);
  }
  if (
    (segment.startsWith('{') && segment.endsWith('}')) ||
    (segment.startsWith('[') && segment.endsWith(']'))
  ) {
    return segment.slice(1, -1);
  }
  return segment;
}

/**
 * Checks whether a segment represents an action verb.
 */
export function isActionVerb(
  segment: string,
  customVerbs?: ReadonlySet<string>,
): boolean {
  const lower = segment.toLowerCase().trim();
  const verbs = customVerbs ?? DEFAULT_ACTION_VERBS;
  return verbs.has(lower);
}

/**
 * Decomposes an endpoint path template into resource candidates, nesting hierarchy, and actions.
 */
export function extractPathHierarchy(
  pathTemplate: string,
  options?: {
    stripPrefixes?: readonly string[];
    actionVerbs?: ReadonlySet<string>;
  },
): PathResourceHierarchy {
  const strippedPath = stripApiPrefixes(pathTemplate, options?.stripPrefixes);
  const segments = strippedPath
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const resources: ResourceCandidate[] = [];
  const resourceParams = new Map<string, string>();
  let action: string | undefined;

  let currentSubpath = '';
  let parentResourceName: string | undefined;

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    currentSubpath += `/${segment}`;

    if (isParameterSegment(segment)) {
      const paramName = extractParamName(segment);
      if (resources.length > 0) {
        const lastResource = resources[resources.length - 1]!;
        resourceParams.set(lastResource.name, paramName);
      }
      continue;
    }

    // Check if segment is an identity alias following a resource (e.g. /users/me, /accounts/current)
    if (resources.length > 0 && IDENTITY_ALIAS_SEGMENTS.has(segment.toLowerCase())) {
      const lastResource = resources[resources.length - 1]!;
      resourceParams.set(lastResource.name, segment.toLowerCase());
      continue;
    }

    const isTerminal = i === segments.length - 1;
    // Check if terminal segment is an action verb or preceded by a param and not plural
    if (isTerminal && isActionVerb(segment, options?.actionVerbs)) {
      action = segment;
      break;
    }

    // Singularize segment to derive canonical resource name
    const singular = singularize(segment).toLowerCase();
    const isPlural = singular !== segment.toLowerCase();
    const isNested = resources.length > 0;

    // If terminal segment is not plural, but follows a parameter, check if it's an action
    if (isTerminal && !isPlural && i > 0 && isParameterSegment(segments[i - 1]!)) {
      // If it looks like a verb or known action
      if (isActionVerb(segment, options?.actionVerbs) || segment.endsWith('e') || segment.endsWith('ing')) {
        action = segment;
        break;
      }
    }

    const candidate: ResourceCandidate = {
      name: singular,
      pluralName: isPlural ? segment.toLowerCase() : `${singular}s`,
      rawSegment: segment,
      path: currentSubpath,
      isNested,
      parentResource: parentResourceName,
    };

    resources.push(candidate);
    parentResourceName = singular;
  }

  const primaryResource = resources[0];
  const nestedResource = resources.length > 1 ? resources[1] : undefined;

  return {
    normalizedPath: strippedPath,
    primaryResource,
    nestedResource,
    resources,
    action,
    resourceParams,
  };
}
