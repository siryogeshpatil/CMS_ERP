# Build from the repository root: docker build -f apps/api/Dockerfile .
FROM node:22-bookworm-slim AS build
WORKDIR /repo
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY packages/db/package.json packages/db/
RUN pnpm install --frozen-lockfile --filter @ucmaqs/api --filter @ucmaqs/db
COPY apps/api apps/api
COPY packages/db packages/db
RUN pnpm --filter @ucmaqs/api build && pnpm --filter @ucmaqs/api deploy --prod --legacy /out

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /repo/apps/api/dist ./dist
# Fonts for Devanagari text in PDFs (SIL Open Font License).
COPY --from=build /repo/apps/api/assets ./assets
# Migration runner and demo seed, so the same image can prepare the database:
#   docker run ... node db/src/migrate.ts
COPY --from=build /repo/packages/db/src ./db/src
COPY --from=build /repo/packages/db/migrations ./db/migrations
RUN mkdir -p /outbox && chown node /outbox
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]
