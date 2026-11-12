import { VERSION_REGEX } from './patterns.js';

/**
 * Common REST actions, architectural words, and static keywords that should
 * NEVER be considered dynamic parameters even if they resemble slugs or identifiers.
 */
export const RESERVED_STATIC_WORDS = new Set<string>([
  // Infrastructure & routing
  'api',
  'rest',
  'graphql',
  'rpc',
  'grpc',
  'ws',
  'wss',
  'internal',
  'admin',
  'public',
  'private',
  'dev',
  'staging',
  'prod',
  'v1',
  'v2',
  'v3',

  // Authentication & Session
  'auth',
  'oauth',
  'oauth2',
  'login',
  'logout',
  'signin',
  'signup',
  'signout',
  'register',
  'token',
  'session',
  'sessions',
  'refresh',
  'verify',
  'verification',
  'reset-password',
  'forgot-password',
  'change-password',
  'mfa',
  '2fa',
  'sso',

  // Actions & Operations
  'new',
  'create',
  'edit',
  'update',
  'delete',
  'destroy',
  'remove',
  'cancel',
  'confirm',
  'approve',
  'reject',
  'archive',
  'archived',
  'restore',
  'submit',
  'execute',
  'run',
  'start',
  'stop',
  'pause',
  'resume',
  'publish',
  'unpublish',
  'activate',
  'deactivate',
  'enable',
  'disable',

  // Query & Data Manipulation
  'search',
  'query',
  'filter',
  'find',
  'export',
  'import',
  'upload',
  'download',
  'sync',
  'batch',
  'bulk',
  'aggregate',
  'stats',
  'analytics',
  'summary',
  'count',

  // Self & Metadata
  'me',
  'self',
  'my',
  'current',
  'active',
  'all',
  'recent',
  'popular',
  'featured',
  'trending',
  'status',
  'health',
  'healthz',
  'live',
  'ready',
  'ping',
  'metrics',
  'info',
  'version',
  'config',
  'configuration',
  'settings',
  'profile',
  'schema',
  'openapi',
  'swagger',
  'docs',
  'spec',

  // Notifications & Webhooks
  'callback',
  'callbacks',
  'webhook',
  'webhooks',
  'notifications',
  'alerts',
  'events',
  'logs',
  'audit',
]);

/**
 * Checks whether a given path segment is a reserved static keyword or API version.
 */
export function isReservedStaticSegment(segment: string): boolean {
  const lower = segment.toLowerCase();
  if (RESERVED_STATIC_WORDS.has(lower)) {
    return true;
  }
  // Check version pattern: v1, v2, v2024-01-01, v1beta1, etc.
  if (VERSION_REGEX.test(segment)) {
    return true;
  }
  // Check file extensions: e.g. "favicon.ico", "robots.txt", "data.json"
  if (/\.[a-zA-Z0-9]{1,5}$/.test(segment)) {
    return true;
  }
  return false;
}

