# The identity from its configuration alone (FORECODE_IDENTITY, JSON): forecode.dev hosts it from this
# file of the open framework, built at the root of the repository, the packages as they are published.
FROM node:24-alpine AS build
WORKDIR /src
RUN npm install -g pnpm@10.15.0
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build \
  && node -e 'for (const d of require("fs").readdirSync("packages")) { const f = `packages/${d}/package.json`; const p = require(`./${f}`); if (p.publishConfig?.exports) require("fs").writeFileSync(f, JSON.stringify({ ...p, exports: p.publishConfig.exports }, null, 2)); }' \
  && pnpm deploy --legacy --prod --filter @forecode/identity /app

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app ./
# Numeric, so the cluster can check runAsNonRoot.
USER 1000
EXPOSE 3000
CMD ["node", "dist/main.js"]
