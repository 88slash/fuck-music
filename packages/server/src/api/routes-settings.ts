import { existsSync, statSync, accessSync, constants, readdirSync } from 'node:fs';
import os from 'node:os';
import { dirname, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PlatformId, Quality } from '@fm/shared';
import { PLATFORMS, QUALITY_ORDER } from '@fm/shared';
import { handler, parse } from './helpers.js';
import { Errors } from '../core/errors.js';
import { getSettings, patchSettings } from '../core/settings.js';
import { expandHome } from '../core/paths.js';
import { resetDispatcher } from '../core/http.js';
import { resetDownloadDispatcher } from '../download/downloader.js';
import { resetFfmpegCache, getFfmpeg } from '../audio/ffmpeg.js';
import { syncConcurrency } from '../tasks/manager.js';
import { clearMatchCache } from '../features/matcher.js';
import { clearSpotifyToken } from '../providers/spotify.js';
import {
  deletePlugin,
  listPlugins,
  savePlugin,
  reorderPlugins,
  testPlugin,
  importPluginFromUrl,
  PLUGIN_TEMPLATES,
} from '../features/plugins.js';

const execFileAsync = promisify(execFile);

const platformIds = Object.keys(PLATFORMS) as [PlatformId, ...PlatformId[]];

const settingsSchema = z.object({
  downloadDir: z.string().trim().optional(),
  convertDir: z.string().trim().min(1).optional(),
  filenameTemplate: z.string().trim().min(1).max(200).optional(),
  groupByPlaylist: z.boolean().optional(),
  preferredQuality: z.enum(QUALITY_ORDER as [Quality, ...Quality[]]).optional(),
  downloadConcurrency: z.number().int().min(1).max(16).optional(),
  convertConcurrency: z.number().int().min(1).max(16).optional(),
  retries: z.number().int().min(0).max(10).optional(),
  writeTags: z.boolean().optional(),
  verifyIntegrity: z.boolean().optional(),
  saveCoverFile: z.boolean().optional(),
  saveLyrics: z.boolean().optional(),
  onExisting: z.enum(['skip', 'overwrite', 'rename']).optional(),
  autoConvertProfileId: z.string().nullable().optional(),
  proxy: z.string().trim().nullable().optional(),
  theme: z.enum(['light', 'dark', 'system']).optional(),
  cookies: z.record(z.enum(platformIds), z.string()).optional(),
  credentials: z
    .object({
      spotifyClientId: z.string().trim().optional(),
      spotifyClientSecret: z.string().trim().optional(),
    })
    .optional(),
  matchPlatforms: z.array(z.enum(platformIds)).optional(),
  matchThreshold: z.number().min(0.3).max(0.99).optional(),
  ffmpegPath: z.string().trim().nullable().optional(),
  ytDlpPath: z.string().trim().nullable().optional(),
});

