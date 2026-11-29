FROM node:22-bookworm-slim AS build

ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}
WORKDIR /app
ARG BUILD_NODE_OPTIONS=--max-old-space-size=768

RUN corepack enable
COPY package.json pnpm-lock.yaml ./
COPY patches ./patches
RUN NODE_OPTIONS="$BUILD_NODE_OPTIONS" pnpm install --frozen-lockfile

ARG BUILD_ID=not-injected
ARG BUILD_TIME=not-injected
ENV BUILD_ID=${BUILD_ID}
ENV BUILD_TIME=${BUILD_TIME}

COPY . .
RUN NODE_OPTIONS="$BUILD_NODE_OPTIONS" pnpm build
RUN CI=true pnpm install --offline --prod --frozen-lockfile --ignore-scripts

FROM node:22-bookworm-slim AS runtime
LABEL org.flow-ai-engine.worker-layout="split"

ARG BUILD_ID=not-injected
ARG BUILD_TIME=not-injected
ENV NODE_ENV=production
ENV PORT=3000
ENV BUILD_ID=${BUILD_ID}
ENV BUILD_TIME=${BUILD_TIME}
WORKDIR /app

COPY --from=build /app/package.json ./package.json
COPY --from=build /app/LICENSE ./LICENSE
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/drizzle.config.ts ./drizzle.config.ts
COPY --from=build /app/scripts/migrate-db.mjs ./scripts/migrate-db.mjs
COPY --from=build /app/scripts/remote-deployment-acceptance.mjs ./scripts/remote-deployment-acceptance.mjs
COPY --from=build /app/scripts/acceptance-target.cjs /app/scripts/router-acceptance-safety.mjs /app/scripts/data-connector-acceptance.mjs /app/scripts/durable-subflow-acceptance.mjs /app/scripts/directory-import-acceptance.mjs /app/scripts/assistant-job-acceptance.mjs ./scripts/

RUN install -d -o node -g node /var/lib/flow-ai/artifacts
USER node
EXPOSE 3000

CMD ["node", "dist/index.js"]
