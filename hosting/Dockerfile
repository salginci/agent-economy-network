# Service images for AEN. Build context: the repository root.
# Targets: registry (API, worker and migrations), market, personal, issuer.
# The services run from TypeScript sources with tsx, the same way their start scripts do.
FROM node:26.13.1-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS base
ENV NODE_ENV=production
WORKDIR /app

FROM base AS manifests
COPY package.json package-lock.json .npmrc ./
COPY services/registry/package.json services/registry/
COPY services/agents/package.json services/agents/

FROM manifests AS registry-deps
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund --workspace @aen/registry \
  && npm cache clean --force

FROM manifests AS agents-deps
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund --workspace @aen/agents \
  && npm cache clean --force

# --- Registry ---------------------------------------------------------------------------------
FROM base AS registry
COPY --from=registry-deps /app ./
COPY services/registry/src services/registry/src
COPY services/registry/db services/registry/db
USER node
WORKDIR /app/services/registry
EXPOSE 8080
CMD ["node", "--import", "tsx", "src/main.ts"]

# --- Agents -----------------------------------------------------------------------------------
# Each process reads its own configuration file, mounted at /config (D-043).
FROM base AS agent-base
COPY --from=agents-deps /app ./
COPY services/registry/src services/registry/src
COPY services/agents/src services/agents/src
RUN mkdir /data && chown node:node /data
USER node
WORKDIR /app/services/agents

FROM agent-base AS market
EXPOSE 8081
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8081/.well-known/agent-card.json').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--import", "tsx", "src/market/main.ts", "--config", "/config/market.env"]

FROM agent-base AS personal
EXPOSE 8082
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8082/.well-known/agent-card.json').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--import", "tsx", "src/personal/main.ts", "--config", "/config/personal.env"]

FROM agent-base AS issuer
EXPOSE 8090
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8090/.well-known/jwks.json').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--import", "tsx", "src/issuer/main.ts", "--config", "/config/issuer.env"]