export function registerSettingsRoutes(app: FastifyInstance): void {
  app.get(
    '/api/settings',
    handler(() => {
      const s = getSettings();
      // Cookie 和 Secret 不回传原文，只回「填了没有」，避免在响应里到处漂
      return {
        ...s,
        cookies: Object.fromEntries(
          platformIds.map((id) => [id, s.cookies[id] ? maskSecret(s.cookies[id]!) : '']),
        ),
        credentials: {
          spotifyClientId: s.credentials.spotifyClientId ?? '',
          spotifyClientSecret: s.credentials.spotifyClientSecret
            ? maskSecret(s.credentials.spotifyClientSecret)
            : '',
        },
      };
    }),
  );

  app.patch(
    '/api/settings',
    handler(async (req) => {
      const patch = parse(settingsSchema, req.body);

      // 目录必须先能写，不然等下载到一半才报错就太晚了
      for (const key of ['downloadDir', 'convertDir'] as const) {
        const dir = patch[key];
        if (dir && dir.trim().length > 0) {
          assertWritableDir(dir, key === 'downloadDir' ? '下载目录' : '转码输出目录');
        }
      }
      if (patch.proxy) assertProxy(patch.proxy);
      if (patch.ffmpegPath) await assertFfmpeg(patch.ffmpegPath);

      // GET 返回的密文是打过码的，前端整体提交时会把它原样带回来。
      // 这里把仍然是掩码的字段丢掉，否则真实值会被一串圆点覆盖掉。
      if (patch.cookies) patch.cookies = dropMasked(patch.cookies);
      if (patch.credentials) {
        patch.credentials = dropMasked(patch.credentials) as typeof patch.credentials;
      }

      const next = patchSettings(patch);

      // 这些缓存都跟设置绑定，改完立刻失效重建
      if (patch.proxy !== undefined) {
        resetDispatcher();
        resetDownloadDispatcher();
        clearSpotifyToken();
      }
      if (patch.ffmpegPath !== undefined) resetFfmpegCache();
      if (patch.downloadConcurrency !== undefined || patch.convertConcurrency !== undefined) {
        syncConcurrency();
      }
      if (patch.matchPlatforms || patch.matchThreshold !== undefined) clearMatchCache();
      if (patch.credentials) clearSpotifyToken();

      return { settings: { ...next, cookies: {}, credentials: {} }, saved: true };
    }),
  );

  /** 主动清一次跨平台匹配缓存，换了匹配平台顺序后想立刻生效时用 */
  app.post(
    '/api/settings/clear-cache',
    handler(() => {
      clearMatchCache();
      clearSpotifyToken();
      return { cleared: true };
    }),
  );

  /* ---------------------------------------------------------------- *
   * 音源插件
   * ---------------------------------------------------------------- */

  app.get(
    '/api/plugins',
    handler(() => ({
      plugins: listPlugins(),
      templates: PLUGIN_TEMPLATES,
    })),
  );

  app.post(
    '/api/plugins',
    handler((req) => {
      const body = parse(
        z.object({
          id: z.string().optional(),
          name: z.string().trim().min(1).max(60),
          enabled: z.boolean().default(true),
          kind: z.enum(['http', 'script']),
          description: z.string().optional(),
          version: z.string().optional(),
          author: z.string().optional(),
          sourceUrl: z.string().optional(),
          platforms: z.array(z.enum(platformIds)).optional(),
          priority: z.number().int().min(0).max(999).default(10),
          http: z
            .object({
              urlTemplate: z.string().trim().min(1),
              method: z.enum(['GET', 'POST']).optional(),
              headers: z.record(z.string(), z.string()).optional(),
              bodyTemplate: z.string().optional(),
              urlPath: z.string().trim().min(1),
              qualityPath: z.string().trim().optional(),
              qualityMap: z.record(z.string(), z.enum(QUALITY_ORDER as [Quality, ...Quality[]])).optional(),
            })
            .optional(),
          script: z.string().max(2 * 1024 * 1024, '脚本太长了，控制在 2MB 以内').optional(),
        }),
        req.body,
      );
      return { plugin: savePlugin(body) };
    }),
  );

  /** 从在线脚本链接（如 github / cdn / ghproxy 直链）拉取并安装插件 */
  app.post(
    '/api/plugins/import-url',
    handler(async (req) => {
      const { url } = parse(z.object({ url: z.string().trim().min(1) }), req.body);
      const plugin = await importPluginFromUrl(url);
      return { plugin };
    }),
  );

  app.delete(
    '/api/plugins/:id',
    handler((req) => {
      const { id } = parse(z.object({ id: z.string().min(1) }), req.params);
      const removed = deletePlugin(id);
      if (!removed) throw Errors.notFound(`插件 ${id} 不存在`);
      return { removed: true };
    }),
  );

  /** 批量重排序插件优先级 */
  app.post(
    '/api/plugins/reorder',
    handler((req) => {
      const { ids } = parse(z.object({ ids: z.array(z.string()) }), req.body);
      return { plugins: reorderPlugins(ids) };
    }),
  );

  /** 用一首真实的歌试跑插件，直接告诉用户通不通 */
  app.post(
    '/api/plugins/:id/test',
    handler(async (req) => {
      const { id } = parse(z.object({ id: z.string().min(1) }), req.params);
      const body = parse(
        z.object({
          sample: z
            .object({
              platform: z.enum(platformIds),
              id: z.string().min(1),
              title: z.string().default(''),
              artists: z.array(z.string()).default([]),
            })
            .optional(),
          quality: z.enum(QUALITY_ORDER as [Quality, ...Quality[]]).default('320k'),
        }),
        req.body ?? {},
      );

      // 默认样本用网易云《晴天》，一首元数据稳定、各平台都有的歌
      const sample = body.sample ?? {
        platform: 'netease' as PlatformId,
        id: '186016',
        title: '晴天',
        artists: ['周杰伦'],
      };

      const res = await testPlugin(id, sample, body.quality);
      return { ...res, sample };
    }),
  );

  /** 唤起系统原生选择文件夹窗口 */
  app.post(
    '/api/fs/choose-dir',
    handler(async () => {
      const platform = process.platform;
      try {
        if (platform === 'darwin') {
          const { stdout } = await execFileAsync('osascript', [
            '-e',
            'POSIX path of (choose folder with prompt "请选择文件夹")',
          ]);
          const selected = stdout.trim();
          return { path: selected.endsWith('/') ? selected.slice(0, -1) : selected, cancelled: false };
        } else if (platform === 'win32') {
          const ps = `
          Add-Type -AssemblyName System.Windows.Forms
          $f = New-Object System.Windows.Forms.FolderBrowserDialog
          $f.Description = "请选择文件夹"
          if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
            $f.SelectedPath
          }
          `;
          const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Command', ps]);
          const selected = stdout.trim();
          if (!selected) return { cancelled: true };
          return { path: selected, cancelled: false };
        } else {
          if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
            throw Errors.badRequest('服务器无桌面环境，无法弹出本地文件窗口，请直接手动输入路径');
          }
          try {
            const { stdout } = await execFileAsync('zenity', ['--file-selection', '--directory', '--title=请选择文件夹']);
            const selected = stdout.trim();
            return { path: selected, cancelled: false };
          } catch {
            const { stdout } = await execFileAsync('kdialog', ['--getexistingdirectory']);
            const selected = stdout.trim();
            return { path: selected, cancelled: false };
          }
        }
      } catch (err: any) {
        const msg = String(err?.message || err?.stderr || '');
        if (msg.includes('User canceled') || msg.includes('用户已取消') || err?.code === 1) {
          return { cancelled: true };
        }
        throw Errors.badRequest(err?.message || '无法唤起系统选择框');
      }
    }),
  );

  /** 获取常用系统目录推荐 */
  app.get(
    '/api/fs/common-dirs',
    handler(() => {
      const home = os.homedir();
      const s = getSettings();
      const list = [
        { label: '项目默认', path: expandHome(s.downloadDir || '~/Music/fuck-music') },
        { label: '系统下载', path: resolve(home, 'Downloads') },
        { label: '系统音乐', path: resolve(home, 'Music') },
        { label: '桌面', path: resolve(home, 'Desktop') },
      ].filter((item) => existsSync(item.path));
      return { dirs: list };
    }),
  );

  /** 轻量级目录树浏览 (网页内备用选择) */
  app.post(
    '/api/fs/browse-dir',
    handler((req) => {
      const { path: reqPath } = parse(z.object({ path: z.string().optional() }), req.body);
      const target = reqPath ? expandHome(reqPath) : os.homedir();
      if (!existsSync(target)) {
        throw Errors.notFound(`目录不存在：${target}`);
      }
      const stat = statSync(target);
      if (!stat.isDirectory()) {
        throw Errors.badRequest(`不是目录：${target}`);
      }

      const entries = readdirSync(target, { withFileTypes: true });
      const dirs = entries
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b));

      const parent = target === '/' ? undefined : dirname(target);
      return { current: target, parent, dirs };
    }),
  );
}

