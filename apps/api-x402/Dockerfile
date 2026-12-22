FROM node:22-slim

WORKDIR /app

# Copy workspace manifests and pure core package
COPY package.json package-lock.json ./
COPY packages/linkd-core ./packages/linkd-core
COPY apps/api-x402 ./apps/api-x402

RUN npm ci --omit=dev --workspace=@linkd/api-x402 --include-workspace-root=false

WORKDIR /app/apps/api-x402
ENV NODE_ENV=production
ENV PORT=3001
EXPOSE 3001

CMD ["node", "server.js"]
