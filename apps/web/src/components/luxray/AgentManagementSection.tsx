"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import type { AgentDevice, AgentStatus, AuthWorkspaceSummary } from "@luxray/shared";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import { useAgents } from "@/hooks/useAgents";
import { useDashboardSession } from "@/lib/dashboard-session";
import { AgentSignInCard } from "@/components/luxray/AgentSignInCard";

export function AgentManagementSection() {
  const { session, isHydrated, isSigningIn, error, signIn, signUp, signOut, clearError } =
    useDashboardSession();
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);

  if (!isHydrated) {
    return null;
  }

  if (!session) {
    return (
      <AgentSignInCard
        onSignIn={signIn}
        onSignUp={signUp}
        onClearError={clearError}
        isSigningIn={isSigningIn}
        error={error}
      />
    );
  }

  const workspaces = session.workspaces;
  const firstWorkspace = workspaces[0];

  if (!firstWorkspace) {
    return (
      <section id="agents" className="w-full py-16 px-4 md:px-8 max-w-7xl mx-auto border-t border-zinc-900">
        <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/50 p-10 text-center">
          <h2 className="text-sm font-medium text-zinc-300">No workspace available</h2>
          <p className="text-xs text-zinc-500 mt-1">
            Ask an administrator to add {session.user.email} to a workspace.
          </p>
          <button
            type="button"
            onClick={signOut}
            className="mt-4 px-3.5 py-2 rounded-xl text-xs text-zinc-400 hover:text-white hover:bg-zinc-900 transition-colors cursor-pointer"
          >
            Sign out
          </button>
        </div>
      </section>
    );
  }

  const activeWorkspace =
    workspaces.find((workspace) => workspace.id === selectedWorkspaceId) ?? firstWorkspace;

  return (
    <AgentManagementPanel
      workspaceId={activeWorkspace.id}
      activeWorkspaceId={activeWorkspace.id}
      accessToken={session.accessToken}
      userEmail={session.user.email}
      workspaces={workspaces}
      onSelectWorkspace={setSelectedWorkspaceId}
      onSignOut={signOut}
    />
  );
}

interface AgentManagementPanelProps {
  workspaceId: string;
  activeWorkspaceId: string;
  accessToken: string;
  userEmail: string;
  workspaces: readonly AuthWorkspaceSummary[];
  onSelectWorkspace: (workspaceId: string) => void;
  onSignOut: () => void;
}

