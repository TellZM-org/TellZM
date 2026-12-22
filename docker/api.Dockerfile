# syntax=docker/dockerfile:1
# The API of a self-hosted installation (spec 081 T081). Built from the published source:
#   docker build -f docker/api.Dockerfile --build-arg TELLZM_VERSION=1.2.3 -t tellzm-api:1.2.3 .
FROM node:20.20.2-bookworm-slim AS base
# Prisma loads the system's libssl.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS build
SHELL ["/bin/bash", "-ec"]
COPY . .
RUN npm ci --no-audit --no-fund \
 && npx prisma generate --schema packages/db/prisma/schema.prisma \
 && npm run build --workspace=packages/shared-types --workspace=packages/page-doc --workspace=packages/db --workspace=apps/api
# Again, with only what the program needs to run, and everything it needs in one folder.
RUN shopt -s nullglob && rm -rf node_modules apps/*/node_modules packages/*/node_modules \
 && npm ci --no-audit --no-fund --omit=dev --workspace=apps/api --workspace=packages/db \
      --workspace=packages/shared-types --workspace=packages/page-doc \
 && npx prisma generate --schema packages/db/prisma/schema.prisma \
 && find apps/api/dist packages/*/dist -name __tests__ -prune -exec rm -rf {} + \
 && find node_modules apps/*/node_modules packages/*/node_modules apps/api/dist packages/*/dist -type f \
      \( -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.map' \) -delete \
 && for f in node_modules package.json apps/api/node_modules apps/api/package.json apps/api/dist apps/api/data \
      data/templates packages/db/prisma packages/{db,shared-types,page-doc}/{package.json,dist,node_modules}; do \
      if [ -e "$f" ]; then mkdir -p "/out/$(dirname "$f")" && cp -a "$f" "/out/$f"; fi; done

FROM base
ARG TELLZM_VERSION=dev
LABEL org.opencontainers.image.title="TellZM API" \
      org.opencontainers.image.version=$TELLZM_VERSION \
      org.opencontainers.image.source="https://github.com/TellZM-org/TellZM" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
COPY --from=build /out /app
COPY --from=build /app/LICENSE /app/THIRD_PARTY_LICENSES.md /app/
RUN printf '#!/bin/sh\nexec node /app/apps/api/dist/cli/tellzm.js "$@"\n' > /usr/local/bin/tellzm \
 && chmod 755 /usr/local/bin/tellzm \
 && mkdir -p /data/uploads /data/thumbnails && chown -R node:node /data
# Prisma's command asks its maker for news unless told not to.
ENV CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1
ENV NODE_ENV=production TELLZM_VERSION=$TELLZM_VERSION LOCAL_UPLOAD_DIR=/data/uploads THUMBNAIL_DIR=/data/thumbnails
WORKDIR /app/apps/api
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=4 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4000/health/ready').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Not through npm, which does not pass on the signal to stop.
CMD ["node", "--import", "./dist/lib/instrument.js", "dist/start.js"]
