"use client";

import { useState, useEffect, useCallback } from "react";
import type { AgentDevice, RegisterAgentResponse } from "@luxray/shared";

interface UseAgentsOptions {
  workspaceId?: string;
  apiUrl?: string;
  pollingIntervalMs?: number;
}

export function useAgents({
  workspaceId = "ws_default",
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

  const fetchAgents = useCallback(async () => {
    try {
      const res = await fetch(`${apiUrl}/v1/workspaces/${workspaceId}/agents`, {
        headers: {
          'x-user-id': 'usr_dashboard',
          'x-user-role': 'admin',
        },
      });
      if (!res.ok) {
        throw new Error(`Failed to fetch agents (${res.status})`);
      }
      const data = await res.json();
      const list: AgentDevice[] = Array.isArray(data) ? data : data.agents || [];
      setAgents(list);
      setError(null);
    } catch (err: any) {
      // In offline/mock mode if api isn't active yet, provide initial seed data
      setError(err.message);
    } finally {
      setIsLoading(false);
    }
  }, [apiUrl, workspaceId]);

  const registerAgent = useCallback(
    async (name: string, platform = "darwin", arch = "arm64") => {
      setIsLoading(true);
      setError(null);
      try {
        const res = await fetch(`${apiUrl}/v1/workspaces/${workspaceId}/agents/register`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-user-id": "usr_dashboard",
            "x-user-role": "admin",
          },
          body: JSON.stringify({
            workspaceId,
            name,
            platform,
            arch,
            version: "0.1.0",
          }),
        });

        if (!res.ok) {
          throw new Error(`Registration failed (${res.status})`);
        }

        const data: RegisterAgentResponse = await res.json();
        setLastRegistered(data);
        await fetchAgents();
        return data;
      } catch (err: any) {
        setError(err.message);
        throw err;
      } finally {
        setIsLoading(false);
      }
    },
    [apiUrl, workspaceId, fetchAgents],
  );

  const revokeAgent = useCallback(
    async (agentId: string) => {
      try {
        const res = await fetch(
          `${apiUrl}/v1/workspaces/${workspaceId}/agents/${agentId}`,
          {
            method: "DELETE",
            headers: {
              "x-user-id": "usr_dashboard",
              "x-user-role": "admin",
            },
          },
        );

        if (!res.ok) {
          throw new Error(`Failed to revoke agent (${res.status})`);
        }

        await fetchAgents();
        return true;
      } catch (err: any) {
        setError(err.message);
        throw err;
      }
    },
    [apiUrl, workspaceId, fetchAgents],
  );

  useEffect(() => {
    fetchAgents();

    if (pollingIntervalMs > 0) {
      const interval = setInterval(fetchAgents, pollingIntervalMs);
      return () => clearInterval(interval);
    }
  }, [fetchAgents, pollingIntervalMs]);

  return {
    agents,
    isLoading,
    error,
    lastRegistered,
    fetchAgents,
    registerAgent,
    revokeAgent,
    clearLastRegistered: () => setLastRegistered(null),
  };
}
