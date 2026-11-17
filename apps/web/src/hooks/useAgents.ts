"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  AgentDevice,
  RegisterAgentResponse,
} from "@luxray/shared";

interface UseAgentsOptions {
  /** Workspace selected by the authenticated dashboard session. */
  workspaceId?: string | null;
  /** Access token issued by `POST /v1/auth/login`. */
  accessToken?: string | null;
  apiUrl?: string;
  pollingIntervalMs?: number;
}

/**
 * Error carrying the HTTP status so callers can distinguish "signed out"
 * (401/403) from a transient failure.
 */
export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

async function readErrorDetail(res: Response): Promise<string> {
  try {
    const body = await res.text();
    return body.trim();
  } catch {
    return "";
  }
}

export function useAgents({
  workspaceId = null,
  accessToken = null,
  apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3000",
  pollingIntervalMs = 5000,
}: UseAgentsOptions = {}) {
  const [agents, setAgents] = useState<AgentDevice[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [lastRegistered, setLastRegistered] = useState<{
    agent: AgentDevice;
    token: string;
  } | null>(null);

  const isAuthenticated = Boolean(workspaceId && accessToken);

  /**
   * Single choke point for authenticated requests. Every call carries the
   * bearer token; no request ever asserts identity through a header.
   */
  const authorizedFetch = useCallback(
    async (path: string, init: RequestInit = {}): Promise<Response> => {
      if (!accessToken) {
        throw new ApiRequestError(401, "Authentication required.");
      }

      const res = await fetch(`${apiUrl}${path}`, {
        ...init,
        headers: {
          ...(init.headers ?? {}),
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!res.ok) {
        const detail = await readErrorDetail(res);
        throw new ApiRequestError(
          res.status,
          `Request failed (${res.status})${detail ? `: ${detail}` : ""}`,
        );
      }

      return res;
    },
    [accessToken, apiUrl],
  );

  const fetchAgents = useCallback(async () => {
    if (!workspaceId || !accessToken) {
      setAgents([]);
      setIsLoading(false);
      return;
    }

    try {
      const res = await authorizedFetch(
        `/v1/workspaces/${encodeURIComponent(workspaceId)}/agents`,
      );
      const data = await res.json();
      const list: AgentDevice[] = Array.isArray(data) ? data : data.agents || [];
      setAgents(list);
      setError(null);
    } catch (err) {
      setAgents([]);
      setError((err as Error).message);
    } finally {
      setIsLoading(false);
    }
  }, [accessToken, authorizedFetch, workspaceId]);

  const registerAgent = useCallback(
    async (name: string, platform = "darwin", arch = "arm64") => {
      if (!workspaceId) {
        throw new ApiRequestError(401, "Select a workspace first.");
      }

      setIsLoading(true);
      setError(null);
      try {
        const res = await authorizedFetch(
          `/v1/workspaces/${encodeURIComponent(workspaceId)}/agents/register`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // workspaceId is part of the authorized URL, never the body.
            body: JSON.stringify({ name, platform, arch, version: "0.1.0" }),
          },
        );

        const data: RegisterAgentResponse = await res.json();
        setLastRegistered(data);
        await fetchAgents();
        return data;
      } catch (err) {
        setError((err as Error).message);
        throw err;
      } finally {
        setIsLoading(false);
      }
    },
    [authorizedFetch, fetchAgents, workspaceId],
  );

  const revokeAgent = useCallback(
    async (agentId: string) => {
      if (!workspaceId) {
        throw new ApiRequestError(401, "Select a workspace first.");
      }

      try {
        await authorizedFetch(
          `/v1/workspaces/${encodeURIComponent(workspaceId)}/agents/${encodeURIComponent(agentId)}`,
          { method: "DELETE" },
        );
        await fetchAgents();
        return true;
      } catch (err) {
        setError((err as Error).message);
        throw err;
      }
    },
    [authorizedFetch, fetchAgents, workspaceId],
  );

  useEffect(() => {
    if (!isAuthenticated) {
      setAgents([]);
      setIsLoading(false);
      return;
    }

    void fetchAgents();

    if (pollingIntervalMs > 0) {
      const interval = setInterval(() => {
        void fetchAgents();
      }, pollingIntervalMs);
      return () => clearInterval(interval);
    }
  }, [fetchAgents, isAuthenticated, pollingIntervalMs]);

  return {
    agents,
    isLoading,
    error,
    isAuthenticated,
    lastRegistered,
    fetchAgents,
    registerAgent,
    revokeAgent,
    clearLastRegistered: () => setLastRegistered(null),
  };
}
