# syntax=docker/dockerfile:1

# Luxray API container.
#
# The API lives in a pnpm workspace and imports @luxray/shared and
# @luxray/streaming, so the build context must be the repository root:
#
#   docker build -t luxray-api .
#
# On Koyeb: leave the Work directory at the repository root (clear the
# /apps/api override) and point the Dockerfile location at this file.

ARG NODE_VERSION=24-alpine

FROM node:${NODE_VERSION} AS base
ENV CI=true
RUN npm install --global pnpm@10.15.1
WORKDIR /app

# Install only the API and its workspace dependencies. Copying the manifests
# first keeps this layer cached until a package.json or the lockfile changes.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/streaming/package.json packages/streaming/package.json
RUN pnpm install --frozen-lockfile --filter "@luxray/api..."

# Build shared -> streaming -> api in dependency order.
FROM deps AS build
# ca.pem is the broker CA already used by the agent (Aiven); the API
# auto-detects it at startup. Override with KAFKA_SSL_CA for another broker.
COPY tsconfig.base.json ca.pem ./
COPY packages/shared packages/shared
COPY packages/streaming packages/streaming
COPY apps/api apps/api
RUN pnpm --filter "@luxray/api..." run build

# Drop the toolchain (Nest CLI, TypeScript, Jest) from the runtime tree. The
# compiled output and the production dependencies stay in place.
FROM build AS production
RUN pnpm install --frozen-lockfile --prod --filter "@luxray/api..." --ignore-scripts

FROM node:${NODE_VERSION} AS runtime
ARG NODE_VERSION
ENV NODE_ENV=production
WORKDIR /app

COPY --from=production --chown=node:node /app /app

USER node

# 4000: HTTP API (Koyeb route "/", health check "/")
# 4001: agent WebSocket gateway (Koyeb route "/v1/agent/socket", TCP health check)
EXPOSE 4000 4001

CMD ["node", "apps/api/dist/main.js"]
