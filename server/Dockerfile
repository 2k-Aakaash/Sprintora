# Build from the repository root:  docker build -f server/Dockerfile -t sprintora-signaling .
FROM node:22-alpine AS build
WORKDIR /app
COPY server/package.json server/package-lock.json server/
RUN npm ci --prefix server
COPY shared shared
COPY server/tsconfig.json server/
COPY server/src server/src
RUN npm --prefix server run build && npm prune --prefix server --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app/server
COPY --from=build /app/server/node_modules node_modules
COPY --from=build /app/server/dist dist
COPY server/package.json .
USER node
EXPOSE 8787
HEALTHCHECK CMD wget -qO- http://127.0.0.1:${PORT:-8787}/healthz || exit 1
CMD ["node", "dist/server/src/index.js"]
