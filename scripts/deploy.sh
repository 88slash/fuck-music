#!/usr/bin/env bash
set -euo pipefail

SERVER_USER="root"
SERVER_HOST="43.110.53.65"
SERVER_DIR="/opt/fuck-music"
SERVICE_NAME="fuck-music"

echo "========================================="
echo "🚀 开始自动化部署更新线上服务..."
echo "服务器: $SERVER_USER@$SERVER_HOST ($SERVER_DIR)"
echo "========================================="

# 1. 本地构建
echo "==> [1/3] 执行本地代码构建..."
npm run build

# 2. 同步代码与构建产物到远程服务器（严格保留持久化数据目录 /data 与 node_modules）
echo "==> [2/3] 同步文件至服务器..."
rsync -avz --delete \
  --exclude='/data' \
  --exclude='packages/server/data' \
  --exclude='node_modules' \
  --exclude='.git' \
  --exclude='packages/app' \
  --exclude='release-artifacts' \
  --exclude='.DS_Store' \
  ./ "$SERVER_USER@$SERVER_HOST:$SERVER_DIR/"

# 3. 远程安装生产依赖并重启 systemd 服务
echo "==> [3/3] 服务器更新生产依赖并重启服务..."
ssh -o BatchMode=yes "$SERVER_USER@$SERVER_HOST" "
  set -e
  export PATH=/usr/local/bin:/opt/node/bin:\$PATH
  cd '$SERVER_DIR'
  npm install --omit=dev --ignore-scripts
  systemctl restart '$SERVICE_NAME'
  systemctl is-active --quiet '$SERVICE_NAME'
"

echo "========================================="
echo "✅ 自动化部署完成！"
echo "线上网址: https://fuckmusic.020909.xyz"
echo "========================================="
