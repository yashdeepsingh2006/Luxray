"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type {
  AuthMeResponse,
  AuthUser,
  AuthWorkspaceSummary,
  LoginResponse,
} from "@luxray/shared";

/**
 * Dashboard session state for Milestone 1.
 *
 * The access token is obtained from `POST /v1/auth/login` (or `/register`) and
 * kept in `sessionStorage`, so it dies with the tab and is not shared across
 * tabs.
 *
 * KNOWN LIMITATION: any token readable by JavaScript is exposed to XSS. The
 * production shape (see the Next.js authentication guide) is a server-set,
 * HttpOnly, `SameSite=Lax` cookie managed by a route handler that proxies to
 * the API. That is the next step for the dashboard and is deliberately not
 * mixed into this change; what matters here is that the browser no longer
 * asserts identity through forgeable headers.
 */

const STORAGE_KEY = "luxray.dashboard.session";
const SESSION_EVENT = "luxray:session-changed";

/**
 * Base URL of the API this dashboard talks to. Exported so the sign-in screen
 * can display it: a wrong value is otherwise only visible as a generic
 * "sign-in failed" message.
 */
import { DASHBOARD_API_URL } from "./api-url";

export { DASHBOARD_API_URL };

const API_URL = DASHBOARD_API_URL;

export interface DashboardSession {
  readonly accessToken: string;
  readonly expiresAt: number;
  readonly user: AuthUser;
  readonly workspaces: readonly AuthWorkspaceSummary[];
}

/* -------------------------------------------------------------------------- */
/* External store                                                             */
/* -------------------------------------------------------------------------- */

/**
 * `sessionStorage` is the source of truth, and the hook renders from it through
 * `useSyncExternalStore` instead of copying it into component state. Sign-in,
 * sign-out, the `/v1/auth/me` refresh, and other tabs all write to the same
 * place and announce it with an event, so every mounted hook sees one value.
 */
let cachedRaw: string | null = null;
let cachedSession: DashboardSession | null = null;

/**
 * Access token whose `isAdmin` flag came from the API (or from a fresh login).
 * A session is "verified" once this matches it. Kept in module scope so client
 * navigation does not re-check the same token on every page.
 */
let verifiedToken: string | null = null;

function readStoredRaw(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function parseStoredSession(raw: string | null): DashboardSession | null {
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as DashboardSession;
    if (
      typeof parsed?.accessToken !== "string" ||
      parsed.accessToken.length === 0 ||
      typeof parsed.expiresAt !== "number" ||
      !Array.isArray(parsed.workspaces) ||
      typeof parsed.user?.id !== "string" ||
      typeof parsed.user?.email !== "string"
    ) {
      return null;
    }

    if (parsed.expiresAt <= Date.now()) return null;

    // Sessions written before platform administration existed have no
    // `isAdmin` field. They hydrate as ordinary accounts and are corrected by
    // the `/v1/auth/me` refresh.
    return { ...parsed, user: { ...parsed.user, isAdmin: parsed.user.isAdmin === true } };
  } catch {
    return null;
  }
}

function getSessionSnapshot(): DashboardSession | null {
  const raw = readStoredRaw();
  if (raw === cachedRaw) return cachedSession;
  cachedRaw = raw;
  cachedSession = parseStoredSession(raw);
  return cachedSession;
}

function getSessionServerSnapshot(): DashboardSession | null {
  return null;
}

function getHydratedSnapshot(): boolean {
  return true;
}

function getHydratedServerSnapshot(): boolean {
  return false;
}

function subscribeToSession(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};

  window.addEventListener("storage", onChange);
  window.addEventListener(SESSION_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(SESSION_EVENT, onChange);
  };
}

function writeSession(next: DashboardSession): void {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  window.dispatchEvent(new Event(SESSION_EVENT));
}

function settleIdentity(token: string | null): void {
  verifiedToken = token;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SESSION_EVENT));
}

/* -------------------------------------------------------------------------- */
/* Identity refresh                                                           */
/* -------------------------------------------------------------------------- */

/**
 * In-flight `GET /v1/auth/me` calls, keyed by access token.
 *
 * More than one component on a page uses the session hook (nav, hero banner,
 * agent panel, admin console). They must not each spend a request on the same
 * identity check, and a second mount must not race the first one's write.
 */
const pendingIdentityChecks = new Map<string, Promise<void>>();

/**
 * Replaces the stored identity with the API's current answer.
 *
 * The API is the only authority on the administrator flag: `ADMIN_EMAILS` can
 * change while a tab holds a token. A rejected token clears the session; a
 * transport failure keeps it, because an unreachable API is not evidence that a
 * session is invalid and the data reads surface the outage on their own.
 */
