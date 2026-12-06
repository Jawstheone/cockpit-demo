# Cockpit, instance de demo publique : image en deux etapes.
# 1. build : dependances completes, typecheck et build Vite -> dist/
# 2. execution : dependances de production seulement, DEMO=1 impose, utilisateur non root.

FROM node:22.23-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY vite.config.ts ./
COPY client ./client
COPY server ./server
RUN npm run build

FROM node:22.23-bookworm-slim
ENV NODE_ENV=production \
    DEMO=1 \
    PORT=5174
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server ./server
COPY config/brands.example.json ./config/
COPY --from=build /app/dist ./dist
# Les tests ne servent pas a l'execution.
RUN find server -name '*.test.ts' -delete
USER node
EXPOSE 5174
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||5174)+'/api/status').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
