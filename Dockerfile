# =========================================================
# 单容器构建：前端 + 后端打包到一个镜像
# 通过 GitHub CI 构建，推送到 DockerHub
# Puppeteer 自带 Chrome for Testing（无需 apt 安装 Chromium）
#
# 布局与仓库结构一致（/app 下含 backend/frontend/packages），
# 使 backend 的 ../packages/core、frontend 的 vite alias 等
# 相对路径在容器内自然成立（backend/package-lock.json 中
# @homibook/core 记录为相对路径 ../packages/core）
# =========================================================

# 基础镜像固定到 digest：node:22-slim 是浮动 tag，上游更新会让依赖层全部缓存失效，
# 导致每次发版重新下载约 300MB 的 node_modules（含 Chrome）。
# 升级 Node 镜像时手动更新这里的 digest（可用 docker buildx imagetools inspect node:22-slim 查询）
ARG NODE_IMAGE=node:22-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070

# ---- 前端构建 ----
FROM ${NODE_IMAGE} AS frontend-build
WORKDIR /app/frontend
# 先按依赖清单安装依赖，packages/core 放到安装后再拷，
# 避免每次发版 core 源码变化导致依赖层缓存失效
COPY frontend/package.json frontend/yarn.lock ./
RUN yarn install --frozen-lockfile
# vite alias '@homibook/core' 指向 ../packages/core/src
COPY packages/core /app/packages/core
COPY frontend/ .
RUN yarn build

# ---- 后端构建（完整依赖，用于 tsc 编译）----
FROM ${NODE_IMAGE} AS backend-build
WORKDIR /app/backend
ENV PUPPETEER_SKIP_DOWNLOAD=true
# Prisma 7 为纯 JS 客户端 + driver adapter，无需 Rust 引擎二进制（openssl 不再需要）
# build tools：better-sqlite3 原生模块在预编译二进制拉取失败时需源码编译（node-gyp）
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY backend/package.json backend/package-lock.json ./
COPY backend/prisma ./prisma
COPY backend/prisma.config.ts ./
# 先只拷 core 的 package.json 满足 file: 依赖解析，core 源码安装后再拷，
# 避免每次发版 core 变化导致 npm ci 依赖层缓存失效
COPY packages/core/package.json /app/packages/core/package.json
RUN npm ci
# core 在容器内无独立 node_modules，构建 core（npm run build --prefix ../packages/core）时
# tsc 向上解析 @types/node / typescript 需要 /app/node_modules，软链到 backend 的依赖
RUN ln -s /app/backend/node_modules /app/node_modules
COPY packages/core /app/packages/core
COPY backend/tsconfig.json ./
COPY backend/src ./src
# prebuild 钩子会先为 sqlite/mysql/postgresql 各生成一份 Prisma Client 到 src/generated/<provider>，再 tsc 编译
RUN npm run build

# ---- TinyASR 原生扩展（Rust libtinyasr + Node N-API addon）----
# 拉取 TinyASR 源码构建静态库 libtinyasr.a，再编译 backend/native/tinyasr-node 为 .node 扩展
FROM rust:1-slim-bookworm AS tinyasr-build
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates build-essential pkg-config \
    && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 https://github.com/dkaraush/tinyasr.git /src/tinyasr
WORKDIR /src/tinyasr
RUN cargo build --release --features c-api
WORKDIR /src/tinyasr-node
COPY backend/native/tinyasr-node ./
ENV TINYASR_LIB_DIR=/src/tinyasr/target/release
# libtinyasr 静态库内含 std，与本 crate 的 std 为同一 rlib，允许重复符号合并
ENV RUSTFLAGS="-C link-arg=-Wl,--allow-multiple-definition"
RUN cargo build --release \
    && mkdir -p /out \
    && cp target/release/libtinyasr_node.so /out/tinyasr-node.linux-x64-gnu.node

# ---- 生产依赖（仅 dependencies，Puppeteer 自动下载 Chrome）----
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app/backend
ENV PUPPETEER_CACHE_DIR=/app/backend/node_modules/.cache/puppeteer
# unzip：Puppeteer 解压 Chrome；python3/make/g++：better-sqlite3 源码编译兜底；Prisma 7 无引擎二进制
RUN apt-get update && apt-get install -y --no-install-recommends unzip python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY backend/package.json backend/package-lock.json ./
# 仅需 core 的 package.json 让 npm ci 建立 @homibook/core 软链，
# 避免每次发版 core 源码变化导致 node_modules（含 Chrome，约 300MB）依赖层缓存失效
COPY packages/core/package.json /app/packages/core/package.json
RUN npm ci --omit=dev && npm cache clean --force

# ---- 运行阶段 ----
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
ENV PUPPETEER_CACHE_DIR=/app/node_modules/.cache/puppeteer
# Chrome for Testing 需要的共享库（Puppeteer 自带浏览器本体）
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates fonts-liberation fonts-wqy-zenhei \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libcairo2 libcups2 \
      libdbus-1-3 libdrm2 libexpat1 libgbm1 libglib2.0-0 libgtk-3-0 \
      libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 \
      libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 \
      libxrandr2 xdg-utils \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=prod-deps /app/backend/node_modules ./node_modules
COPY --from=backend-build /app/backend/prisma ./prisma
# prisma.config.ts：运行时 migrate deploy 依赖它按 DATABASE_PROVIDER 选择 schema
COPY --from=backend-build /app/backend/prisma.config.ts ./prisma.config.ts
COPY backend/docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x docker-entrypoint.sh
# 服务端备份快照目录（docker-compose 通过 homibook-backups 卷持久化）
RUN mkdir -p /app/backups

# ---- 以下为每次发版都会变化的层，放最后以复用上面的稳定层 ----
# @homibook/core 运行时只需要 package.json + dist（无需 src）
COPY --from=backend-build /app/packages/core/package.json ./packages/core/package.json
COPY --from=backend-build /app/packages/core/dist ./packages/core/dist
# @homibook/core 在 node_modules 中是相对 symlink（按 /app/backend 构建布局写入），
# runtime 平铺布局下重建为绝对 symlink，指向含 dist 的 core 实体副本
RUN rm -rf node_modules/@homibook/core && ln -s /app/packages/core node_modules/@homibook/core

COPY --from=backend-build /app/backend/dist ./dist
# TinyASR 原生扩展（N-API .node + 加载器）
COPY --from=tinyasr-build /out/tinyasr-node.linux-x64-gnu.node ./native/tinyasr-node/tinyasr-node.linux-x64-gnu.node
COPY backend/native/tinyasr-node/index.cjs backend/native/tinyasr-node/package.json ./native/tinyasr-node/
COPY --from=frontend-build /app/frontend/dist ./public
# package.json 的 version 每版必变，放最后避免使前面层失效
COPY --from=backend-build /app/backend/package.json ./package.json

EXPOSE 8080

ENTRYPOINT ["./docker-entrypoint.sh"]
