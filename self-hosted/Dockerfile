# Build from the root of the repository (docker-compose.yml does)
FROM --platform=${BUILDPLATFORM} node:24@sha256:8530f76a96d88820d288761f022e318970dda93d01536919fbc16076b7983e63 AS build

WORKDIR /opt/node_app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store \
    --package-import-method copy --config.fetch-timeout=600000
RUN VITE_APP_SELF_HOSTED=true pnpm build:app:docker

FROM node:24-alpine

ENV NODE_ENV=production HOST=0.0.0.0 PORT=3010 DATA_DIR=/data APP_DIR=/srv/app
RUN mkdir /data && chown node:node /data
COPY --from=build /opt/node_app/excalidraw-app/build /srv/app
COPY self-hosted/server /srv/server

USER node
VOLUME /data
EXPOSE 3010
HEALTHCHECK CMD wget -q -O /dev/null http://127.0.0.1:3010/api/health || exit 1
CMD ["node", "--no-warnings", "/srv/server/main.mjs"]
