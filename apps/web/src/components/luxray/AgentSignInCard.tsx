"use client";

import { useState } from "react";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import { DASHBOARD_API_URL } from "@/lib/dashboard-session";

type Mode = "signin" | "signup";

interface AgentSignInCardProps {
  onSignIn: (email: string, password: string) => Promise<void>;
  onSignUp: (email: string, password: string, workspaceName?: string) => Promise<void>;
  onClearError: () => void;
  isSigningIn: boolean;
  error: string | null;
}

/**
 * Blocks the agent management surface until a verified session exists.
 * There is no anonymous mode: the API rejects every request without a token.
 */
export function AgentSignInCard({
  onSignIn,
  onSignUp,
  onClearError,
  isSigningIn,
  error,
}: AgentSignInCardProps) {
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState("password");
  const [workspaceName, setWorkspaceName] = useState("");

  const isSignUp = mode === "signup";

  const switchMode = () => {
    setMode(isSignUp ? "signin" : "signup");
    onClearError();
  };

  const toggleShowPass = () => {
    setShowPass(showPass === "password" ? "text" : "password");
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!email.trim() || !password) return;

    try {
      if (isSignUp) {
        await onSignUp(email.trim(), password, workspaceName.trim() || undefined);
      } else {
        await onSignIn(email.trim(), password);
      }
      setPassword("");
      setWorkspaceName("");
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
          <BootstrapIcon name={isSignUp ? "people" : "shield-check"} size={20} />
        </div>

        <h2 className="text-lg font-semibold text-white tracking-tight">
          {isSignUp ? "Create an account" : "Sign in to manage agents"}
        </h2>
        <p className="text-xs text-zinc-400 mt-1.5 mb-6">
          {isSignUp
            ? "Your account gets its own workspace as its owner. You can register agents as soon as you are signed in."
            : "Agent registration and revocation require a verified workspace session. Credentials are exchanged for a short-lived access token and are never sent with agent requests."}
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium text-zinc-300 mb-1.5">
              Email
            </label>
            <input
              id="auth-email"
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
              htmlFor="auth-password"
              className="block text-xs font-medium text-zinc-300 mb-1.5"
            >
              Password
            </label>
            <div className="relative">
              <input
                id="auth-password"
                type={showPass}
                autoComplete={isSignUp ? "new-password" : "current-password"}
                required
                minLength={8}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="w-full px-3.5 pr-10 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-white text-xs focus:outline-none focus:border-emerald-500 transition-colors"
              />
              <button
                type="button"
                onClick={toggleShowPass}
                aria-label={showPass === "password" ? "Show password" : "Hide password"}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer"
              >
                <BootstrapIcon name={showPass === "password" ? "eye-slash-fill" : "eye-fill"} size={14} />
              </button>
            </div>
            {isSignUp && (
              <p className="mt-1.5 text-[10px] text-zinc-500">At least 8 characters.</p>
            )}
          </div>

          {isSignUp && (
            <div>
              <label
                htmlFor="auth-workspace-name"
                className="block text-xs font-medium text-zinc-300 mb-1.5"
              >
                Workspace name <span className="text-zinc-500 font-normal">(optional)</span>
              </label>
              <input
                id="auth-workspace-name"
                type="text"
                maxLength={80}
                placeholder="Defaults to a name based on your email"
                value={workspaceName}
                onChange={(event) => setWorkspaceName(event.target.value)}
                className="w-full px-3.5 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-white text-xs placeholder:text-zinc-600 focus:outline-none focus:border-emerald-500 transition-colors"
              />
            </div>
          )}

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
            {isSigningIn
              ? isSignUp
                ? "Creating account..."
                : "Signing in..."
              : isSignUp
                ? "Create account"
                : "Sign in"}
          </button>
        </form>

        <p className="mt-5 text-[11px] text-zinc-500">
          {isSignUp ? "Already have an account?" : "Need an account?"}{" "}
          <button
            type="button"
            onClick={switchMode}
            className="text-emerald-400 hover:text-emerald-300 underline underline-offset-2 cursor-pointer"
          >
            {isSignUp ? "Sign in" : "Create one"}
          </button>
        </p>

        <p className="mt-4 pt-4 border-t border-zinc-900 font-mono text-[10px] text-zinc-600 break-all">
          API: {DASHBOARD_API_URL}
        </p>
      </div>
    </section>
  );
}
