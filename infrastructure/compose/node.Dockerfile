# One image for the Node services (MCP server modes, Worker). Runs TypeScript with tsx.
FROM node:22-alpine
RUN corepack enable && corepack prepare pnpm@11.15.1 --activate
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY services ./services
COPY experiments/package.json ./experiments/package.json
RUN pnpm install --frozen-lockfile --filter "./services/**" --filter "./packages/**" --filter durable-agent-lab
USER node
