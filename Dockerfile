# Stage 1: Build the GUI, the backend and the shared workspace packages
FROM node:20-alpine AS build

# Install the exact pnpm version used by the monorepo
RUN npm install -g pnpm@8.15.0

WORKDIR /app

# Copy workspace configuration
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json ./

# Copy all apps and shared workspace packages
COPY apps ./apps
COPY packages ./packages

# Install dependencies for all workspaces
RUN pnpm install --frozen-lockfile

# Build all apps with Turborepo (GUI + Backend + packages)
# Enable remote control for Docker builds (WebSocket URL is derived from the
# browser location, so it goes through nginx on the same origin).
ENV NODE_OPTIONS="--max-old-space-size=4096"
ENV VITE_REMOTE_CONTROL_ENABLED=true
RUN pnpm build

# Produce a self-contained backend bundle (dist + prod node_modules with
# workspace deps materialized) — plain `pnpm install --prod` cannot resolve
# `workspace:*` outside the workspace.
RUN pnpm deploy --filter=backend --prod /prod/backend

# Stage 2: Production image with nginx + Node
FROM node:20-alpine

LABEL org.opencontainers.image.source=https://github.com/diiblo/drawdb-MCP
LABEL org.opencontainers.image.description="DrawDB - database schema editor and SQL generator with multi-agent MCP server"
LABEL org.opencontainers.image.licenses=AGPL-3.0

# nginx serves the built GUI and proxies /mcp, /health and /remote-control.
# dumb-init forwards signals to nginx and the backend. No pnpm needed: the
# backend arrives pre-installed via `pnpm deploy`.
RUN apk add --no-cache nginx dumb-init

# Run as an unprivileged user
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001

WORKDIR /app

# Self-contained backend produced by `pnpm deploy` in the build stage
COPY --from=build /prod/backend ./

# Built GUI served by nginx
COPY --from=build /app/apps/gui/dist /usr/share/nginx/html

# nginx site configuration and startup script
COPY docker/nginx.conf /etc/nginx/http.d/default.conf
COPY docker/start.sh /app/start.sh
RUN chmod +x /app/start.sh && \
    chown -R nodejs:nodejs /app /usr/share/nginx/html /var/lib/nginx /var/log/nginx /run/nginx

ENV NODE_ENV=production

USER nodejs

# Documentation only — publish ports with `docker run -p` or compose
EXPOSE 80 3000

ENTRYPOINT ["dumb-init", "--"]
CMD ["sh", "/app/start.sh"]
