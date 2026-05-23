# syntax=docker/dockerfile:1

# ── base: Alpine + native build tools (needed by better-sqlite3) ──────────────
FROM node:22-alpine AS base
RUN apk add --no-cache python3 make g++
WORKDIR /app

# ── deps-prod: production dependencies only ───────────────────────────────────
FROM base AS deps-prod
COPY package*.json ./
RUN npm ci --omit=dev

# ── deps-all: all dependencies (prod + dev) ───────────────────────────────────
FROM base AS deps-all
COPY package*.json ./
RUN npm ci

# ── builder: compile client TypeScript → public/js/player.js ─────────────────
FROM deps-all AS builder
COPY . .
RUN npm run build:client

# ── dev: hot-reload image — mount ./src and ./public from the host ────────────
FROM deps-all AS dev
COPY . .
ENV NODE_ENV=development
ENV PORT=3000
EXPOSE 3000
CMD ["npm", "run", "dev"]

# ── prod: minimal runtime image ───────────────────────────────────────────────
FROM node:22-alpine AS prod
WORKDIR /app

# Copy pre-compiled prod node_modules (includes native better_sqlite3.node)
COPY --from=deps-prod /app/node_modules ./node_modules
# Copy pre-built browser bundle
COPY --from=builder  /app/public        ./public
# Copy server source (no build step needed at runtime)
COPY src ./src
COPY package*.json ./

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://localhost:3000/api/health || exit 1

CMD ["node", "src/server.js"]
