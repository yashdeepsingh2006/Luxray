"use client";

import { useCallback, useEffect, useState } from "react";
import type { AuthUser, AuthWorkspaceSummary, LoginResponse } from "@luxray/shared";

/**
 * Dashboard session state for Milestone 1.
 *
 * The access token is obtained from `POST /v1/auth/login` and kept in
 * `sessionStorage`, so it dies with the tab and is not shared across tabs.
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
const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3000";

export interface DashboardSession {
  readonly accessToken: string;
  readonly expiresAt: number;
  readonly user: AuthUser;
  readonly workspaces: readonly AuthWorkspaceSummary[];
}

function readStoredSession(): DashboardSession | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as DashboardSession;
    if (
      typeof parsed?.accessToken !== "string" ||
      parsed.accessToken.length === 0 ||
      typeof parsed.expiresAt !== "number" ||
      !Array.isArray(parsed.workspaces)
    ) {
      return null;
    }

    if (parsed.expiresAt <= Date.now()) {
      window.sessionStorage.removeItem(STORAGE_KEY);
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

export function useDashboardSession(): {
  session: DashboardSession | null;
  isHydrated: boolean;
  isSigningIn: boolean;
  error: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => void;
} {
  const [session, setSession] = useState<DashboardSession | null>(null);
  const [isHydrated, setIsHydrated] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSession(readStoredSession());
    setIsHydrated(true);

    const sync = () => setSession(readStoredSession());
    window.addEventListener("storage", sync);
    window.addEventListener(SESSION_EVENT, sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener(SESSION_EVENT, sync);
    };
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    setIsSigningIn(true);
    setError(null);

    try {
      const res = await fetch(`${API_URL}/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });

      if (!res.ok) {
        setError(
          res.status === 401
            ? "Invalid email or password."
            : `Sign-in failed (${res.status}).`,
        );
        throw new Error(`Sign-in failed (${res.status}).`);
      }

      const data = (await res.json()) as LoginResponse;
      const next: DashboardSession = {
        accessToken: data.accessToken,
        expiresAt: data.expiresAt,
        user: data.user,
        workspaces: data.workspaces,
      };

      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      window.dispatchEvent(new Event(SESSION_EVENT));
      setSession(next);
    } catch (err) {
      if (!(err instanceof Error && err.message.startsWith("Sign-in failed"))) {
        setError(`Could not reach the Luxray API at ${API_URL}.`);
      }
      throw err;
    } finally {
      setIsSigningIn(false);
    }
  }, []);

  const signOut = useCallback(() => {
    window.sessionStorage.removeItem(STORAGE_KEY);
    window.dispatchEvent(new Event(SESSION_EVENT));
    setSession(null);
    setError(null);
  }, []);

  return { session, isHydrated, isSigningIn, error, signIn, signOut };
}
