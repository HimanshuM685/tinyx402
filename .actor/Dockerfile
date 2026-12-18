FROM node:22-slim
WORKDIR /app
RUN npm i -g pnpm@9.15.0

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .

# NEXT_PUBLIC_* are inlined into the client bundle at build time, so they must exist during `pnpm build`.
# Assumes Apify passes Actor env vars as build args (unverified, check Apify docs).
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID
ARG NEXT_PUBLIC_HEDERA_HBAR_PER_USD
RUN pnpm build

ENV NODE_ENV=production
# Prefer ACTOR_WEB_SERVER_PORT (current Server Actor env); fall back to legacy ACTOR_STANDBY_PORT.
CMD ["sh", "-c", "pnpm start -p ${ACTOR_WEB_SERVER_PORT:-${ACTOR_STANDBY_PORT:-4321}}"]
