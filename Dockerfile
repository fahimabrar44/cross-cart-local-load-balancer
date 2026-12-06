# syntax=docker/dockerfile:1.7

############################
# 1. Build the Node gateway
############################
FROM node:24-alpine AS server-build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY tsconfig.json ./
COPY src ./src
RUN npm run build:server

############################
# 2. Build the React admin UI
############################
FROM node:24-alpine AS admin-build
WORKDIR /app/admin

COPY admin/package.json admin/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY admin/ ./
RUN npm run build

############################
# 3. Production dependencies only
############################
FROM node:24-alpine AS production-deps
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

############################
# 4. Runtime image
############################
FROM node:24-alpine AS runner

RUN apk add --no-cache dumb-init su-exec

ENV NODE_ENV=production \
    PORT=10000 \
    ADMIN_UI_DIR=/app/admin/dist \
    STATE_FILE=/app/data/gateway-state.json

WORKDIR /app

COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=server-build /app/dist ./dist
COPY --from=admin-build /app/admin/dist ./admin/dist
COPY package.json ./
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN chmod 755 /usr/local/bin/docker-entrypoint.sh \
    && mkdir -p /app/data \
    && chown -R node:node /app /usr/local/bin/docker-entrypoint.sh

# The app process runs as the unprivileged `node` user. The entrypoint keeps
# root only long enough to fix ownership of a freshly mounted Render disk,
# then execs the command via su-exec (see docker-entrypoint.sh).
EXPOSE 10000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||10000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

STOPSIGNAL SIGTERM
ENTRYPOINT ["dumb-init", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "dist/server.js"]
