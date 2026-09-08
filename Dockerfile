# 阶段 1: 构建
FROM node:22-bookworm-slim AS builder

WORKDIR /app

# 安装依赖文件
COPY package*.json ./
COPY packages/shared/package*.json ./packages/shared/
COPY packages/server/package*.json ./packages/server/
COPY packages/web/package*.json ./packages/web/

ENV FFMPEG_BIN=/usr/bin/ffmpeg
RUN npm config set registry https://registry.npmmirror.com && npm install --ignore-scripts=ffmpeg-static

# 拷贝全量代码并构建
COPY . .
RUN npm run build

# 阶段 2: 运行镜像
FROM node:22-bookworm-slim AS runner

WORKDIR /app

# 使用国内源安装系统 ffmpeg 与 yt-dlp
RUN sed -i 's/deb.debian.org/mirrors.tencentyun.com/g' /etc/apt/sources.list.d/debian.sources 2>/dev/null || sed -i 's/deb.debian.org/mirrors.cloud.tencent.com/g' /etc/apt/sources.list 2>/dev/null || true
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 python3-pip && rm -rf /var/lib/apt/lists/*
RUN pip install -i https://mirrors.cloud.tencent.com/pypi/simple --no-cache-dir --break-system-packages yt-dlp

ENV NODE_ENV=production
ENV FM_HOST=0.0.0.0
ENV FM_PORT=5178
ENV FM_DATA_DIR=/app/data
ENV FFMPEG_BIN=/usr/bin/ffmpeg

# 拷贝生产依赖与构建产物
COPY package*.json ./
COPY packages/shared/package*.json ./packages/shared/
COPY packages/server/package*.json ./packages/server/
COPY packages/web/package*.json ./packages/web/

RUN npm config set registry https://registry.npmmirror.com && npm install --omit=dev --ignore-scripts=ffmpeg-static

COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/server/dist ./packages/server/dist
COPY --from=builder /app/packages/web/dist ./packages/web/dist

# 挂载数据存储目录
VOLUME ["/app/data"]

EXPOSE 5178

CMD ["node", "packages/server/dist/index.js"]
