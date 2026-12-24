# Pinned multi-arch digest verified live in Phase 2 (linux/amd64 + linux/arm64, Node v24.24.0)
FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS base
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.29.1 --activate

FROM base AS build
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* ./
COPY contracts ./contracts
RUN pnpm install --frozen-lockfile || pnpm install
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN pnpm build

FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S ai && adduser -S ai -G ai
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/contracts ./contracts
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/scripts ./scripts
USER ai
EXPOSE 8000
CMD ["node", "dist/main.js"]
