# Cozy Shelves on your own server: the browser version, your books folder, one memory for every device (README, "Self-hosted").
# The first stage builds the page, the second one holds the page, the small server and nothing from npm.
FROM node:24-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
# (without the install scripts: Electron and the desktop's language models are not needed for the page)
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build:web

FROM node:24-alpine
LABEL org.opencontainers.image.title="Cozy Shelves" org.opencontainers.image.licenses="AGPL-3.0-or-later"
WORKDIR /app
COPY --from=build /src/dist/web dist/web
COPY --from=build /src/server server
COPY --from=build /src/electron/library electron/library
COPY --from=build /src/electron/catalog/xml.js electron/catalog/xml.js
COPY LICENSE THIRD_PARTY_NOTICES.md ./
RUN mkdir -p /data /books && chown node:node /data
ENV NODE_ENV=production NODE_NO_WARNINGS=1 COZY_HOST=0.0.0.0 COZY_PORT=8099 COZY_DATA=/data COZY_BOOKS=/books
USER node
VOLUME /data
EXPOSE 8099
HEALTHCHECK --interval=60s --timeout=5s --start-period=5s CMD wget -q -O /dev/null http://127.0.0.1:8099/api/health || exit 1
CMD ["node", "server/index.js"]
