FROM node:24-bookworm-slim

WORKDIR /app
COPY backend/package.json backend/package-lock.json ./backend/
RUN npm --prefix backend ci --no-audit --no-fund && npm cache clean --force
COPY backend/database backend/database/
COPY backend/migrations backend/migrations/
COPY backend/scripts backend/scripts/
COPY backend/src backend/src/
COPY server.js index.html ./
COPY demo/index.html demo/
COPY assets/dendro assets/dendro/
COPY staging/preview.mjs staging/
COPY staging/vps/*.mjs staging/vps/

USER 10001:10001
CMD ["node", "staging/preview.mjs", "--vps"]
