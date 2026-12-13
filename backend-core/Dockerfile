# syntax=docker/dockerfile:1
# Lean Node.js image
FROM node:26.14.0-alpine

# Set work dir in the container
WORKDIR /app

# No C toolchain: every dependency that builds on install downloads a prebuilt
# binary. A future dependency that needs node-gyp adds python3, make and g++
# back (apk add), with the reason.

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Node 25 and later no longer bundle Corepack: install it at a pinned version,
# then enable pnpm through it, at the version pinned by packageManager
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN npm install -g corepack@0.36.0 && corepack enable && corepack install

# The pnpm store and its metadata cache are BuildKit cache mounts: a change to
# the lockfile downloads only the packages that changed, and neither folder is
# part of the image.
# https://docs.docker.com/build/cache/optimize/#use-cache-mounts
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    --mount=type=cache,id=pnpm-metadata,target=/root/.cache/pnpm \
    pnpm install --frozen-lockfile

COPY . .

RUN pnpm prisma generate

EXPOSE 3000

CMD ["sh", "-c", "pnpm prisma generate && pnpm prisma db push --accept-data-loss && pnpm exec nest start --watch"]