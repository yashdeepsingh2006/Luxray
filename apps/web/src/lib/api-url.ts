/**
 * Base URL of the API this dashboard talks to.
 *
 * Lives in its own module so non-React callers (services, hooks) can read it
 * without importing the client session provider.
 */
export const DASHBOARD_API_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";