function checkIdentity(token: string): Promise<void> {
  const existing = pendingIdentityChecks.get(token);
  if (existing) return existing;

  const check = (async (): Promise<void> => {
    let response: Response;
    try {
      response = await fetch(`${API_URL}/v1/auth/me`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        cache: "no-store",
      });
    } catch {
      settleIdentity(token);
      return;
    }

    if (response.status === 401 || response.status === 403) {
      // Only clear the session this check was started for. Signing out and
      // signing back in while a request is in flight must not erase the new
      // session.
      if (getSessionSnapshot()?.accessToken === token && typeof window !== "undefined") {
        window.sessionStorage.removeItem(STORAGE_KEY);
        window.dispatchEvent(new Event(SESSION_EVENT));
      }
      return;
    }

    if (!response.ok) {
      settleIdentity(token);
      return;
    }

    let data: AuthMeResponse;
    try {
      data = (await response.json()) as AuthMeResponse;
    } catch {
      settleIdentity(token);
      return;
    }

    if (typeof data?.user?.id !== "string" || typeof data?.user?.email !== "string") {
      settleIdentity(token);
      return;
    }

    const current = getSessionSnapshot();
    if (current?.accessToken !== token) {
      // The tab signed out (or swapped sessions) while this check was running.
      return;
    }

    verifiedToken = token;
    writeSession({
      ...current,
      user: { ...data.user, isAdmin: data.user.isAdmin === true },
    });
  })().finally(() => {
    pendingIdentityChecks.delete(token);
  });

  pendingIdentityChecks.set(token, check);
  return check;
}

/* -------------------------------------------------------------------------- */
/* Hook                                                                       */
/* -------------------------------------------------------------------------- */

/** Pulls the API's own message out of a failed response, if it sent one. */
async function readApiMessage(response: Response): Promise<string | null> {
  try {
    const data = (await response.json()) as { message?: unknown };
    if (typeof data?.message === "string") return data.message;
    if (Array.isArray(data?.message) && typeof data.message[0] === "string") {
      return data.message[0];
    }
    return null;
  } catch {
    return null;
  }
}

export function useDashboardSession(): {
  session: DashboardSession | null;
  isHydrated: boolean;
  /**
   * True once the stored session either has no token or has been checked
   * against `GET /v1/auth/me`. Views that hide themselves for non-admins wait
   * for this so an administrator never sees the not-found page flash first.
   */
  isSessionVerified: boolean;
  isSigningIn: boolean;
  error: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string, workspaceName?: string) => Promise<void>;
  signOut: () => void;
  clearError: () => void;
} {
  const session = useSyncExternalStore(
    subscribeToSession,
    getSessionSnapshot,
    getSessionServerSnapshot,
  );
  const isHydrated = useSyncExternalStore(
    subscribeToSession,
    getHydratedSnapshot,
    getHydratedServerSnapshot,
  );
  const isSessionVerified = useSyncExternalStore(
    subscribeToSession,
    () => {
      const current = getSessionSnapshot();
      return current === null || verifiedToken === current.accessToken;
    },
    () => false,
  );

  const [isSigningIn, setIsSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const accessToken = session?.accessToken ?? null;

  // Re-check the stored token once per page load, and again after a different
  // token is stored. The check writes to `sessionStorage`, so it needs no local
  // state of its own.
  useEffect(() => {
    if (!accessToken || verifiedToken === accessToken) return;
    void checkIdentity(accessToken);
  }, [accessToken]);

  const persist = useCallback((data: LoginResponse) => {
    // Login already carries the authoritative flag; no follow-up request.
    verifiedToken = data.accessToken;
    writeSession({
      accessToken: data.accessToken,
      expiresAt: data.expiresAt,
      user: { ...data.user, isAdmin: data.user.isAdmin === true },
      workspaces: data.workspaces,
    });
  }, []);

  const signIn = useCallback(
    async (email: string, password: string) => {
      setIsSigningIn(true);
      setError(null);

      try {
        const res = await fetch(`${API_URL}/v1/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });

        if (!res.ok) {
          const message =
            res.status === 401
              ? "Invalid email or password."
              : (await readApiMessage(res)) ?? `Sign-in failed (${res.status}).`;
          setError(message);
          throw new Error(message);
        }

        persist((await res.json()) as LoginResponse);
      } catch (err) {
        if (err instanceof TypeError) {
          setError(`Could not reach the Luxray API at ${API_URL}.`);
        }
        throw err;
      } finally {
        setIsSigningIn(false);
      }
    },
    [persist],
  );

  const signUp = useCallback(
    async (email: string, password: string, workspaceName?: string) => {
      setIsSigningIn(true);
      setError(null);

      try {
        const res = await fetch(`${API_URL}/v1/auth/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password, workspaceName }),
        });

        if (!res.ok) {
          const message =
            res.status === 409
              ? "An account with this email already exists."
              : res.status === 403
                ? ((await readApiMessage(res)) ??
                  "Account registration is disabled on this deployment.")
                : res.status === 429
                  ? "Too many accounts created from this address. Try again later."
                  : ((await readApiMessage(res)) ?? `Sign-up failed (${res.status}).`);
          setError(message);
          throw new Error(message);
        }

        persist((await res.json()) as LoginResponse);
      } catch (err) {
        if (err instanceof TypeError) {
          setError(`Could not reach the Luxray API at ${API_URL}.`);
        }
        throw err;
      } finally {
        setIsSigningIn(false);
      }
    },
    [persist],
  );

  const signOut = useCallback(() => {
    verifiedToken = null;
    if (typeof window !== "undefined") {
      window.sessionStorage.removeItem(STORAGE_KEY);
      window.dispatchEvent(new Event(SESSION_EVENT));
    }
    setError(null);
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return {
    session,
    isHydrated,
    isSessionVerified,
    isSigningIn,
    error,
    signIn,
    signUp,
    signOut,
    clearError,
  };
}
