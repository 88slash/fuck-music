# 阶段 1: 构建
FROM node:20-bookworm-slim AS builder

WORKDIR /app

# 安装依赖文件
COPY package*.json ./
COPY packages/shared/package*.json ./packages/shared/
COPY packages/server/package*.json ./packages/server/
COPY packages/web/package*.json ./packages/web/

RUN npm install

# 拷贝全量代码并构建
COPY . .
RUN npm run build

# 阶段 2: 运行镜像
FROM node:20-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV FM_HOST=0.0.0.0
ENV FM_PORT=5178
ENV FM_DATA_DIR=/app/data

# 拷贝生产依赖与构建产物
COPY package*.json ./
COPY packages/shared/package*.json ./packages/shared/
COPY packages/server/package*.json ./packages/server/
COPY packages/web/package*.json ./packages/web/

RUN npm install --omit=dev

COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/server/dist ./packages/server/dist
COPY --from=builder /app/packages/web/dist ./packages/web/dist

# 挂载数据存储目录
VOLUME ["/app/data"]

EXPOSE 5178

CMD ["node", "packages/server/dist/index.js"]
