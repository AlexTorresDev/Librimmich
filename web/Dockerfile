# Librimmich web app. Build from the repository root:
#   docker build -f web/Dockerfile -t librimmich-web .
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
# only the map libraries the pages load; Electron and the builder are dev dependencies and are left out
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY renderer ./renderer
COPY web/server.js web/videokind.js ./web/
COPY web/public ./web/public
ENV PORT=2284 DATA_DIR=/data NODE_ENV=production
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 2284
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:2284/healthz || exit 1
CMD ["node", "web/server.js"]
