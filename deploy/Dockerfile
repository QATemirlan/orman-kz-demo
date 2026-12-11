FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production PORT=3000

COPY --chown=node:node package.json package-lock.json server.js index.html ./
COPY --chown=node:node demo/index.html ./demo/index.html
COPY --chown=node:node assets/dendro/ ./assets/dendro/

RUN node --check server.js
USER node
EXPOSE 3000
CMD ["node", "server.js"]
