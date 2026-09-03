import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const API_TARGET = process.env.FM_API ?? 'http://127.0.0.1:5178';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5177,
    host: '127.0.0.1',
    proxy: {
      // 开发时把 /api 代理到后端，前端代码里就可以一律写相对路径；
      // 生产环境由后端直接托管构建产物，同一套代码不用改。
      // SSE 也走这里：http-proxy 是流式转发的，服务端已经带了
      // x-accel-buffering: no，进度事件不会被攒着。
      '/api': {
        target: API_TARGET,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // 本地工具没必要压到极致，保留可读性方便排查
    sourcemap: true,
    chunkSizeWarningLimit: 900,
  },
});
