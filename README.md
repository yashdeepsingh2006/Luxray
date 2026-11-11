# Luxray

Luxray is a developer-focused API intelligence and reverse-engineering platform designed to transform browser network traffic into structured API intelligence.

## Workspace Topology

The repository is organized as a `pnpm` monorepo:

```text
luxray/
├── apps/
│   ├── capture-worker/    # Independent headless browser traffic capture engine (Playwright + CDP)
│   ├── api/               # NestJS API application (future roadmap)
│   └── web/               # Next.js web dashboard (future roadmap)
├── packages/
│   └── shared/            # Shared domain contracts, types, and data models
├── docs/                  # Architecture specifications and documentation
├── package.json           # Root workspace scripts and tooling
├── pnpm-workspace.yaml    # Workspace package definitions
├── tsconfig.base.json     # Shared base TypeScript configuration
├── tsconfig.json          # Root TypeScript references
└── README.md
```

## Getting Started

### Prerequisites

- Node.js >= 22.0.0
- pnpm >= 10.0.0

### Installation

Install dependencies across all workspace packages:

```bash
pnpm install
```

Install Playwright Chromium browser binaries:

```bash
pnpm --filter @luxray/capture-worker run install:browsers
```

### Building

Build all packages:

```bash
pnpm run build
```

### Running the Capture Worker

Run the capture worker smoke test:

```bash
pnpm --filter @luxray/capture-worker start
```

