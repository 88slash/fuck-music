#!/usr/bin/env bash
set -e

SERVER_USER="ubuntu"
SERVER_HOST="118.89.72.24"
SERVER_DIR="/home/ubuntu/fuck-music"

echo "========================================="
echo "🚀 开始自动化部署更新线上服务..."
echo "服务器: $SERVER_USER@$SERVER_HOST"
echo "========================================="

# 1. 本地构建
echo "==> [1/3] 执行本地代码构建..."
npm run build

# 2. 同步代码到远程服务器（严格排除持久化数据目录 data、依赖 node_modules 与 git 目录）
echo "==> [2/3] 同步文件至服务器..."
rsync -avz \
  --exclude='data' \
  --exclude='node_modules' \
  --exclude='.git' \
  ./ "$SERVER_USER@$SERVER_HOST:$SERVER_DIR/"

# 3. 远程执行 Docker 容器重建与无缝热启
echo "==> [3/3] 服务器重建 Docker 容器并启动..."
ssh -o BatchMode=yes "$SERVER_USER@$SERVER_HOST" "cd $SERVER_DIR && docker compose up -d --build"

echo "========================================="
echo "✅ 自动化部署完成！"
echo "线上网址: https://fuckmusic.020909.xyz"
echo "========================================="
