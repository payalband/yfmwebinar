# Pinned by digest for reproducible builds; Dependabot (.github/dependabot.yml) proposes updates.
FROM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json LICENSE ./
# The server runs with plain `node`, so npm and corepack go once installed: less to patch in the image.
# typescript stays after --omit=dev only because it's also an optional peer of i18next; nothing runs it.
RUN npm ci --omit=dev && npm cache clean --force \
    && rm -rf node_modules/typescript node_modules/@typescript \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
        /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

COPY src ./src
COPY shared ./shared
COPY public ./public
# Uploaded in-browser recordings (mounted to ./recordings by docker-compose.yml) and scheduled meetings data.
RUN mkdir -p recordings data && chown node:node recordings data

USER node
EXPOSE 3030

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -qO- http://127.0.0.1:${PORT:-3030}/healthz || exit 1

CMD ["node", "src/server.ts"]
