# Premier PayFast SEO Intelligence - API, crawler and scheduler
# Build from the repository root:  docker build -f apps/api/Dockerfile -t ppf-seo-api .
FROM node:24-slim AS build
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --workspace @ppf/api --include-workspace-root=false
COPY apps/api apps/api
RUN npm run build -w @ppf/api \
 && npm prune --omit=dev --workspace @ppf/api --include-workspace-root=false \
 && mkdir -p apps/api/node_modules

FROM node:24-slim
ENV NODE_ENV=production \
    PORT=4000 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    TZ=Asia/Karachi
WORKDIR /app/apps/api
COPY --from=build /repo/node_modules /app/node_modules
COPY --from=build /repo/apps/api/node_modules ./node_modules
COPY --from=build /repo/apps/api/dist ./dist
COPY --from=build /repo/apps/api/package.json ./package.json
# Runs as root: hosted persistent disks (e.g. Render) are mounted root-owned at runtime,
# so a non-root user could not write reports to /data. The container itself is isolated.
RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:4000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
