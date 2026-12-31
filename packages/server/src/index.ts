import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { ensureDirs, DATA_DIR } from './core/paths.js';
import { flushSettings, getSettings } from './core/settings.js';
import { log } from './core/logger.js';
import { registerAllProviders } from './providers/index.js';
import { registerCatalogRoutes } from './api/routes-catalog.js';
import { registerLibraryRoutes } from './api/routes-library.js';
import { registerTaskRoutes } from './api/routes-tasks.js';
import { registerSettingsRoutes } from './api/routes-settings.js';
import { registerPlayerRoutes, cleanupPreparedDownloads } from './api/routes-player.js';
import { registerAuthRoutes } from './api/routes-auth.js';
import { registerSyncRoutes } from './api/routes-sync.js';
import { registerUpdateRoutes } from './api/routes-updates.js';
import { extractRequestToken, isAuthEnabled, verifyAccessToken } from './core/auth.js';
import { wireAutoConvert } from './audio/service.js';
import { flushLibrary } from './features/library.js';
import { getFfmpeg } from './audio/ffmpeg.js';

// 全局捕获未处理的异常，确保任何第三方插件的网络断连或未捕获 Promise 不会导致主服务崩溃
process.on('unhandledRejection', (reason) => {
  log.warn('捕获到未处理的异步异常 (已隔离，服务保持运行):', reason instanceof Error ? reason.message : String(reason));
});

process.on('uncaughtException', (err) => {
  log.error('捕获到未捕获的全局异常 (已隔离，服务保持运行):', err.message);
});

const HOST = process.env.FM_HOST ?? '127.0.0.1';
const PORT = Number(process.env.FM_PORT ?? 5178);

const here = dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {
  ensureDirs();
  registerAllProviders();
  wireAutoConvert();

  const app = Fastify({
    logger: false,
    // 歌单可能几千首，导入接口的 body 会比较大
    bodyLimit: 16 * 1024 * 1024,
    trustProxy: false,
  });

  const extraCorsOrigins = new Set(
    (process.env.FM_CORS_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

  /**
   * CORS 放行本机开发来源、多端本地壳协议以及通过 FM_CORS_ORIGINS 显式配置的来源。
   * 配合服务端 Token 鉴权中间件，既允许多端访问，也防止未授权网页滥用接口。
   */
  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) return cb(null, true); // 同源、原生 Flutter 客户端和 curl 没有 Origin 头
      if (extraCorsOrigins.has(origin)) return cb(null, true);
      try {
        const parsed = new URL(origin);
        const host = parsed.hostname;
        const allowed =
          host === 'localhost' ||
          host === '127.0.0.1' ||
          host === '[::1]' ||
          host === 'tauri.localhost' ||
          parsed.protocol === 'capacitor:' ||
          parsed.protocol === 'tauri:';
        cb(null, allowed);
      } catch {
        cb(null, false);
      }
    },
    allowedHeaders: ['content-type', 'x-fm-token', 'authorization', 'x-fm-sync-key', 'range'],
    exposedHeaders: [
      'content-length',
      'content-range',
      'accept-ranges',
      'content-disposition',
      'x-audio-format',
      'x-audio-lyrics',
      'x-audio-cover-url',
    ],
    credentials: true,
  });

  /** 公开路由白名单（其余 /api/* 在启用门禁时一律校验 Token） */
  const PUBLIC_API_PATHS = new Set([
    '/api/ping',
    '/api/auth/status',
    '/api/auth/login',
    '/api/app/update',
    '/api/app/update/proxy',
    '/api/app/altstore.json',
  ]);

  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'OPTIONS') return;
    const rawUrl = req.url;
    const pathname = rawUrl.split('?')[0] ?? rawUrl;
    if (!pathname.startsWith('/api')) return;
    if (PUBLIC_API_PATHS.has(pathname)) return;
    if (!isAuthEnabled()) return;

    const token = extractRequestToken(req);
    if (!verifyAccessToken(token)) {
      return reply.status(401).send({
        ok: false,
        error: {
          code: 'UNAUTHORIZED',
          message: '访问未授权或登录凭证已失效',
          hint: '请输入访问密码重新登录。',
        },
      });
    }
  });

  registerAuthRoutes(app);
  registerCatalogRoutes(app);
  registerLibraryRoutes(app);
  registerTaskRoutes(app);
  registerSettingsRoutes(app);
  registerPlayerRoutes(app);
  registerSyncRoutes(app);
  registerUpdateRoutes(app);

  /* ---------------------------------------------------------------- *
   * 前端静态资源
   * ---------------------------------------------------------------- */

  // 生产模式下由后端直接托管构建产物，用户只需要跑一个进程
  const webDist = resolve(here, '../../web/dist');
  if (existsSync(join(webDist, 'index.html'))) {
    await app.register(fastifyStatic, { root: webDist, prefix: '/' });
    // SPA 兜底：非 /api 的 404 都回 index.html
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api')) {
        return reply.status(404).send({
          ok: false,
          error: { code: 'NOT_FOUND', message: `没有这个接口：${req.method} ${req.url}` },
        });
      }
      return reply.sendFile('index.html');
    });
    log.info('已挂载前端构建产物');
  } else {
    app.setNotFoundHandler((req, reply) =>
      reply.status(404).send({
        ok: false,
        error: {
          code: 'NOT_FOUND',
          message: req.url.startsWith('/api')
            ? `没有这个接口：${req.method} ${req.url}`
            : '前端还没构建',
          hint: req.url.startsWith('/api')
            ? undefined
            : '开发时请访问 Vite 的地址（默认 http://127.0.0.1:5177）；或者先跑 npm run build。',
        },
      }),
    );
  }

  await app.listen({ host: HOST, port: PORT });

  const s = getSettings();
  log.info(`服务已启动 http://${HOST}:${PORT}`);
  log.info(`数据目录 ${DATA_DIR}`);
  log.info(`下载目录 ${s.downloadDir}`);
  if (s.proxy) log.info(`代理 ${s.proxy}`);

  // ffmpeg 探测放在启动后异步做，不阻塞端口监听
  void getFfmpeg()
    .then((f) => {
      if (!f.encoders.mp3) {
        log.warn('这份 ffmpeg 没有 libmp3lame，MP3 相关的车载预设会不可用');
      }
    })
    .catch(() => {
      log.warn('没找到可用的 ffmpeg，转码功能不可用。装一个（brew install ffmpeg）或在设置里指定路径。');
    });

  /* ---------------------------------------------------------------- *
   * 优雅退出：把还攒在内存里的设置和歌单落盘
   * ---------------------------------------------------------------- */

  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    log.info(`收到 ${signal}，正在退出`);
    flushSettings();
    flushLibrary();
    cleanupPreparedDownloads();
    await app.close().catch(() => {});
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err: unknown) => {
  log.error('启动失败：', err);
  process.exit(1);
});
