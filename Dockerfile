FROM node:22.22.1-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22.22.1-bookworm-slim
WORKDIR /app
# Secrets are runtime-only (DATABASE_URL, JWT_SECRET, SEP10_SIGNING_SECRET), never baked in.
# Run `npm run migrate:up` as a separate release step; the server refuses an unmigrated database.
ENV NODE_ENV=production \
    HTTP_HOST=0.0.0.0 \
    HTTP_PORT=8080 \
    UPLOAD_DIR=/data/uploads
RUN mkdir -p /data/uploads && chown node:node /data/uploads
VOLUME ["/data/uploads"]
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD node --eval "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY migrations ./migrations
COPY bin ./bin
USER node
EXPOSE 8080
CMD ["node", "dist/main.js"]
