# syntax=docker/dockerfile:1

# Multi-stage build for the NestJS backend (COLLR-683).
# Build context: backend/ (see .dockerignore). Node version aligned with engines in package.json.

ARG NODE_VERSION=24.18.0

# ---------------------------------------------------------------------------
# Stage 1 — dependencies (dev included, needed to compile TypeScript)
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS deps

WORKDIR /app

# Prisma schema + config are needed before `npm ci`: its postinstall runs `prisma generate`.
# tsconfig.json must be there too: Prisma picks the generated client's module format (CJS/ESM,
# .js/.ts imports) from it. Without it the client is generated as ESM and fails to load at runtime.
COPY package.json package-lock.json ./
COPY tsconfig.json prisma.config.ts ./
COPY prisma ./prisma

RUN npm ci

# ---------------------------------------------------------------------------
# Stage 2 — build (TypeScript compilation via nest build)
# ---------------------------------------------------------------------------
FROM deps AS build

COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src

RUN npm run build

# ---------------------------------------------------------------------------
# Stage 2b — tools: migrations and seed (COLLR-921)
# Built on top of `build` because the seed needs prisma/, the sources and ts-node
# (a devDependency), none of which are in the runtime image.
# Placed before `runtime` so that `docker build` (no --target) still produces the runtime image.
#
#   docker build --target tools -t collectionr-backend-tools:dev backend/
#   docker run --rm -e DATABASE_URL=... collectionr-backend-tools:dev                      # migrate deploy (default)
#   docker run --rm -e DATABASE_URL=... collectionr-backend-tools:dev npm run prisma:seed  # seed
#
# SEED_DEMO_DATA=true|false controls the demo accounts (see backend/README.md).
# ---------------------------------------------------------------------------
FROM build AS tools

# bookworm-slim ships without openssl: Prisma cannot detect the libssl version and warns on every run.
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*

# With openssl present Prisma targets debian-openssl-3.0.x, whose engine is not in node_modules yet.
# Fetch it now (as root) so the non-root user never needs to download or write anything at run time.
RUN npx prisma --version

# Files are root-owned and world-readable; the tools only read them, so no chown of node_modules is needed.
USER node

CMD ["npx", "prisma", "migrate", "deploy"]

# ---------------------------------------------------------------------------
# Stage 3 — production dependencies only
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS prod-deps

WORKDIR /app

COPY package.json package-lock.json ./

# --ignore-scripts: the Prisma client is already generated and compiled in the build stage (dist/generated).
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# ---------------------------------------------------------------------------
# Stage 4 — runtime image (no toolchain, no sources, non-root)
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PORT=3000

WORKDIR /app

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/dist ./dist

USER node

EXPOSE 3000

CMD ["node", "dist/main.js"]
