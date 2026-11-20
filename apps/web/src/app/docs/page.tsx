"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";

interface DocSection {
  id: string;
  title: string;
  description: string;
  badge?: string;
  category: "Getting Started" | "Agent Setup" | "Crawling & Discovery" | "Exports & Management";
}

const SECTIONS: DocSection[] = [
  {
    id: "introduction",
    title: "Introduction to Luxray",
    description: "What Luxray does and how autonomous reverse-engineering works.",
    category: "Getting Started",
  },
  {
    id: "installation",
    title: "Install the Agent CLI",
    description: "How to install the @luxray/agent-cli package on your local computer.",
    badge: "CLI",
    category: "Agent Setup",
  },
  {
    id: "connecting",
    title: "Connect Agent to Workspace",
    description: "Device registration, authenticating your machine, and running the agent.",
    badge: "Connect",
    category: "Agent Setup",
  },
  {
    id: "running-crawls",
    title: "Exploring APIs & Websites",
    description: "Starting autonomous crawls from the terminal or the web dashboard.",
    badge: "Crawl",
    category: "Crawling & Discovery",
  },
  {
    id: "authentication",
    title: "Authenticated & Private Crawls",
    description: "Logging into protected apps, using session cookies, headers, and 2FA.",
    badge: "Auth",
    category: "Crawling & Discovery",
  },
  {
    id: "openapi-export",
    title: "Exporting OpenAPI Specs",
    description: "Downloading production-ready OpenAPI 3.1 and 3.0 YAML/JSON documents.",
    badge: "OpenAPI",
    category: "Exports & Management",
  },
  {
    id: "managing-agents",
    title: "Managing Agent Devices",
    description: "Monitoring live nodes, rotating credentials, and revoking device access.",
    category: "Exports & Management",
  },
  {
    id: "faq",
    title: "Frequently Asked Questions",
    description: "Common questions about localhost exploration, security, and formats.",
    category: "Getting Started",
  },
];

