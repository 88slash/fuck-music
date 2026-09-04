import type { AppSettings } from '@fm/shared';
import { JsonStore } from './store.js';
import { DEFAULT_DOWNLOAD_DIR, DEFAULT_CONVERT_DIR, expandHome } from './paths.js';

function defaults(): AppSettings {
  return {
    downloadDir: '',
    convertDir: DEFAULT_CONVERT_DIR,
    filenameTemplate: '{artist} - {title}',
    groupByPlaylist: true,
    preferredQuality: '320k',
    downloadConcurrency: 3,
    convertConcurrency: 2,
    retries: 2,
    writeTags: true,
    verifyIntegrity: true,
    saveCoverFile: false,
    saveLyrics: false,
    onExisting: 'skip',
    autoConvertProfileId: null,
    proxy: null,
    theme: 'system',
    cookies: {},
    credentials: {},
    // 顺序按实测的「免登录能拿到完整音频」排：
    // 网易云非会员曲目直接给 320k 完整版，B 站音轨也是完整的；
    // 酷我收录最全但免登录只给试听，放最后当兜底（填了 Cookie 后它会很有用）。
    matchPlatforms: ['netease', 'bilibili', 'kuwo'],
    matchThreshold: 0.72,
    ffmpegPath: null,
    ytDlpPath: null,
  };
}

const store = new JsonStore<AppSettings>('settings', defaults);

export function getSettings(): AppSettings {
  // 与默认值合并，保证新增字段在旧配置文件上也有值
  const current = { ...defaults(), ...store.get() };
  if (
    current.downloadDir === '/app/data/downloads' ||
    current.downloadDir === DEFAULT_DOWNLOAD_DIR ||
    current.downloadDir.startsWith('/app/data')
  ) {
    current.downloadDir = '';
  }
  return current;
}

export function patchSettings(patch: Partial<AppSettings>): AppSettings {
  const next: AppSettings = { ...getSettings(), ...patch };

  // 目录允许用户写 ~ 或相对路径，统一展开成绝对路径再存
  if (patch.downloadDir !== undefined) {
    next.downloadDir = patch.downloadDir ? expandHome(patch.downloadDir) : '';
  }
  if (patch.convertDir) next.convertDir = expandHome(patch.convertDir);

  next.downloadConcurrency = clampInt(next.downloadConcurrency, 1, 16);
  next.convertConcurrency = clampInt(next.convertConcurrency, 1, 16);
  next.retries = clampInt(next.retries, 0, 10);

  next.matchThreshold = Math.min(0.99, Math.max(0.3, Number(next.matchThreshold) || 0.72));

  // 这两个是嵌套对象，浅合并才不会把没提交的字段清空
  if (patch.cookies) next.cookies = { ...getSettings().cookies, ...patch.cookies };
  if (patch.credentials) next.credentials = { ...getSettings().credentials, ...patch.credentials };

  store.set(next);
  return next;
}

function clampInt(v: number, min: number, max: number): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export function flushSettings(): void {
  store.flush();
}
