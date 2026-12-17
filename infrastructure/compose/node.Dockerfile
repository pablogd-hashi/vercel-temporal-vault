# Image for the Node services. Runs TypeScript with tsx.
# The MCP servers use Alpine. The Worker needs glibc (BASE=node:22-bookworm-slim),
# because @temporalio/core-bridge ships no musl binary.
ARG BASE=node:22-alpine
FROM ${BASE}
RUN corepack enable && corepack prepare pnpm@11.15.1 --activate
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY services ./services
COPY experiments/package.json ./experiments/package.json
RUN pnpm install --frozen-lockfile --filter "./services/**" --filter "./packages/**" --filter durable-agent-lab
USER node
