"use client";

import { useState } from "react";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";

interface AgentSignInCardProps {
  onSignIn: (email: string, password: string) => Promise<void>;
  isSigningIn: boolean;
  error: string | null;
}

/**
 * Blocks the agent management surface until a verified session exists.
 * There is no anonymous mode: the API rejects every request without a token.
 */
export function AgentSignInCard({ onSignIn, isSigningIn, error }: AgentSignInCardProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!email.trim() || !password) return;
    try {
      await onSignIn(email.trim(), password);
      setPassword("");
    } catch {
      // The hook exposes a user-facing error; keep the form filled so the
      // password can be corrected without retyping the address.
    }
  };

  return (
    <section
      id="agents"
      className="w-full py-16 px-4 md:px-8 max-w-7xl mx-auto border-t border-zinc-900"
    >
      <div className="max-w-md mx-auto rounded-2xl border border-zinc-800/80 bg-zinc-950/50 p-8 shadow-2xl backdrop-blur-md">
        <div className="w-11 h-11 rounded-xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center border border-emerald-500/20 mb-5">
          <BootstrapIcon name="shield-check" size={20} />
        </div>

        <h2 className="text-lg font-semibold text-white tracking-tight">Sign in to manage agents</h2>
        <p className="text-xs text-zinc-400 mt-1.5 mb-6">
          Agent registration and revocation require a verified workspace session. Credentials are
          exchanged for a short-lived access token and are never sent with agent requests.
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="signin-email" className="block text-xs font-medium text-zinc-300 mb-1.5">
              Email
            </label>
            <input
              id="signin-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="w-full px-3.5 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-white text-xs focus:outline-none focus:border-emerald-500 transition-colors"
            />
          </div>

          <div>
            <label
              htmlFor="signin-password"
              className="block text-xs font-medium text-zinc-300 mb-1.5"
            >
              Password
            </label>
            <input
              id="signin-password"
              type="password"
              autoComplete="current-password"
              required
              minLength={8}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="w-full px-3.5 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-white text-xs focus:outline-none focus:border-emerald-500 transition-colors"
            />
          </div>

          {error && (
            <p role="alert" className="text-[11px] font-mono text-rose-400 leading-relaxed">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={isSigningIn || !email.trim() || !password}
            className="w-full px-4 py-2.5 rounded-xl bg-emerald-500 text-zinc-950 font-medium text-xs hover:bg-emerald-400 disabled:opacity-50 transition-colors cursor-pointer"
          >
            {isSigningIn ? "Signing in..." : "Sign in"}
          </button>
        </form>
      </div>
    </section>
  );
}