/* ------------------------------------------------------------------ *
 * 校验
 * ------------------------------------------------------------------ */

function assertWritableDir(dir: string, label: string): void {
  const path = expandHome(dir);
  if (existsSync(path)) {
    if (!statSync(path).isDirectory()) {
      throw Errors.badRequest(`${label}「${path}」是个文件，不是目录`);
    }
    try {
      accessSync(path, constants.W_OK);
    } catch {
      throw Errors.badRequest(`${label}「${path}」没有写入权限`, '换一个目录，或者调整该目录的权限。');
    }
    return;
  }
  // 目录不存在也行，但父目录必须存在且可写，否则说明路径写错了
  const parent = path.replace(/[/\\][^/\\]*$/, '') || '/';
  if (!existsSync(parent)) {
    throw Errors.badRequest(`${label}的上级目录不存在：${parent}`, '确认路径拼写正确。');
  }
  try {
    accessSync(parent, constants.W_OK);
  } catch {
    throw Errors.badRequest(`没有权限在 ${parent} 下创建目录`);
  }
}

function assertProxy(proxy: string): void {
  if (!/^(?:https?|socks5h?):\/\/[^\s]+$/i.test(proxy)) {
    throw Errors.badRequest(
      '代理地址格式不对',
      '形如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080。留空表示不走代理。',
    );
  }
}

async function assertFfmpeg(path: string): Promise<void> {
  const p = expandHome(path);
  if (!existsSync(p)) {
    throw Errors.badRequest(`找不到 ${p}`, '填 ffmpeg 可执行文件的完整路径，留空则自动探测。');
  }
  resetFfmpegCache();
  // patchSettings 还没落盘，所以这里直接探测传进来的路径
  const prev = getSettings().ffmpegPath;
  try {
    patchSettings({ ffmpegPath: p });
    await getFfmpeg();
  } catch {
    patchSettings({ ffmpegPath: prev ?? null });
    resetFfmpegCache();
    throw Errors.badRequest(`${p} 不像是可用的 ffmpeg`, '试着在终端跑一下 `你的路径 -version` 看有没有输出。');
  }
}

/** 只留头尾各 4 个字符，中间打点 */
const MASK_CHAR = '•';

function maskSecret(s: string): string {
  if (s.length <= 12) return MASK_CHAR.repeat(8);
  return `${s.slice(0, 4)}${MASK_CHAR.repeat(8)}${s.slice(-4)}`;
}

/** 把值里含掩码字符的键剔掉，表示「用户没改这一项」 */
function dropMasked<T extends Record<string, string | undefined>>(obj: T): T {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && v.includes(MASK_CHAR)) continue;
    out[k] = v;
  }
  return out as T;
}
