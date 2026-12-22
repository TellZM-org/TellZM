# syntax=docker/dockerfile:1
# The web of a self-hosted installation (spec 081 T082): one image for every address. Built from the published source:
#   docker build -f docker/web.Dockerfile --build-arg TELLZM_VERSION=1.2.3 -t tellzm-web:1.2.3 .
FROM node:20.20.2-bookworm-slim AS base
WORKDIR /app

FROM base AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl
COPY . .
# The browser reaches the API under the address of the web; the proxy in front sends it on.
ENV NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_API_URL=/api NEXT_PUBLIC_SOCKET_URL=/ NEXT_PUBLIC_REALTIME_ENABLED=true NEXT_STANDALONE=1
RUN npm ci --no-audit --no-fund \
 && npx prisma generate --schema packages/db/prisma/schema.prisma \
 && npm run build --workspace=packages/shared-types --workspace=packages/page-doc --workspace=packages/db --workspace=apps/web

FROM base
ARG TELLZM_VERSION=dev
LABEL org.opencontainers.image.title="TellZM web" \
      org.opencontainers.image.version=$TELLZM_VERSION \
      org.opencontainers.image.source="https://github.com/TellZM-org/TellZM" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
COPY --from=build /app/apps/web/.next/standalone /app
COPY --from=build /app/apps/web/.next/static /app/apps/web/.next/static
COPY --from=build /app/apps/web/public /app/apps/web/public
COPY --from=build /app/LICENSE /app/THIRD_PARTY_LICENSES.md /app/
# Docker sets HOSTNAME to the name of the container, and the server would listen only there.
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 TELLZM_VERSION=$TELLZM_VERSION HOSTNAME=0.0.0.0 PORT=3000
# Next keeps its image cache here.
RUN mkdir -p apps/web/.next/cache && chown node:node apps/web/.next/cache
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=4 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/runtime-config.js').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "apps/web/server.js"]
