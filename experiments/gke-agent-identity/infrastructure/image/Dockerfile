# NOT YET BUILT. Build context is experiments/gke-agent-identity. No credentials or keys are copied.
FROM node:26.13.1-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY aen-gke.mjs probe.mjs runner.mjs spike.test.mjs probe.test.mjs ./
USER 1000:1000
CMD ["node", "runner.mjs"]