function CodeBlock({ code, language = "bash" }: { code: string; language?: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="relative group rounded-xl border border-zinc-800 bg-zinc-950/80 overflow-hidden my-3">
      <div className="flex items-center justify-between px-3.5 py-1.5 border-b border-zinc-800/80 bg-zinc-900/40 text-[11px] font-mono text-zinc-500">
        <span>{language}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1 text-zinc-400 hover:text-white transition-colors cursor-pointer"
          title="Copy to clipboard"
        >
          <BootstrapIcon name={copied ? "check" : "clipboard"} size={11} className={copied ? "text-emerald-400" : ""} />
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="p-3.5 text-xs font-mono text-zinc-300 overflow-x-auto selection:bg-emerald-500/30">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export default function DocsPage() {
  const [searchQuery, setSearchQuery] = useState("");
  const [activeInstallTab, setActiveInstallTab] = useState<"npm" | "pnpm" | "npx">("npm");

  const filteredSections = useMemo(() => {
    if (!searchQuery.trim()) return SECTIONS;
    const q = searchQuery.toLowerCase();
    return SECTIONS.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q),
    );
  }, [searchQuery]);

  const categories = useMemo(() => {
    return Array.from(new Set(filteredSections.map((s) => s.category)));
  }, [filteredSections]);

  return (
    <div className="min-h-screen bg-[#050907] text-[#f4f4f5] font-sans antialiased selection:bg-emerald-500/30 selection:text-white">
      {/* Top Header */}
      <header className="sticky top-0 z-30 w-full border-b border-zinc-800/80 bg-[#050907]/90 backdrop-blur-md px-6 py-4">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="flex items-center gap-2 text-white hover:text-emerald-300 transition-colors"
            >
              <span className="font-semibold text-lg tracking-tight">Luxray</span>
              <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-400/25">
                User Guide
              </span>
            </Link>
            <span className="text-zinc-600">/</span>
            <span className="text-xs font-mono text-zinc-400">Documentation &amp; Manual</span>
          </div>

          <div className="flex items-center gap-3 w-full sm:w-auto">
            <div className="relative flex-1 sm:w-64">
              <BootstrapIcon
                name="search"
                size={12}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500 pointer-events-none"
              />
              <input
                type="text"
                placeholder="Search guide..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-800 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white p-0.5"
                >
                  <BootstrapIcon name="x-lg" size={10} />
                </button>
              )}
            </div>

            <Link
              href="/"
              className="px-3.5 py-1.5 rounded-xl border border-zinc-800 bg-zinc-900/60 hover:bg-zinc-800 text-xs text-zinc-300 hover:text-white font-mono transition-colors inline-flex items-center gap-1.5 shrink-0"
            >
              <BootstrapIcon name="arrow-left" size={12} />
              <span>Back to App</span>
            </Link>
          </div>
        </div>
      </header>

      {/* Main Container */}
      <div className="max-w-7xl mx-auto px-6 py-8 flex flex-col lg:flex-row gap-10">
        {/* Left Navigation Sidebar */}
        <aside className="w-full lg:w-64 shrink-0 lg:sticky lg:top-24 lg:self-start lg:max-h-[calc(100vh-8rem)] overflow-y-auto space-y-6 pr-2">
          {categories.map((cat) => (
            <div key={cat} className="space-y-2">
              <h4 className="text-[11px] font-mono uppercase tracking-wider text-zinc-500 font-semibold px-2">
                {cat}
              </h4>
              <ul className="space-y-1 text-xs">
                {filteredSections
                  .filter((s) => s.category === cat)
                  .map((item) => (
                    <li key={item.id}>
                      <a
                        href={`#${item.id}`}
                        className="flex items-center justify-between px-2.5 py-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-900/80 transition-colors"
                      >
                        <span className="truncate">{item.title}</span>
                        {item.badge && (
                          <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-zinc-800 text-zinc-400">
                            {item.badge}
                          </span>
                        )}
                      </a>
                    </li>
                  ))}
              </ul>
            </div>
          ))}

          <div className="pt-4 border-t border-zinc-800/80">
            <div className="p-3.5 rounded-xl bg-zinc-900/40 border border-zinc-800/80 text-xs text-zinc-400 space-y-2">
              <div className="font-semibold text-white flex items-center gap-1.5">
                <BootstrapIcon name="shield-check" size={13} className="text-emerald-400" />
                <span>Zero-Leak Privacy</span>
              </div>
              <p className="text-[11px] text-zinc-500 leading-relaxed">
                The local agent executes crawls on your computer. Your site passwords, auth tokens, and internal localhost services are never transmitted to Luxray servers.
              </p>
            </div>
          </div>
        </aside>

        {/* Content Body */}
        <main className="flex-1 min-w-0 space-y-16">
          {/* Section 1: Introduction */}
          <section id="introduction" className="scroll-mt-28 space-y-4">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs font-mono">
              <BootstrapIcon name="play-fill" size={12} />
              <span>OVERVIEW</span>
            </div>
            <h1 className="text-3xl font-bold text-white tracking-tight">Introduction to Luxray</h1>
            <p className="text-sm text-zinc-400 leading-relaxed">
              Luxray is an autonomous API intelligence platform that reverse-engineers APIs from live network interactions. Rather than manually writing Swagger or OpenAPI specifications by hand, Luxray discovers endpoints, infers request and response schemas, maps data relationships, and generates ready-to-use <strong className="text-white">OpenAPI 3.1 &amp; 3.0</strong> specifications.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-2">
                <div className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-400 flex items-center justify-center border border-emerald-500/20">
                  <BootstrapIcon name="laptop" size={15} />
                </div>
                <h3 className="text-xs font-semibold text-white">1. Local Agent Execution</h3>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  You install a small CLI package on your machine. It crawls your target application (even <code className="text-zinc-200">http://localhost:3000</code> or private intranet APIs behind VPNs) right from your local network.
                </p>
              </div>

              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-2">
                <div className="w-8 h-8 rounded-lg bg-cyan-500/10 text-cyan-400 flex items-center justify-center border border-cyan-500/20">
                  <BootstrapIcon name="activity" size={15} />
                </div>
                <h3 className="text-xs font-semibold text-white">2. Autonomous Exploration</h3>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  The agent launches a headless browser, interacts with links, clicks pages, exercises forms, and captures real XHR and fetch API transactions.
                </p>
              </div>

              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-2">
                <div className="w-8 h-8 rounded-lg bg-indigo-500/10 text-indigo-400 flex items-center justify-center border border-indigo-500/20">
                  <BootstrapIcon name="diagram-3" size={15} />
                </div>
                <h3 className="text-xs font-semibold text-white">3. OpenAPI Generation</h3>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Captured traffic is automatically compiled into an OpenAPI 3.1 contract. You download the YAML/JSON specification to import into Postman, Swagger, or SDK generators.
                </p>
              </div>
            </div>
          </section>

          {/* Section 2: Installation */}
          <section id="installation" className="scroll-mt-28 space-y-4">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-500/10 border border-cyan-500/20 text-cyan-400 text-xs font-mono">
              <BootstrapIcon name="terminal" size={13} />
              <span>STEP 1</span>
            </div>
            <h2 className="text-2xl font-bold text-white tracking-tight">Install the Agent CLI</h2>
            <p className="text-sm text-zinc-400 leading-relaxed">
              To connect your computer to your Luxray workspace and execute crawls, install the <code className="text-emerald-400 font-mono">@luxray/agent-cli</code> package.
            </p>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950/50 p-4 text-xs font-mono text-zinc-300 space-y-1.5">
              <div className="text-zinc-500 uppercase text-[10px]">Prerequisite:</div>
              <div>Node.js version <span className="text-emerald-400 font-semibold">18.0.0 or higher</span> installed on your system.</div>
            </div>

            {/* Install Tabs */}
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950/60 p-5 space-y-4">
              <div className="flex items-center gap-2 border-b border-zinc-800 pb-3">
                <button
                  type="button"
                  onClick={() => setActiveInstallTab("npm")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-colors cursor-pointer ${
                    activeInstallTab === "npm"
                      ? "bg-emerald-500/20 text-emerald-300 font-medium border border-emerald-500/30"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  npm
                </button>
                <button
                  type="button"
                  onClick={() => setActiveInstallTab("pnpm")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-colors cursor-pointer ${
                    activeInstallTab === "pnpm"
                      ? "bg-emerald-500/20 text-emerald-300 font-medium border border-emerald-500/30"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  pnpm
                </button>
                <button
                  type="button"
                  onClick={() => setActiveInstallTab("npx")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-colors cursor-pointer ${
                    activeInstallTab === "npx"
                      ? "bg-emerald-500/20 text-emerald-300 font-medium border border-emerald-500/30"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  npx (No install needed)
                </button>
              </div>

              {activeInstallTab === "npm" && (
                <div className="space-y-2">
                  <p className="text-xs text-zinc-400">Install globally so `luxray-agent` is available in your shell:</p>
                  <CodeBlock code="npm install -g @luxray/agent-cli" />
                </div>
              )}

              {activeInstallTab === "pnpm" && (
                <div className="space-y-2">
                  <p className="text-xs text-zinc-400">Install globally via pnpm:</p>
                  <CodeBlock code="pnpm add -g @luxray/agent-cli" />
                </div>
              )}

              {activeInstallTab === "npx" && (
                <div className="space-y-2">
                  <p className="text-xs text-zinc-400">Run directly without installing any global packages:</p>
                  <CodeBlock code="npx @luxray/agent-cli --help" />
                </div>
              )}

              <div className="pt-2 text-xs text-zinc-400">
                <span className="text-zinc-200 font-medium">Verify your install:</span>
                <CodeBlock code="luxray-agent --version" />
              </div>
            </div>
          </section>

          {/* Section 3: Connecting to Workspace */}
          <section id="connecting" className="scroll-mt-28 space-y-4">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-500/10 border border-cyan-500/20 text-cyan-400 text-xs font-mono">
              <BootstrapIcon name="laptop" size={13} />
              <span>STEP 2</span>
            </div>
            <h2 className="text-2xl font-bold text-white tracking-tight">Connect Agent to Workspace</h2>
            <p className="text-sm text-zinc-400 leading-relaxed">
              Every local agent node pairs securely with your Luxray workspace using an isolated device token. You can register your machine either directly from your terminal using your account credentials, or via the web dashboard.
            </p>

            <div className="space-y-6">
              {/* Method 1: Terminal Login & Self-Registration */}
              <div className="p-5 rounded-2xl border border-emerald-500/30 bg-emerald-950/10 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-emerald-300 flex items-center gap-2">
                    <BootstrapIcon name="terminal" size={15} className="text-emerald-400" />
                    <span>Method A: Direct Terminal Login (Recommended)</span>
                  </h3>
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                    Fastest
                  </span>
                </div>
                <p className="text-xs text-zinc-300 leading-relaxed">
                  Log in directly through the CLI using the <strong className="text-white">exact same email and password</strong> you used to sign up on the Luxray website. The CLI authenticates you, auto-detects your workspace, generates your agent device credentials, and saves them locally:
                </p>
                <CodeBlock code="npx luxray-agent register" />
                
                <p className="text-xs text-zinc-400">
                  The CLI will prompt for your website credentials:
                </p>
                <div className="p-3.5 rounded-xl bg-zinc-950/90 border border-zinc-800 text-xs font-mono text-zinc-400 space-y-1">
                  <div>Luxray account email: <span className="text-zinc-200">you@example.com</span></div>
                  <div>Luxray account password: <span className="text-zinc-500">[hidden]</span></div>
                  <div className="text-emerald-400 pt-1">Authenticating as you@example.com...</div>
                  <div className="text-emerald-400">Authenticated as you@example.com.</div>
                  <div className="text-zinc-300 pt-1">Registering agent "MacBook-Pro" with workspace ws_22ac...</div>
                  <div className="text-emerald-300 pt-1 font-semibold">Agent successfully registered!</div>
                  <div className="text-zinc-500 text-[11px]">Credentials saved to ~/.luxray/credentials.json</div>
                </div>

                <div className="pt-1">
                  <p className="text-xs text-zinc-400">
                    Optional flags if you want to specify parameters upfront:
                  </p>
                  <CodeBlock
                    code={`# Pass email upfront and custom device name
npx luxray-agent register --email you@example.com --name "Work-MacBook"

# If your account belongs to multiple workspaces:
npx luxray-agent register --workspace ws_22ac4396-1a42-474c-a040-ca9df3926a3f`}
                  />
                </div>
              </div>

              {/* Method 2: Dashboard Token Generation */}
              <div className="p-5 rounded-2xl border border-zinc-800 bg-zinc-950/60 space-y-3">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <BootstrapIcon name="laptop" size={15} className="text-cyan-400" />
                  <span>Method B: Token Generation from Web Dashboard</span>
                </h3>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  If you prefer to generate credentials in your browser without entering your password into the terminal:
                </p>
                <ol className="list-decimal list-inside text-xs text-zinc-400 space-y-1.5 pl-2">
                  <li>
                    On the Luxray homepage, scroll to <strong className="text-white">Registered Exploration Agents</strong>.
                  </li>
                  <li>
                    Click <strong className="text-emerald-400">Connect New Agent</strong>, enter a device label (e.g. "Dev Server"), and click Generate.
                  </li>
                  <li>
                    Copy the launch command from the green banner and run it on your machine:
                  </li>
                </ol>
                <CodeBlock
                  code={`echo "<your-token>" | npx luxray-agent login \\
  --agent-id agt_01h8... \\
  --workspace ws_... \\
  --token-stdin`}
                />
              </div>

              {/* Step: Starting daemon */}
              <div className="p-5 rounded-2xl border border-zinc-800 bg-zinc-950/60 space-y-3">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <BootstrapIcon name="play-fill" size={15} className="text-emerald-400" />
                  <span>Start the Agent Listener</span>
                </h3>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Once registered via either method above, start the agent daemon to listen for dashboard exploration tasks:
                </p>
                <CodeBlock code="npx luxray-agent start" />
                <p className="text-xs text-zinc-400">
                  Your agent will immediately appear with a green <strong className="text-emerald-400">Connected</strong> badge and live ping indicator in your web dashboard.
                </p>
              </div>
            </div>
          </section>

          {/* Section 4: Running Crawls */}
          <section id="running-crawls" className="scroll-mt-28 space-y-4">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-500/10 border border-cyan-500/20 text-cyan-400 text-xs font-mono">
              <BootstrapIcon name="activity" size={13} />
              <span>STEP 3</span>
            </div>
            <h2 className="text-2xl font-bold text-white tracking-tight">Exploring APIs &amp; Websites</h2>
            <p className="text-sm text-zinc-400 leading-relaxed">
              You can crawl targets either by creating a task in the dashboard or directly from your terminal with the <code className="text-emerald-400 font-mono">explore</code> command.
            </p>

            <div className="space-y-3">
              <h3 className="text-sm font-semibold text-white">Direct Terminal Crawl</h3>
              <p className="text-xs text-zinc-400">
                The fastest way to reverse-engineer an API or web app without touching the dashboard:
              </p>
              <CodeBlock code="npx luxray-agent explore https://api.github.com/ --max-pages 25 --max-depth 2" />
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 overflow-hidden mt-4">
              <div className="px-4 py-2.5 border-b border-zinc-800 bg-zinc-900/40 text-xs font-mono font-semibold text-zinc-300">
                Essential Exploration Flags
              </div>
              <div className="overflow-x-auto text-xs font-mono">
                <table className="w-full text-left">
                  <thead className="border-b border-zinc-800/80 bg-zinc-900/20 text-zinc-400 text-[10px] uppercase">
                    <tr>
                      <th className="py-2.5 px-4">Flag</th>
                      <th className="py-2.5 px-4">Default</th>
                      <th className="py-2.5 px-4">What it does</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900 text-zinc-300">
                    <tr>
                      <td className="py-2.5 px-4 text-emerald-400">--max-pages &lt;n&gt;</td>
                      <td className="py-2.5 px-4 text-zinc-500">25</td>
                      <td className="py-2.5 px-4">Caps how many pages the crawler will visit in this session.</td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-emerald-400">--max-depth &lt;n&gt;</td>
                      <td className="py-2.5 px-4 text-zinc-500">2</td>
                      <td className="py-2.5 px-4">Maximum link depth from the starting URL (1 to 10).</td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-emerald-400">--allowed-domains &lt;a,b&gt;</td>
                      <td className="py-2.5 px-4 text-zinc-500">start URL host</td>
                      <td className="py-2.5 px-4">Limits the crawler strictly to these hostnames.</td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-emerald-400">--headed</td>
                      <td className="py-2.5 px-4 text-zinc-500">off (headless)</td>
                      <td className="py-2.5 px-4">Opens a visible browser window so you can watch the crawl live.</td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-emerald-400">--out &lt;dir&gt;</td>
                      <td className="py-2.5 px-4 text-zinc-500">~/.luxray/runs</td>
                      <td className="py-2.5 px-4">Local folder where crawl logs, page data, and OpenAPI files are saved.</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          {/* Section 5: Authentication */}
          <section id="authentication" className="scroll-mt-28 space-y-4">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs font-mono">
              <BootstrapIcon name="shield-check" size={13} />
              <span>STEP 4</span>
            </div>
            <h2 className="text-2xl font-bold text-white tracking-tight">Authenticated &amp; Private Crawls</h2>
            <p className="text-sm text-zinc-400 leading-relaxed">
              Luxray is built for real production apps. You can crawl pages behind login screens, VPNs, and bearer token gates without exposing credentials to any cloud provider.
            </p>

            <div className="space-y-4">
              {/* Method 1 */}
              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-2">
                <h3 className="text-xs font-semibold text-white">Option A: Passing Custom Headers or API Keys</h3>
                <p className="text-xs text-zinc-400">
                  Inject an Authorization header on all requests made during the crawl:
                </p>
                <CodeBlock code='npx luxray-agent explore https://api.yourcompany.com --auth-header "Authorization: Bearer your_token_here"' />
              </div>

              {/* Method 2 */}
              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-2">
                <h3 className="text-xs font-semibold text-white">Option B: Interactive Sign-in with 2FA / SSO (Headed)</h3>
                <p className="text-xs text-zinc-400">
                  If the target app uses Google SSO, Okta, or Captchas, launch with <code className="text-emerald-400 font-mono">--headed</code> and save the session state:
                </p>
                <CodeBlock
                  code={`# 1. Sign in manually in the visible browser window:
npx luxray-agent explore https://app.yourcompany.com --headed --save-auth-state session.json

# 2. Reuse the saved cookies for future unattended crawls:
npx luxray-agent explore https://app.yourcompany.com --auth-state session.json`}
                />
              </div>

              {/* Method 3 */}
              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-2">
                <h3 className="text-xs font-semibold text-white">Option C: Automatic Form Login</h3>
                <p className="text-xs text-zinc-400">
                  Have the agent fill out standard username and password forms automatically:
                </p>
                <CodeBlock
                  code={`npx luxray-agent explore https://app.yourcompany.com/dashboard \\
  --login-url https://app.yourcompany.com/login \\
  --username admin@yourcompany.com \\
  --password-stdin < my-password.txt`}
                />
              </div>

              <div className="p-4 rounded-xl border border-amber-500/20 bg-amber-500/5 text-xs text-zinc-300 space-y-1">
                <div className="font-semibold text-amber-300">Privacy Guarantee:</div>
                <p className="text-zinc-400 leading-relaxed">
                  Your credentials and live session cookies are processed only by the local Chromium browser on your device. The remote dashboard receives only sanitized network telemetry with credentials stripped.
                </p>
              </div>
            </div>
          </section>

          {/* Section 6: OpenAPI Export */}
          <section id="openapi-export" className="scroll-mt-28 space-y-4">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 text-xs font-mono">
              <BootstrapIcon name="diagram-3" size={13} />
              <span>STEP 5</span>
            </div>
            <h2 className="text-2xl font-bold text-white tracking-tight">Exporting OpenAPI Specs</h2>
            <p className="text-sm text-zinc-400 leading-relaxed">
              As soon as a crawl completes, Luxray automatically synthesizes an OpenAPI specification from the observed HTTP transactions.
            </p>

            <div className="p-5 rounded-2xl border border-zinc-800 bg-zinc-950/60 space-y-3">
              <h3 className="text-sm font-semibold text-white">How to Download Your Spec:</h3>
              <ol className="list-decimal list-inside text-xs text-zinc-400 space-y-2 pl-2">
                <li>
                  Open the task from your dashboard or navigate to <code className="text-zinc-200 font-mono">/tasks/[taskId]</code>.
                </li>
                <li>
                  Look for the <strong className="text-white">OpenAPI Specification</strong> card.
                </li>
                <li>
                  Click <strong className="text-emerald-400">Download YAML</strong> or <strong className="text-emerald-400">Download JSON</strong>.
                </li>
                <li>
                  You can also click <strong className="text-zinc-200">Copy to Clipboard</strong> to paste the raw spec directly into Swagger Editor, Postman, or Insomnia.
                </li>
              </ol>
            </div>

            <div className="space-y-2 pt-2">
              <h3 className="text-xs font-semibold text-white">Local File Artifacts:</h3>
              <p className="text-xs text-zinc-400">
                The full specification and raw crawl telemetry are also saved locally on the machine that ran the agent at:
              </p>
              <CodeBlock code="~/.luxray/runs/<taskId>/openapi.yaml&#10;~/.luxray/runs/<taskId>/openapi.json&#10;~/.luxray/runs/<taskId>/pages.json&#10;~/.luxray/runs/<taskId>/transactions.json" language="text" />
            </div>
          </section>

          {/* Section 7: Managing Agents */}
          <section id="managing-agents" className="scroll-mt-28 space-y-4">
            <h2 className="text-2xl font-bold text-white tracking-tight">Managing Agent Devices</h2>
            <p className="text-sm text-zinc-400 leading-relaxed">
              You can view, inspect, and manage all your registered agents from the dashboard.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-2">
                <h3 className="text-xs font-semibold text-white">Rotating Credentials</h3>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  If you suspect a token was leaked or want to renew an agent's secret, open the agent's detail page and click <strong className="text-white">Rotate Credentials</strong>. A confirmation dialog will show the consequences, generate a new token, and give you the command to update your CLI.
                </p>
              </div>

              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-2">
                <h3 className="text-xs font-semibold text-white">Revoking Nodes</h3>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  To permanently disconnect an old or decommissioned computer, click <strong className="text-rose-400">Revoke Node</strong>. Active WebSocket connections are severed immediately and the device can never reconnect.
                </p>
              </div>
            </div>
          </section>

          {/* Section 8: FAQ */}
          <section id="faq" className="scroll-mt-28 space-y-4">
            <h2 className="text-2xl font-bold text-white tracking-tight">Frequently Asked Questions</h2>
            <div className="space-y-4 text-xs">
              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/50 space-y-1.5">
                <h3 className="font-semibold text-white text-sm">Can Luxray explore localhost APIs?</h3>
                <p className="text-zinc-400 leading-relaxed">
                  Yes! Because the agent runs locally on your machine, it has native access to <code className="text-emerald-400 font-mono">http://localhost:3000</code>, <code className="text-emerald-400 font-mono">http://127.0.0.1:8000</code>, or private staging environments inside your VPN without requiring public IP tunnels.
                </p>
              </div>

              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/50 space-y-1.5">
                <h3 className="font-semibold text-white text-sm">What happens if a site returns JSON instead of HTML?</h3>
                <p className="text-zinc-400 leading-relaxed">
                  Luxray natively supports API-first architectures. If an endpoint returns pure JSON instead of an HTML page, the crawler mines the JSON keys and values for resource URLs, queues nested links, and generates schemas for the data payloads.
                </p>
              </div>

              <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/50 space-y-1.5">
                <h3 className="font-semibold text-white text-sm">Which OpenAPI versions are supported?</h3>
                <p className="text-zinc-400 leading-relaxed">
                  By default, Luxray exports full <strong className="text-white">OpenAPI 3.1.0</strong> specifications with JSON Schema 2020-12 compliance, nullable union types, and relational link graphs.
                </p>
              </div>
            </div>
          </section>

          {/* Bottom Card */}
          <div className="rounded-2xl border border-zinc-800 bg-zinc-950/40 p-6 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div>
              <h4 className="text-sm font-semibold text-white">Ready to explore your first API?</h4>
              <p className="text-xs text-zinc-400 mt-0.5">
                Go to the dashboard, connect your agent, and generate your OpenAPI spec in minutes.
              </p>
            </div>
            <Link
              href="/"
              className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-medium text-xs font-mono transition-colors cursor-pointer shrink-0"
            >
              Go to Dashboard
            </Link>
          </div>
        </main>
      </div>
    </div>
  );
}
