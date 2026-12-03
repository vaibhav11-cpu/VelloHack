FROM node:22-alpine AS builder
WORKDIR /app

# Native build tools for better-sqlite3
RUN apk add --no-cache python3 make g++

COPY package.json package-lock.json* ./
COPY packages/shared/package.json packages/shared/
COPY server/package.json server/
COPY web/package.json web/

RUN npm ci --workspace=@vinxa/shared --workspace=@vinxa/server --include-workspace-root

COPY packages/shared packages/shared
COPY server server

RUN npm run build --workspace=@vinxa/shared && npm run build --workspace=@vinxa/server

FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3001
ENV DATABASE_PATH=/data/vinxa.db

RUN mkdir -p /data

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared/package.json ./packages/shared/
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/server/package.json ./server/
COPY --from=builder /app/server/dist ./server/dist

# Copy SQL schema files needed at runtime
COPY --from=builder /app/server/src/db/migrations ./server/dist/db/migrations

EXPOSE 3001
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3001/health || exit 1

CMD ["node", "server/dist/index.js"]
