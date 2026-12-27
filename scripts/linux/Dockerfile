# A disposable developer machine for scripts/linux-check.sh: Ubuntu with its own Docker daemon and a
# non-root user. The Node.js version is the one in .node-version.
FROM node:26.13.1-bookworm-slim AS node

FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends \
  ca-certificates curl git libatomic1 openssl procps uuid-runtime docker.io docker-compose-v2 docker-buildx \
  && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local /usr/local
RUN useradd --create-home --shell /bin/bash --groups docker developer
