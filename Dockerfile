# Build JavaScript on the native build host, never under QEMU.
FROM --platform=$BUILDPLATFORM oven/bun:1.5.0 AS build
WORKDIR /usr/src/app
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --ignore-scripts
COPY . .
RUN mkdir -p skills
RUN bun run build

# Cross-install target bindings while the security scanner runs natively.
FROM --platform=$BUILDPLATFORM oven/bun:1.5.0 AS deps
WORKDIR /usr/src/app
COPY package.json bun.lock bunfig.toml ./
COPY --from=build /usr/src/app/node_modules/@socketsecurity/bun-security-scanner ./node_modules/@socketsecurity/bun-security-scanner
ARG TARGETOS
ARG TARGETARCH
RUN case "$TARGETARCH" in \
      amd64) echo x64 ;; \
      arm64) echo arm64 ;; \
      *) echo "Unsupported TARGETARCH '$TARGETARCH': expected amd64 or arm64" >&2; exit 1 ;; \
    esac > .bun-cpu
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --production --omit=peer --frozen-lockfile --ignore-scripts \
      --os="$TARGETOS" --cpu="$(cat .bun-cpu)" --libc=glibc
COPY scripts/install-otel.ts ./scripts/
ARG OTEL_ENABLED=true
RUN --mount=type=cache,target=/root/.bun/install/cache \
    if [ "$OTEL_ENABLED" = "true" ]; then \
      bun scripts/install-otel.ts --os="$TARGETOS" --cpu="$(cat .bun-cpu)" --libc=glibc; \
    fi
RUN rm -rf node_modules/@socketsecurity/bun-security-scanner

# The runtime contains target dependencies and platform-independent JavaScript.
FROM oven/bun:1.5.0-slim AS production
WORKDIR /usr/src/app
ENV NODE_ENV=production
COPY package.json ./
COPY --from=deps /usr/src/app/node_modules ./node_modules
COPY --from=build /usr/src/app/dist ./dist
COPY --from=build /usr/src/app/skills ./skills
RUN mkdir -p /var/log/treasury-fiscaldata-mcp-server && chown -R bun:bun /var/log/treasury-fiscaldata-mcp-server
RUN mkdir -p /usr/src/app/.cache /usr/src/app/.mirror \
    && chown -R bun:bun /usr/src/app/.cache /usr/src/app/.mirror
USER bun
ARG PORT
ENV MCP_HTTP_PORT=${PORT:-3010}
ENV MCP_HTTP_HOST="0.0.0.0"
ENV MCP_TRANSPORT_TYPE="http"
ENV MCP_SESSION_MODE="stateless"
ENV MCP_LOG_LEVEL="info"
ENV LOGS_DIR="/var/log/treasury-fiscaldata-mcp-server"
EXPOSE ${MCP_HTTP_PORT}
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD bun -e "fetch('http://localhost:'+(process.env.MCP_HTTP_PORT??'3010')+'/healthz').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Keep release-specific arguments after RUN so a new revision reuses the cached layers.
ARG APP_VERSION
ARG BUILD_DATE
ARG VCS_REF
LABEL org.opencontainers.image.title="@cyanheads/treasury-fiscaldata-mcp-server"
LABEL org.opencontainers.image.description="MCP server for US Treasury Fiscal Data: national debt, interest rates, exchange rates, and federal revenue/spending."
LABEL org.opencontainers.image.licenses="Apache-2.0"
LABEL org.opencontainers.image.source="https://github.com/cyanheads/treasury-fiscaldata-mcp-server"
LABEL org.opencontainers.image.url="https://github.com/cyanheads/treasury-fiscaldata-mcp-server"
LABEL org.opencontainers.image.version="${APP_VERSION}"
LABEL org.opencontainers.image.created="${BUILD_DATE}"
LABEL org.opencontainers.image.revision="${VCS_REF}"
CMD ["bun", "run", "dist/index.js"]
