# syntax=docker/dockerfile:1

# ── base: plain Alpine Node ───────────────────────────────────────────────────
FROM node:22-alpine AS base
WORKDIR /app

# ── deps-prod: production dependencies only (pg — no native modules) ──────────
FROM base AS deps-prod
COPY package*.json ./
RUN npm ci --omit=dev

# ── deps-all: all deps including devDependencies (better-sqlite3 needs tools) ─
FROM base AS deps-all
RUN apk add --no-cache python3 make g++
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

# ── prod: API-only runtime image (nginx serves static files) ──────────────────
FROM node:22-alpine AS prod
WORKDIR /app
COPY --from=deps-prod /app/node_modules ./node_modules
COPY src ./src
COPY package*.json ./
ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://localhost:3000/api/health || exit 1
CMD ["node", "src/server.js"]

# ── nginx-prod: serve static files + proxy /api/* to the app ─────────────────
FROM nginx:1.27-alpine AS nginx-prod
COPY nginx/nginx.conf /etc/nginx/nginx.conf
COPY --from=builder /app/public /usr/share/nginx/html
EXPOSE 80