function AgentManagementPanel({
  workspaceId,
  activeWorkspaceId,
  accessToken,
  userEmail,
  workspaces,
  onSelectWorkspace,
  onSignOut,
}: AgentManagementPanelProps) {
  const {
    agents,
    isLoading,
    error,
    lastRegistered,
    registerAgent,
    revokeAgent,
    clearLastRegistered,
  } = useAgents({ workspaceId, accessToken });

  const [agentToRevoke, setAgentToRevoke] = useState<AgentDevice | null>(null);
  const [isRegisterOpen, setIsRegisterOpen] = useState(false);
  const [newAgentName, setNewAgentName] = useState("");
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedCliCommand, setCopiedCliCommand] = useState(false);

  type StatusFilterOption = "ALL" | AgentStatus;

  const [statusFilter, setStatusFilter] = useState<StatusFilterOption>("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  const getAgentActivityTimestamp = (agent: AgentDevice): number => {
    return Math.max(
      agent.lastHeartbeatAt ?? 0,
      agent.lastConnectedAt ?? 0,
      agent.registeredAt ?? 0,
    );
  };

  const counts = useMemo(() => {
    return {
      all: agents.length,
      connected: agents.filter((a) => a.status === "CONNECTED").length,
      disconnected: agents.filter((a) => a.status === "DISCONNECTED").length,
      registered: agents.filter((a) => a.status === "REGISTERED").length,
      revoked: agents.filter((a) => a.status === "REVOKED").length,
    };
  }, [agents]);

  const processedAgents = useMemo(() => {
    return agents
      .filter((agent) => {
        if (statusFilter !== "ALL" && agent.status !== statusFilter) {
          return false;
        }
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase().trim();
          const matchName = agent.name.toLowerCase().includes(q);
          const matchId = agent.id.toLowerCase().includes(q);
          const matchPlatform = `${agent.platform} ${agent.arch}`.toLowerCase().includes(q);
          if (!matchName && !matchId && !matchPlatform) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => getAgentActivityTimestamp(b) - getAgentActivityTimestamp(a));
  }, [agents, statusFilter, searchQuery]);

  const handleConfirmRevoke = async () => {
    if (!agentToRevoke) return;
    try {
      await revokeAgent(agentToRevoke.id);
      setAgentToRevoke(null);
    } catch { }
  };

  const handleCreateAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAgentName.trim()) return;
    try {
      await registerAgent(newAgentName.trim());
      setNewAgentName("");
    } catch { }
  };

  const copyToClipboard = (text: string, type: "token" | "cli") => {
    navigator.clipboard.writeText(text);
    if (type === "token") {
      setCopiedToken(true);
      setTimeout(() => setCopiedToken(false), 2000);
    } else {
      setCopiedCliCommand(true);
      setTimeout(() => setCopiedCliCommand(false), 2000);
    }
  };

  const getStatusBadge = (status: AgentStatus) => {
    switch (status) {
      case "CONNECTED":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono font-medium bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
            Connected
          </span>
        );
      case "DISCONNECTED":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono font-medium bg-zinc-800/60 text-zinc-400 border border-zinc-700/40">
            <span className="w-1.5 h-1.5 rounded-full bg-zinc-500" />
            Disconnected
          </span>
        );
      case "REGISTERED":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono font-medium bg-cyan-500/10 text-cyan-400 border border-cyan-500/30">
            <span className="w-1.5 h-1.5 rounded-full bg-cyan-400" />
            Registered
          </span>
        );
      case "REVOKED":
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono font-medium bg-rose-500/10 text-rose-400 border border-rose-500/30">
            <span className="w-1.5 h-1.5 rounded-full bg-rose-400" />
            Revoked
          </span>
        );
    }
  };

  const formatTimestamp = (ts?: number) => {
    if (!ts) return "Never";
    const deltaSeconds = Math.round((Date.now() - ts) / 1000);
    if (deltaSeconds < 10) return "Just now";
    if (deltaSeconds < 60) return `${deltaSeconds}s ago`;
    if (deltaSeconds < 3600) return `${Math.floor(deltaSeconds / 60)}m ago`;
    if (deltaSeconds < 86400) return `${Math.floor(deltaSeconds / 3600)}h ago`;
    return new Date(ts).toLocaleDateString();
  };

  return (
    <section id="agents" className="w-full py-16 px-4 md:px-8 max-w-7xl mx-auto border-t border-zinc-900">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-10">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs font-mono mb-3">
            <BootstrapIcon name="laptop" size={13} />
            <span>LOCAL EXPLORATION MESH</span>
          </div>
          <h2 className="text-2xl md:text-3xl font-semibold text-white tracking-tight">
            Registered Exploration Agents
          </h2>
          <p className="text-sm text-zinc-400 mt-1 max-w-2xl">
            Autonomous local execution nodes authenticated with your Luxray workspace. Local agents execute browser exploration securely inside private or localhost networks.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {workspaces.length > 1 ? (
            <select
              aria-label="Workspace"
              value={activeWorkspaceId}
              onChange={(event) => onSelectWorkspace(event.target.value)}
              className="px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-300 text-xs focus:outline-none focus:border-emerald-500"
            >
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="font-mono text-[11px] text-zinc-500">{activeWorkspaceId}</span>
          )}

          <button
            type="button"
            onClick={() => setIsRegisterOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-500 text-zinc-950 font-medium text-xs hover:bg-emerald-400 transition-colors shadow-lg shadow-emerald-500/20 cursor-pointer"
          >
            <BootstrapIcon name="laptop" size={14} />
            <span>Connect New Agent</span>
          </button>

          <div className="flex items-center gap-2">
            <span
              className="hidden sm:inline max-w-[16rem] truncate font-mono text-[11px] text-zinc-500"
              title="Signed in with a verified session token"
            >
              {userEmail}
            </span>

            <button
              type="button"
              onClick={onSignOut}
              className="px-3.5 py-2.5 rounded-xl border border-zinc-800 text-zinc-400 hover:text-white hover:bg-zinc-900 text-xs transition-colors cursor-pointer"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-6 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs font-mono text-rose-300"
        >
          {error}
        </div>
      )}

      {/* Secret Token Banner When Agent Just Registered */}
      {lastRegistered && (
        <div className="mb-8 p-5 rounded-2xl bg-emerald-950/30 border border-emerald-500/40 backdrop-blur-md">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center border border-emerald-500/30 shrink-0">
                <BootstrapIcon name="shield-check" size={16} />
              </div>
              <div>
                <h4 className="text-sm font-semibold text-emerald-200">
                  New Agent Registered: {lastRegistered.agent.name}
                </h4>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Save this authentication token immediately. For security reasons, this plaintext secret will never be shown again.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={clearLastRegistered}
              className="text-zinc-400 hover:text-zinc-200 text-xs p-1"
            >
              <BootstrapIcon name="x-lg" size={14} />
            </button>
          </div>

          <div className="mt-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <div className="flex-1 font-mono text-xs bg-zinc-950/80 border border-zinc-800 rounded-xl px-4 py-2.5 text-emerald-400 overflow-x-auto select-all">
              {lastRegistered.token}
            </div>
            <button
              type="button"
              onClick={() => copyToClipboard(lastRegistered.token, "token")}
              className="px-4 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-mono flex items-center justify-center gap-2 transition-colors cursor-pointer shrink-0"
            >
              <BootstrapIcon name={copiedToken ? "check" : "clipboard"} size={13} />
              <span>{copiedToken ? "Copied" : "Copy Token"}</span>
            </button>
          </div>

          <div className="mt-4 pt-3 border-t border-emerald-900/40 text-xs text-zinc-400 flex items-center justify-between">
            <span>To start your agent on that machine:</span>
            <button
              type="button"
              onClick={() =>
                copyToClipboard(
                  `echo "${lastRegistered.token}" | npx luxray-agent login --agent-id ${lastRegistered.agent.id} --workspace ${lastRegistered.agent.workspaceId} --token-stdin && npx luxray-agent start`,
                  "cli",
                )
              }
              className="text-emerald-400 hover:text-emerald-300 font-mono text-[11px] flex items-center gap-1 cursor-pointer"
            >
              <BootstrapIcon name={copiedCliCommand ? "check" : "terminal"} size={12} />
              <span>{copiedCliCommand ? "Copied CLI command" : "Copy secure launch command"}</span>
            </button>
          </div>
        </div>
      )}

      {/* Registered Agent Table / List */}
      <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/50 overflow-hidden shadow-2xl backdrop-blur-md">
        {isLoading && agents.length === 0 ? (
          <div className="p-12 text-center text-zinc-500 font-mono text-xs">
            <BootstrapIcon name="arrow-counterclockwise" size={18} className="animate-spin mx-auto mb-3" />
            Loading registered agents...
          </div>
        ) : agents.length === 0 ? (
          <div className="p-12 text-center">
            <div className="w-12 h-12 rounded-2xl bg-zinc-900 text-zinc-500 flex items-center justify-center mx-auto mb-3 border border-zinc-800">
              <BootstrapIcon name="laptop" size={22} />
            </div>
            <h3 className="text-sm font-medium text-zinc-300">No agents registered</h3>
            <p className="text-xs text-zinc-500 mt-1 max-w-sm mx-auto">
              Install the Luxray agent CLI on your local device to explore private APIs and localhost environments.
            </p>
            <div className="mt-5 inline-block font-mono text-xs bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-2 text-zinc-400">
              npx luxray-agent register --workspace {workspaceId}
            </div>
          </div>
        ) : (
          <div>
            {/* Filter and Sort Toolbar */}
            <div className="p-4 border-b border-zinc-800/80 flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-zinc-900/30">
              {/* Status Filter Pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setStatusFilter("ALL")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-colors cursor-pointer flex items-center gap-1.5 ${statusFilter === "ALL"
                      ? "bg-zinc-800 text-white font-medium shadow-sm"
                      : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/40"
                    }`}
                >
                  <span>All</span>
                  <span className="px-1.5 py-0.2 rounded-md bg-zinc-900 text-[10px] text-zinc-400">
                    {counts.all}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter("CONNECTED")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-colors cursor-pointer flex items-center gap-1.5 ${statusFilter === "CONNECTED"
                      ? "bg-emerald-500/20 text-emerald-300 font-medium border border-emerald-500/30"
                      : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/40"
                    }`}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  <span>Connected</span>
                  <span className="px-1.5 py-0.2 rounded-md bg-zinc-900 text-[10px] text-zinc-400">
                    {counts.connected}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter("DISCONNECTED")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-colors cursor-pointer flex items-center gap-1.5 ${statusFilter === "DISCONNECTED"
                      ? "bg-zinc-800 text-zinc-200 font-medium border border-zinc-700/60"
                      : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/40"
                    }`}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-zinc-500" />
                  <span>Disconnected</span>
                  <span className="px-1.5 py-0.2 rounded-md bg-zinc-900 text-[10px] text-zinc-400">
                    {counts.disconnected}
                  </span>
                </button>
                {counts.revoked > 0 && (
                  <button
                    type="button"
                    onClick={() => setStatusFilter("REVOKED")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-colors cursor-pointer flex items-center gap-1.5 ${statusFilter === "REVOKED"
                        ? "bg-rose-500/20 text-rose-300 font-medium border border-rose-500/30"
                        : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/40"
                      }`}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-400" />
                    <span>Revoked</span>
                    <span className="px-1.5 py-0.2 rounded-md bg-zinc-900 text-[10px] text-zinc-400">
                      {counts.revoked}
                    </span>
                  </button>
                )}
              </div>

              {/* Search */}
              <div className="relative w-full sm:w-auto">
                <BootstrapIcon
                  name="search"
                  size={12}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500 pointer-events-none"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search agents..."
                  className="pl-8 pr-7 py-1.5 rounded-xl bg-zinc-900/80 border border-zinc-800 text-zinc-200 text-xs placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/60 focus:ring-1 focus:ring-emerald-500/40 w-full sm:w-48 transition-all"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 p-0.5 cursor-pointer"
                    aria-label="Clear search"
                  >
                    <BootstrapIcon name="x-lg" size={10} />
                  </button>
                )}
              </div>
            </div>

            {/* If no agents match filter/search */}
            {processedAgents.length === 0 ? (
              <div className="p-12 text-center">
                <div className="w-10 h-10 rounded-2xl bg-zinc-900 text-zinc-500 flex items-center justify-center mx-auto mb-3 border border-zinc-800">
                  <BootstrapIcon name="search" size={18} />
                </div>
                <h3 className="text-sm font-medium text-zinc-300">No matching agents found</h3>
                <p className="text-xs text-zinc-500 mt-1 max-w-sm mx-auto">
                  No agents matched the selected status filter or search criteria.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("ALL");
                    setSearchQuery("");
                  }}
                  className="mt-4 px-3.5 py-2 rounded-xl text-xs text-emerald-400 hover:text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/20 transition-colors cursor-pointer"
                >
                  Reset filters
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-sans">
                  <thead className="border-b border-zinc-800/80 bg-zinc-900/40 text-zinc-400 font-mono uppercase text-[10px] tracking-wider">
                    <tr>
                      <th className="py-3 px-4">Device / Name</th>
                      <th className="py-3 px-4">Platform & Arch</th>
                      <th className="py-3 px-4">CLI Version</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4">Last Activity</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900">
                    {processedAgents.map((agent, index) => (
                      <tr key={agent.id} className="hover:bg-zinc-900/30 transition-colors">
                        <td className="py-4 px-4">
                          <div className="flex items-center gap-3">
                            <div className="w-8 h-8 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-300 flex items-center justify-center shrink-0">
                              <BootstrapIcon name="laptop" size={15} />
                            </div>
                            <div>
                              <div className="flex items-center gap-2">
                                <Link
                                  href={`/agents/${agent.id}?workspace=${workspaceId}`}
                                  className="font-medium text-white hover:text-emerald-400 transition-colors cursor-pointer flex items-center gap-1.5 group"
                                  title="View agent details and telemetry"
                                >
                                  <span>{agent.name}</span>
                                  <BootstrapIcon
                                    name="box-arrow-up-right"
                                    size={10}
                                    className="text-zinc-500 group-hover:text-emerald-400 transition-colors opacity-70 group-hover:opacity-100"
                                  />
                                </Link>
                                {index === 0 && processedAgents.length > 1 && (
                                  <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-medium bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                                    Most Recent
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] font-mono text-zinc-500">{agent.id}</div>
                            </div>
                          </div>
                        </td>
                        <td className="py-4 px-4 font-mono text-zinc-300">
                          {agent.platform} ({agent.arch})
                        </td>
                        <td className="py-4 px-4 font-mono text-zinc-400">
                          v{agent.version}
                        </td>
                        <td className="py-4 px-4">
                          {getStatusBadge(agent.status)}
                        </td>
                        <td className="py-4 px-4 font-mono">
                          <div className="text-zinc-300">
                            {formatTimestamp(
                              agent.lastHeartbeatAt ?? agent.lastConnectedAt ?? agent.registeredAt,
                            )}
                          </div>
                          <div className="text-[10px] text-zinc-500">
                            {agent.lastHeartbeatAt
                              ? "heartbeat"
                              : agent.lastConnectedAt
                                ? "connected"
                                : "registered"}
                          </div>
                        </td>
                        <td className="py-4 px-4 text-right">
                          <div className="inline-flex items-center gap-2 justify-end">
                            <Link
                              href={`/agents/${agent.id}?workspace=${workspaceId}`}
                              className="px-2.5 py-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:text-white hover:bg-zinc-800 text-[11px] font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5"
                            >
                              <BootstrapIcon name="box-arrow-up-right" size={11} />
                              <span>Details</span>
                            </Link>
                            {agent.status !== "REVOKED" ? (
                              <button
                                type="button"
                                onClick={() => setAgentToRevoke(agent)}
                                className="px-2.5 py-1.5 rounded-lg border border-rose-500/20 bg-rose-500/10 text-rose-400 hover:bg-rose-500/20 hover:border-rose-500/40 text-[11px] font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5"
                              >
                                <BootstrapIcon name="trash" size={11} />
                                <span>Revoke</span>
                              </button>
                            ) : (
                              <span className="text-zinc-600 font-mono text-[11px]">Inactive</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Connect Agent Modal */}
      {isRegisterOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-zinc-950 border border-zinc-800 rounded-2xl max-w-md w-full p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <BootstrapIcon name="laptop" size={16} className="text-emerald-400" />
                <h3 className="text-sm font-semibold text-white">Register New Local Agent</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsRegisterOpen(false)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <BootstrapIcon name="x-lg" size={14} />
              </button>
            </div>

            <p className="text-xs text-zinc-400 mb-5">
              Specify a friendly label for this device. An cryptographic token will be issued for persistent agent authentication.
            </p>

            <form onSubmit={handleCreateAgent} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  Agent Device Name
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. MacBook M3 Pro, Ubuntu Dev Server"
                  value={newAgentName}
                  onChange={(e) => setNewAgentName(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-white text-xs focus:outline-none focus:border-emerald-500 transition-colors"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setIsRegisterOpen(false)}
                  className="px-3.5 py-2 rounded-xl text-xs text-zinc-400 hover:text-white hover:bg-zinc-900 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!newAgentName.trim()}
                  className="px-4 py-2 rounded-xl bg-emerald-500 text-zinc-950 font-medium text-xs hover:bg-emerald-400 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  Generate Credentials
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Revocation Confirmation Dialog */}
      {agentToRevoke && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-zinc-950 border border-rose-900/50 rounded-2xl max-w-sm w-full p-6 shadow-2xl">
            <div className="w-10 h-10 rounded-xl bg-rose-500/10 text-rose-400 flex items-center justify-center mb-4 border border-rose-500/20">
              <BootstrapIcon name="trash" size={18} />
            </div>

            <h3 className="text-sm font-semibold text-white">Revoke Agent Credentials?</h3>
            <p className="text-xs text-zinc-400 mt-1 mb-5">
              Are you sure you want to permanently revoke credentials for <span className="font-semibold text-zinc-200">"{agentToRevoke.name}"</span>? Any active WebSocket connection will be immediately severed, and this device will no longer be authorized to execute exploration tasks.
            </p>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setAgentToRevoke(null)}
                className="px-3.5 py-2 rounded-xl text-xs text-zinc-400 hover:text-white hover:bg-zinc-900 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmRevoke}
                className="px-4 py-2 rounded-xl bg-rose-500 text-white font-medium text-xs hover:bg-rose-400 transition-colors cursor-pointer shadow-lg shadow-rose-500/20"
              >
                Revoke Credentials
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
