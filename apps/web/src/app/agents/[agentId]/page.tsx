"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import type {
  AgentDevice,
  AgentStatus,
  ExplorationTask,
  RegisterAgentResponse,
} from "@luxray/shared";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import { useDashboardSession, DASHBOARD_API_URL } from "@/lib/dashboard-session";
import { AgentSignInCard } from "@/components/luxray/AgentSignInCard";

export default function AgentDetailPage() {
  const params = useParams<{ agentId: string }>();
  const searchParams = useSearchParams();
  const agentId = params?.agentId;
  const workspaceQueryParam = searchParams.get("workspace");

  const {
    session,
    isHydrated,
    isSigningIn,
    error: sessionError,
    signIn,
    signUp,
    clearError,
  } = useDashboardSession();

  const [agent, setAgent] = useState<AgentDevice | null>(null);
  const [tasks, setTasks] = useState<ExplorationTask[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isRevoking, setIsRevoking] = useState(false);
  const [isRotating, setIsRotating] = useState(false);
  const [showRevokeModal, setShowRevokeModal] = useState(false);
  const [showRotateModal, setShowRotateModal] = useState(false);
  const [rotatedCredential, setRotatedCredential] = useState<RegisterAgentResponse | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedCommand, setCopiedCommand] = useState(false);
  const [copiedUserId, setCopiedUserId] = useState(false);

  const activeWorkspaceId =
    workspaceQueryParam || session?.workspaces[0]?.id || null;

  const fetchAgentData = useCallback(async () => {
    if (!session || !activeWorkspaceId || !agentId) {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setErrorMessage(null);

    try {
      // 1. Fetch Agent Device Details
      const agentRes = await fetch(
        `${DASHBOARD_API_URL}/v1/workspaces/${encodeURIComponent(activeWorkspaceId)}/agents/${encodeURIComponent(agentId)}`,
        {
          headers: {
            Authorization: `Bearer ${session.accessToken}`,
          },
        },
      );

      if (!agentRes.ok) {
        if (agentRes.status === 404) {
          throw new Error(`Agent "${agentId}" was not found in this workspace.`);
        }
        if (agentRes.status === 401 || agentRes.status === 403) {
          throw new Error("You do not have permission to view this agent.");
        }
        throw new Error(`Failed to load agent details (HTTP ${agentRes.status})`);
      }

      const agentData = (await agentRes.json()) as { agent: AgentDevice };
      setAgent(agentData.agent);

      // 2. Fetch Tasks assigned to this agent
      try {
        const tasksRes = await fetch(
          `${DASHBOARD_API_URL}/v1/workspaces/${encodeURIComponent(activeWorkspaceId)}/tasks?agentId=${encodeURIComponent(agentId)}`,
          {
            headers: {
              Authorization: `Bearer ${session.accessToken}`,
            },
          },
        );

        if (tasksRes.ok) {
          const tasksData = (await tasksRes.json()) as { tasks?: ExplorationTask[] };
          setTasks(Array.isArray(tasksData.tasks) ? tasksData.tasks : []);
        }
      } catch {
        // Task list failure is non-fatal to agent view
      }
    } catch (err) {
      setErrorMessage((err as Error).message || "An unexpected error occurred.");
    } finally {
      setIsLoading(false);
    }
  }, [activeWorkspaceId, agentId, session]);

  useEffect(() => {
    if (isHydrated && session) {
      void fetchAgentData();
    }
  }, [fetchAgentData, isHydrated, session]);

  const handleRevokeAgent = async () => {
    if (!session || !activeWorkspaceId || !agentId) return;
    setIsRevoking(true);
    try {
      const res = await fetch(
        `${DASHBOARD_API_URL}/v1/workspaces/${encodeURIComponent(activeWorkspaceId)}/agents/${encodeURIComponent(agentId)}`,
        {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${session.accessToken}`,
          },
        },
      );
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.message || `Revoke failed with HTTP ${res.status}`);
      }
      setShowRevokeModal(false);
      await fetchAgentData();
    } catch (err) {
      setErrorMessage((err as Error).message);
    } finally {
      setIsRevoking(false);
    }
  };

  const handleRotateCredentials = async () => {
    if (!session || !activeWorkspaceId || !agentId) return;
    setIsRotating(true);
    try {
      const res = await fetch(
        `${DASHBOARD_API_URL}/v1/workspaces/${encodeURIComponent(activeWorkspaceId)}/agents/${encodeURIComponent(agentId)}/rotate-credentials`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${session.accessToken}`,
          },
        },
      );
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.message || `Credential rotation failed (HTTP ${res.status})`);
      }
      const data = (await res.json()) as RegisterAgentResponse;
      setRotatedCredential(data);
      await fetchAgentData();
    } catch (err) {
      setErrorMessage((err as Error).message);
    } finally {
      setIsRotating(false);
    }
  };

  const handleConfirmRotate = async () => {
    setShowRotateModal(false);
    await handleRotateCredentials();
  };

  const copyToClipboard = (
    text: string,
    type: "id" | "token" | "command" | "userId",
  ) => {
    navigator.clipboard.writeText(text);
    if (type === "id") {
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 2000);
    } else if (type === "token") {
      setCopiedToken(true);
      setTimeout(() => setCopiedToken(false), 2000);
    } else if (type === "userId") {
      setCopiedUserId(true);
      setTimeout(() => setCopiedUserId(false), 2000);
    } else {
      setCopiedCommand(true);
      setTimeout(() => setCopiedCommand(false), 2000);
    }
  };

  const formatTimestamp = (ts?: number) => {
    if (!ts) return "Never";
    const deltaSeconds = Math.round((Date.now() - ts) / 1000);
    if (deltaSeconds < 10) return "Just now";
    if (deltaSeconds < 60) return `${deltaSeconds}s ago`;
    if (deltaSeconds < 3600) return `${Math.floor(deltaSeconds / 60)}m ago`;
    if (deltaSeconds < 86400) return `${Math.floor(deltaSeconds / 3600)}h ago`;
    return new Date(ts).toLocaleString();
  };

  const getStatusBadge = (status?: AgentStatus) => {
    switch (status) {
      case "CONNECTED":
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-mono font-medium bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            Connected
          </span>
        );
      case "DISCONNECTED":
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-mono font-medium bg-zinc-800/60 text-zinc-400 border border-zinc-700/40">
            <span className="w-2 h-2 rounded-full bg-zinc-500" />
            Disconnected
          </span>
        );
      case "REGISTERED":
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-mono font-medium bg-cyan-500/10 text-cyan-400 border border-cyan-500/30">
            <span className="w-2 h-2 rounded-full bg-cyan-400" />
            Registered
          </span>
        );
      case "REVOKED":
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-mono font-medium bg-rose-500/10 text-rose-400 border border-rose-500/30">
            <span className="w-2 h-2 rounded-full bg-rose-400" />
            Revoked
          </span>
        );
      default:
        return null;
    }
  };

  if (!isHydrated) {
    return (
      <div className="min-h-screen bg-[#050907] flex items-center justify-center">
        <BootstrapIcon name="arrow-counterclockwise" size={24} className="animate-spin text-emerald-400" />
      </div>
    );
  }

  if (!session) {
    return (
      <div className="min-h-screen bg-[#050907] py-16 px-4">
        <div className="max-w-md mx-auto">
          <AgentSignInCard
            onSignIn={signIn}
            onSignUp={signUp}
            onClearError={clearError}
            isSigningIn={isSigningIn}
            error={sessionError}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#050907] text-[#f4f4f5] font-sans antialiased py-10 px-4 md:px-8 selection:bg-emerald-500/30 selection:text-white">
      <div className="max-w-6xl mx-auto space-y-8">
        {/* Navigation Breadcrumb */}
        <div className="flex items-center justify-between">
          <Link
            href="/"
            className="inline-flex items-center gap-2 text-xs font-mono text-zinc-400 hover:text-white transition-colors group cursor-pointer"
          >
            <div className="w-7 h-7 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center group-hover:border-zinc-700 transition-colors">
              <BootstrapIcon name="arrow-left" size={13} />
            </div>
            <span>Back to Dashboard</span>
          </Link>

          <button
            type="button"
            onClick={fetchAgentData}
            disabled={isLoading}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-white hover:bg-zinc-900 text-xs font-mono transition-colors cursor-pointer disabled:opacity-50"
          >
            <BootstrapIcon
              name="arrow-counterclockwise"
              size={12}
              className={isLoading ? "animate-spin text-emerald-400" : ""}
            />
            <span>Refresh</span>
          </button>
        </div>

        {/* Global Error Alert */}
        {errorMessage && (
          <div
            role="alert"
            className="p-4 rounded-2xl border border-rose-500/30 bg-rose-500/10 text-rose-300 font-mono text-xs flex items-center justify-between"
          >
            <span>{errorMessage}</span>
            <button
              type="button"
              onClick={() => setErrorMessage(null)}
              className="text-rose-400 hover:text-rose-200 cursor-pointer"
            >
              <BootstrapIcon name="x-lg" size={12} />
            </button>
          </div>
        )}

        {/* Loading State */}
        {isLoading && !agent ? (
          <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/50 p-16 text-center shadow-2xl backdrop-blur-md">
            <BootstrapIcon
              name="arrow-counterclockwise"
              size={24}
              className="animate-spin text-emerald-400 mx-auto mb-4"
            />
            <div className="text-sm font-medium text-zinc-300">Loading Agent Node Details...</div>
            <div className="text-xs font-mono text-zinc-500 mt-1">{agentId}</div>
          </div>
        ) : !agent ? (
          <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/50 p-16 text-center shadow-2xl backdrop-blur-md">
            <div className="w-12 h-12 rounded-2xl bg-zinc-900 border border-zinc-800 text-zinc-500 flex items-center justify-center mx-auto mb-4">
              <BootstrapIcon name="laptop" size={22} />
            </div>
            <h3 className="text-base font-semibold text-white">Agent Not Found</h3>
            <p className="text-xs text-zinc-400 mt-1 max-w-sm mx-auto">
              The agent device with ID <span className="font-mono text-zinc-300">{agentId}</span> does not exist or has been removed.
            </p>
            <Link
              href="/"
              className="mt-6 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs font-medium text-white hover:bg-zinc-800 transition-colors"
            >
              <BootstrapIcon name="arrow-left" size={13} />
              <span>Return to Dashboard</span>
            </Link>
          </div>
        ) : (
          <>
            {/* Header Card */}
            <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/60 p-6 md:p-8 shadow-2xl backdrop-blur-md">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
                <div className="flex items-start gap-4">
                  <div className="w-14 h-14 rounded-2xl bg-zinc-900 border border-zinc-800 text-emerald-400 flex items-center justify-center shrink-0 shadow-lg shadow-emerald-500/5">
                    <BootstrapIcon name="laptop" size={26} />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-3">
                      <h1 className="text-2xl md:text-3xl font-bold text-white tracking-tight">
                        {agent.name}
                      </h1>
                      {getStatusBadge(agent.status)}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 mt-2 text-xs font-mono text-zinc-400">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="text-zinc-500">ID:</span>
                        <span className="text-zinc-300">{agent.id}</span>
                        <button
                          type="button"
                          onClick={() => copyToClipboard(agent.id, "id")}
                          className="hover:text-white transition-colors cursor-pointer"
                          title="Copy ID"
                        >
                          <BootstrapIcon name={copiedId ? "check" : "clipboard"} size={11} />
                        </button>
                      </span>
                      <span className="text-zinc-700">•</span>
                      <span className="inline-flex items-center gap-1">
                        <span className="text-zinc-500">Workspace:</span>
                        <span className="text-zinc-300">{agent.workspaceId}</span>
                      </span>
                    </div>
                  </div>
                </div>

                {/* Header Actions */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setShowRotateModal(true)}
                    disabled={isRotating}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-zinc-800 bg-zinc-900/80 text-zinc-200 hover:text-white hover:bg-zinc-800 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <BootstrapIcon name="shield-check" size={13} className="text-emerald-400" />
                    <span>{isRotating ? "Rotating..." : "Rotate Credentials"}</span>
                  </button>

                  {agent.status !== "REVOKED" && (
                    <button
                      type="button"
                      onClick={() => setShowRevokeModal(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-rose-500/20 bg-rose-500/10 text-rose-400 hover:bg-rose-500/20 hover:border-rose-500/40 text-xs font-medium transition-colors cursor-pointer"
                    >
                      <BootstrapIcon name="trash" size={13} />
                      <span>Revoke Node</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Rotated Token Banner */}
              {rotatedCredential && (
                <div className="mt-6 p-4 rounded-xl bg-emerald-950/40 border border-emerald-500/40 backdrop-blur-md animate-in fade-in duration-200">
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                      <BootstrapIcon name="shield-check" size={14} className="text-emerald-400" />
                      <span>New Authentication Token Generated</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setRotatedCredential(null)}
                      className="text-zinc-400 hover:text-white text-xs"
                    >
                      <BootstrapIcon name="x-lg" size={12} />
                    </button>
                  </div>
                  <p className="text-xs text-zinc-400 mb-3">
                    Copy this new token immediately. For zero-trust security, it will not be displayed again.
                  </p>
                  <div className="flex items-center gap-2">
                    <div className="flex-1 font-mono text-xs bg-zinc-950/80 border border-zinc-800 rounded-lg px-3 py-2 text-emerald-400 overflow-x-auto select-all">
                      {rotatedCredential.token}
                    </div>
                    <button
                      type="button"
                      onClick={() => copyToClipboard(rotatedCredential.token, "token")}
                      className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-mono text-zinc-200 flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                    >
                      <BootstrapIcon name={copiedToken ? "check" : "clipboard"} size={12} />
                      <span>{copiedToken ? "Copied" : "Copy Token"}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Metrics & Details Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              {/* Card 1: Live Status */}
              <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/40 p-5 backdrop-blur-md">
                <div className="flex items-center justify-between text-zinc-500 mb-3">
                  <span className="text-xs font-mono uppercase tracking-wider">Status & Health</span>
                  <BootstrapIcon name="activity" size={14} className="text-emerald-400" />
                </div>
                <div className="mb-3">
                  {getStatusBadge(agent.status)}
                </div>
                <div className="text-xs font-mono space-y-1 text-zinc-400">
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Last Ping:</span>
                    <span className="text-zinc-300 font-medium">
                      {formatTimestamp(agent.lastHeartbeatAt)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Last Connected:</span>
                    <span className="text-zinc-300">
                      {formatTimestamp(agent.lastConnectedAt)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Card 2: Environment */}
              <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/40 p-5 backdrop-blur-md">
                <div className="flex items-center justify-between text-zinc-500 mb-3">
                  <span className="text-xs font-mono uppercase tracking-wider">Host Architecture</span>
                  <BootstrapIcon name="cpu" size={14} className="text-cyan-400" />
                </div>
                <div className="text-base font-semibold text-white mb-2 font-mono">
                  {agent.platform} <span className="text-zinc-500">({agent.arch})</span>
                </div>
                <div className="text-xs font-mono space-y-1 text-zinc-400">
                  <div className="flex justify-between">
                    <span className="text-zinc-500">CLI Version:</span>
                    <span className="text-zinc-300">v{agent.version}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Execution Mode:</span>
                    <span className="text-emerald-400">Local Mesh</span>
                  </div>
                </div>
              </div>

              {/* Card 3: Security & Boundary */}
              <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/40 p-5 backdrop-blur-md">
                <div className="flex items-center justify-between text-zinc-500 mb-3">
                  <span className="text-xs font-mono uppercase tracking-wider">Tenant Boundary</span>
                  <BootstrapIcon name="shield-check" size={14} className="text-indigo-400" />
                </div>
                <div className="text-xs font-mono text-zinc-300 truncate mb-2">
                  <span className="text-zinc-500">Workspace: </span>
                  {agent.workspaceId}
                </div>
                <div className="text-xs font-mono space-y-1 text-zinc-400">
                  <div className="flex justify-between items-center">
                    <span className="text-zinc-500">Owner User:</span>
                    <button
                      type="button"
                      onClick={() => copyToClipboard(agent.userId, "userId")}
                      className="inline-flex items-center gap-1.5 text-zinc-300 hover:text-white transition-colors cursor-pointer group"
                      title="Click to copy User ID"
                    >
                      <span className="truncate max-w-30">{agent.userId}</span>
                      <BootstrapIcon
                        name={copiedUserId ? "check" : "clipboard"}
                        size={11}
                        className={
                          copiedUserId
                            ? "text-emerald-400"
                            : "text-zinc-500 group-hover:text-zinc-300"
                        }
                      />
                    </button>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Registered:</span>
                    <span className="text-zinc-300">{formatTimestamp(agent.registeredAt)}</span>
                  </div>
                </div>
              </div>

              {/* Card 4: Quick Launch Command */}
              <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/40 p-5 backdrop-blur-md">
                <div className="flex items-center justify-between text-zinc-500 mb-3">
                  <span className="text-xs font-mono uppercase tracking-wider">Launch CLI</span>
                  <BootstrapIcon name="terminal" size={14} className="text-amber-400" />
                </div>
                <div className="text-[11px] font-mono text-zinc-400 mb-2 truncate">
                  Start or inspect on host machine
                </div>
                <button
                  type="button"
                  onClick={() =>
                    copyToClipboard(
                      `npx luxray-agent start --workspace ${agent.workspaceId}`,
                      "command",
                    )
                  }
                  className="w-full px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-white text-xs font-mono flex items-center justify-between transition-colors cursor-pointer"
                >
                  <span className="truncate">npx luxray-agent start</span>
                  <BootstrapIcon name={copiedCommand ? "check" : "clipboard"} size={11} />
                </button>
              </div>
            </div>

            {/* Assigned Exploration Tasks Section */}
            <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/50 overflow-hidden shadow-2xl backdrop-blur-md">
              <div className="p-5 border-b border-zinc-800/80 flex items-center justify-between bg-zinc-900/30">
                <div className="flex items-center gap-2.5">
                  <BootstrapIcon name="diagram-3" size={15} className="text-emerald-400" />
                  <h3 className="text-sm font-semibold text-white">Assigned Exploration Tasks</h3>
                  <span className="px-2 py-0.5 rounded-md bg-zinc-900 text-[10px] font-mono text-zinc-400 border border-zinc-800">
                    {tasks.length}
                  </span>
                </div>
                <span className="text-xs font-mono text-zinc-500">Autonomous Task Leases</span>
              </div>

              {tasks.length === 0 ? (
                <div className="p-12 text-center">
                  <div className="w-10 h-10 rounded-2xl bg-zinc-900 border border-zinc-800 text-zinc-500 flex items-center justify-center mx-auto mb-3">
                    <BootstrapIcon name="diagram-3" size={18} />
                  </div>
                  <h4 className="text-sm font-medium text-zinc-300">No tasks currently assigned</h4>
                  <p className="text-xs text-zinc-500 mt-1 max-w-sm mx-auto">
                    When you schedule exploration and reverse-engineering tasks in this workspace, this agent node will accept assignments and stream live findings.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs font-sans">
                    <thead className="border-b border-zinc-800/80 bg-zinc-900/40 text-zinc-400 font-mono uppercase text-[10px] tracking-wider">
                      <tr>
                        <th className="py-3 px-4">Task Name</th>
                        <th className="py-3 px-4">Target URL</th>
                        <th className="py-3 px-4">Job Type</th>
                        <th className="py-3 px-4">Exploration Status</th>
                        <th className="py-3 px-4">Processing Status</th>
                        <th className="py-3 px-4 text-right">Created</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-900 font-mono">
                      {tasks.map((task) => (
                        <tr key={task.id} className="hover:bg-zinc-900/30 transition-colors">
                          <td className="py-3.5 px-4 font-medium text-white font-sans">
                            <Link
                              href={`/tasks/${encodeURIComponent(task.id)}${
                                activeWorkspaceId
                                  ? `?workspace=${encodeURIComponent(activeWorkspaceId)}&agent=${encodeURIComponent(agent.id)}`
                                  : `?agent=${encodeURIComponent(agent.id)}`
                              }`}
                              className="inline-flex items-center gap-1.5 hover:text-emerald-400 transition-colors group"
                            >
                              <span>{task.name}</span>
                              <BootstrapIcon
                                name="arrow-right"
                                size={11}
                                className="text-zinc-600 group-hover:text-emerald-400 shrink-0"
                              />
                            </Link>
                          </td>
                          <td className="py-3.5 px-4 text-zinc-300 truncate max-w-xs" title={task.startUrl}>
                            {task.startUrl}
                          </td>
                          <td className="py-3.5 px-4 text-zinc-400">
                            {task.jobType}
                          </td>
                          <td className="py-3.5 px-4">
                            <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-zinc-900 text-emerald-400 border border-zinc-800">
                              {task.explorationStatus}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 text-zinc-400">
                            {task.processingStatus}
                          </td>
                          <td className="py-3.5 px-4 text-right text-zinc-500">
                            {formatTimestamp(task.createdAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Rotate Credentials Confirmation Modal */}
      {showRotateModal && agent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-zinc-950 border border-zinc-800 rounded-2xl max-w-lg w-full p-6 shadow-2xl">
            <div className="flex items-center justify-between pb-4 border-b border-zinc-800/80 mb-5">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center border border-emerald-500/20">
                  <BootstrapIcon name="shield-check" size={18} />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-white">Rotate Agent Credentials?</h3>
                  <p className="text-xs text-zinc-400">Device: {agent.name}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowRotateModal(false)}
                className="text-zinc-400 hover:text-white cursor-pointer p-1"
                aria-label="Close dialog"
              >
                <BootstrapIcon name="x-lg" size={14} />
              </button>
            </div>

            <div className="space-y-4 text-xs text-zinc-300">
              {/* What will happen */}
              <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-3.5 space-y-2">
                <div className="font-semibold text-amber-300 flex items-center gap-2">
                  <BootstrapIcon name="activity" size={13} className="text-amber-400" />
                  <span>What rotating credentials will do</span>
                </div>
                <ul className="list-disc list-inside space-y-1.5 text-zinc-400 pl-1 leading-relaxed">
                  <li>
                    <span className="text-zinc-200 font-medium">Permanently invalidates</span> the existing cryptographic token for <span className="font-mono text-zinc-300">{agent.name}</span>.
                  </li>
                  <li>
                    <span className="text-zinc-200 font-medium">Disconnects active sessions:</span> any running CLI process or active WebSocket connection currently using the old token will immediately be severed.
                  </li>
                  <li>
                    <span className="text-zinc-200 font-medium">Issues a new secret:</span> a brand new high-entropy token will be generated and displayed to you once.
                  </li>
                </ul>
              </div>

              {/* What the user must do */}
              <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3.5 space-y-2">
                <div className="font-semibold text-emerald-300 flex items-center gap-2">
                  <BootstrapIcon name="terminal" size={13} className="text-emerald-400" />
                  <span>What you must do to use the new credentials</span>
                </div>
                <ul className="list-disc list-inside space-y-1.5 text-zinc-400 pl-1 leading-relaxed">
                  <li>
                    <span className="text-zinc-200 font-medium">Copy & save the new token:</span> for security, the plaintext token will only be shown once on this screen.
                  </li>
                  <li>
                    <span className="text-zinc-200 font-medium">Update the agent host:</span> run the login command on your device using the new token:
                    <div className="mt-1 font-mono text-[11px] bg-zinc-900 border border-zinc-800 rounded-md p-2 text-emerald-400 overflow-x-auto">
                      npx luxray-agent login --agent-id {agent.id} --workspace {agent.workspaceId}
                    </div>
                  </li>
                  <li>
                    <span className="text-zinc-200 font-medium">Restart the agent:</span> run <code className="font-mono text-emerald-400 bg-zinc-900 px-1 py-0.5 rounded">npx luxray-agent start</code> to reconnect to the mesh.
                  </li>
                </ul>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-5 mt-5 border-t border-zinc-800/80">
              <button
                type="button"
                onClick={() => setShowRotateModal(false)}
                disabled={isRotating}
                className="px-4 py-2 rounded-xl text-xs text-zinc-400 hover:text-white hover:bg-zinc-900 transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmRotate}
                disabled={isRotating}
                className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-medium text-xs transition-colors cursor-pointer shadow-lg shadow-emerald-500/20 disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <BootstrapIcon name="shield-check" size={13} />
                <span>{isRotating ? "Rotating..." : "Rotate & Generate New Token"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Revocation Confirmation Dialog */}
      {showRevokeModal && agent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-zinc-950 border border-rose-900/50 rounded-2xl max-w-sm w-full p-6 shadow-2xl">
            <div className="w-10 h-10 rounded-xl bg-rose-500/10 text-rose-400 flex items-center justify-center mb-4 border border-rose-500/20">
              <BootstrapIcon name="trash" size={18} />
            </div>

            <h3 className="text-sm font-semibold text-white">Revoke Agent Node?</h3>
            <p className="text-xs text-zinc-400 mt-1 mb-5">
              Are you sure you want to permanently revoke credentials for <span className="font-semibold text-zinc-200">"{agent.name}"</span>? Any active WebSocket connection will be severed immediately.
            </p>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowRevokeModal(false)}
                disabled={isRevoking}
                className="px-3.5 py-2 rounded-xl text-xs text-zinc-400 hover:text-white hover:bg-zinc-900 transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRevokeAgent}
                disabled={isRevoking}
                className="px-4 py-2 rounded-xl bg-rose-500 text-white font-medium text-xs hover:bg-rose-400 transition-colors cursor-pointer shadow-lg shadow-rose-500/20 disabled:opacity-50"
              >
                {isRevoking ? "Revoking..." : "Revoke Credentials"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
