import type {
  AppSettings,
  AudioSource,
  Batch,
  ConvertProfile,
  PlatformId,
  PlatformMeta,
  Playlist,
  PlaylistSummary,
  PreparedDownloadInfo,
  Quality,
  SearchResult,
  SearchType,
  SourcePlugin,
  SyncPullPushRequest,
  SyncPullPushResponse,
  TaskItem,
  Track,
} from '@fm/shared';
import { authHeaders, notifyUnauthorized, withAuthToken } from './auth-token.ts';
import {
  listLocalPlaylists,
  getLocalPlaylist,
  saveLocalPlaylist,
  createLocalPlaylist,
  renameLocalPlaylist,
  deleteLocalPlaylist,
  addTracksToLocalPlaylist,
  removeTracksFromLocalPlaylist,
} from './local-library.ts';
import { schedulePlaylistSync } from './sync.ts';

/**
 * 后端调用封装。
 *
 * 后端统一返回 { ok, data } / { ok, error }，所以这里把失败一律转成
 * 带 code/hint 的 ApiError 抛出，界面层只需要 catch 一种东西。
 */

export class ApiError extends Error {
  readonly code: string;
  readonly hint?: string;
  readonly status: number;

  constructor(code: string, message: string, status: number, hint?: string) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    if (hint) this.hint = hint;
  }
}

type Envelope<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string; hint?: string } };

async function call<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  let res: Response;
  const headers: Record<string, string> = {
    ...authHeaders(),
    ...(extraHeaders ?? {}),
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
  };

  try {
    res = await fetch(path, {
      method,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(
      'NETWORK',
      '连不上本地服务',
      0,
      '确认后端在跑（npm run dev:server），默认端口 5178。',
    );
  }

  let json: Envelope<T>;
  try {
    json = (await res.json()) as Envelope<T>;
  } catch {
    throw new ApiError('BAD_RESPONSE', `服务返回了无法解析的内容（HTTP ${res.status}）`, res.status);
  }

  if (!json.ok) {
    if (res.status === 401 && json.error.code === 'UNAUTHORIZED') {
      notifyUnauthorized();
    }
    throw new ApiError(json.error.code, json.error.message, res.status, json.error.hint);
  }
  return json.data;
}

const qs = (params: Record<string, string | number | boolean | undefined>): string => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
};

/* ------------------------------------------------------------------ *
 * 环境与平台
 * ------------------------------------------------------------------ */

export interface HealthInfo {
  ok: boolean;
  ffmpeg:
    | {
        available: true;
        path: string;
        version: string;
        source: string;
        encoders: { mp3: boolean; aac: boolean; flac: boolean; vorbis: boolean; opus: boolean };
      }
    | { available: false; error: string };
  ytDlp: { available: boolean };
  spotify: { configured: boolean };
  cookies: Record<PlatformId, boolean>;
  dirs: { download: string; convert: string };
  proxy: string | null;
}

export const api = {
  health: () => call<HealthInfo>('GET', '/api/health'),

  platforms: () =>
    call<{ order: PlatformId[]; platforms: PlatformMeta[]; profiles: ConvertProfile[] }>(
      'GET',
      '/api/platforms',
    ),

  /* ---------------- 搜索 ---------------- */

  search: (
    params: { keyword: string; platform: PlatformId; type: SearchType; page: number; pageSize: number },
    signal?: AbortSignal,
  ) => call<SearchResult>('GET', `/api/search${qs(params)}`, undefined, signal),

  lyrics: (platform: PlatformId, id: string, title?: string, artist?: string, localPath?: string) =>
    call<{ lyrics: string | null; tlyrics?: string | null; rlyrics?: string | null }>(
      'GET',
      `/api/lyrics${qs({ platform, id, title, artist, localPath })}`,
    ),

  /* ---------------- 导入 ---------------- */

  identify: (input: string, signal?: AbortSignal) =>
    call<
      | { recognized: false; expanded?: string; reason: string }
      | {
          recognized: true;
          expanded: string;
          ref: { platform: PlatformId; type: string; id: string };
          platform: PlatformMeta;
          typeLabel: string;
        }
    >('POST', '/api/identify', { input }, signal),

  import: async (input: string, opts: { platform?: PlatformId; order?: string; save?: boolean } = {}) => {
    // 强制传 save: false 给服务端，避免写入服务器
    const res = await call<{
      playlist: Playlist;
      source: { kind: string; detail: string };
      skipped?: string[];
    }>('POST', '/api/import', { input, ...opts, save: false });

    // 默认保存到当前电脑浏览器的本地存储 (IndexedDB)
    let localKey: string | undefined;
    if (opts.save !== false) {
      const saved = await saveLocalPlaylist(res.playlist, {
        kind: res.source.kind as any,
        detail: res.source.detail,
      });
      localKey = saved.localKey;
      schedulePlaylistSync();
    }
    return { ...res, localKey };
  },

  importRef: async (
    ref: { platform: PlatformId; type: 'playlist' | 'album' | 'artist' | 'track'; id: string },
    save = false,
  ) => {
    const res = await call<{ playlist: Playlist }>('POST', '/api/import/ref', { ...ref, save: false });
    let localKey: string | undefined;
    if (save) {
      const saved = await saveLocalPlaylist(res.playlist, {
        kind: 'url',
        detail: `${ref.platform}:${ref.type}:${ref.id}`,
      });
      localKey = saved.localKey;
      schedulePlaylistSync();
    }
    return { ...res, localKey };
  },

  importText: async (text: string, opts: { order?: string; name?: string; save?: boolean } = {}) => {
    const res = await call<{ playlist: Playlist; skipped: string[] }>('POST', '/api/import/text', {
      text,
      ...opts,
      save: false,
    });
    let localKey: string | undefined;
    if (opts.save !== false) {
      const saved = await saveLocalPlaylist(res.playlist, { kind: 'text' });
      localKey = saved.localKey;
      schedulePlaylistSync();
    }
    return { ...res, localKey };
  },

  importFile: async (filename: string, content: string, save = true) => {
    const res = await call<{ playlist: Playlist; source: { kind: string; detail: string }; skipped?: string[] }>(
      'POST',
      '/api/import/file',
      { filename, content, save: false },
    );
    let localKey: string | undefined;
    if (save) {
      const saved = await saveLocalPlaylist(res.playlist, { kind: 'file', detail: filename });
      localKey = saved.localKey;
      schedulePlaylistSync();
    }
    return { ...res, localKey };
  },

  /* ---------------- 歌单库（纯客户端本地 IndexedDB 存储） ---------------- */

  listPlaylists: async () => {
    const playlists = await listLocalPlaylists();
    return { playlists };
  },

  getPlaylist: async (key: string) => {
    return await getLocalPlaylist(key);
  },

  createPlaylist: async (name: string, tracks: Track[] = []) => {
    const res = await createLocalPlaylist(name, tracks);
    schedulePlaylistSync();
    return res;
  },

  renamePlaylist: async (key: string, name: string) => {
    const res = await renameLocalPlaylist(key, name);
    schedulePlaylistSync();
    return res;
  },

  deletePlaylist: async (key: string) => {
    const res = await deleteLocalPlaylist(key);
    schedulePlaylistSync();
    return res;
  },

  refreshPlaylist: async (key: string) => {
    const current = await getLocalPlaylist(key);
    if (current.sourceKind === 'url' && current.sourceDetail) {
      const [platform, type, id] = current.sourceDetail.split(':') as [
        PlatformId,
        'playlist' | 'album' | 'artist' | 'track',
        string,
      ];
      if (platform && type && id) {
        const fetched = await api.importRef({ platform, type, id }, false);
        const added = await addTracksToLocalPlaylist(key, fetched.playlist.tracks);
        schedulePlaylistSync();
        return { playlist: added.playlist, added: added.added };
      }
    }
    return { playlist: current, added: 0 };
  },

  addTracks: async (key: string, tracks: Track[]) => {
    const res = await addTracksToLocalPlaylist(key, tracks);
    schedulePlaylistSync();
    return res;
  },

  removeTracks: async (key: string, trackKeys: string[]) => {
    const res = await removeTracksFromLocalPlaylist(key, trackKeys);
    schedulePlaylistSync();
    return res;
  },

  exportUrl: (key: string, format: 'json' | 'csv' | 'm3u' | 'txt') =>
    withAuthToken(`/api/library/playlists/${encodeURIComponent(key)}/export?format=${format}`),

  /* ---------------- 多端歌单同步 ---------------- */

  syncStatus: (syncKey: string) =>
    call<{ rev: number; updatedAt: number; playlistCount: number }>('GET', '/api/sync/status', undefined, undefined, {
      'x-fm-sync-key': syncKey,
    }),

  syncPullPush: (syncKey: string, body: SyncPullPushRequest) =>
    call<SyncPullPushResponse>('POST', '/api/sync/pull-push', body, undefined, {
      'x-fm-sync-key': syncKey,
    }),

  /* ---------------- 下载 ---------------- */

  download: (body: {
    tracks: Track[];
    name?: string;
    playlistName?: string;
    quality?: Quality;
    crossPlatform?: boolean;
    autoConvertProfileId?: string | null;
  }) => call<{ batchId: string; taskIds: string[]; total: number }>('POST', '/api/download', body),

  downloadPlaylist: (
    key: string,
    body: {
      quality?: Quality;
      crossPlatform?: boolean;
      autoConvertProfileId?: string | null;
      trackKeys?: string[];
      skipUnavailable?: boolean;
    } = {},
  ) =>
    call<{ batchId: string; taskIds: string[]; total: number }>(
      'POST',
      `/api/download/playlist/${encodeURIComponent(key)}`,
      body,
    ),

  resolvePreview: (track: Track, quality?: Quality, crossPlatform?: boolean) =>
    call<{
      found: boolean;
      trail: string[];
      source?: {
        quality: Quality;
        format: string;
        resolvedBy: string;
        size?: number;
        urlHost: string;
        matchedFrom?: { platform: PlatformId; title: string; artists: string[]; score: number };
      };
    }>('POST', '/api/resolve/preview', { track, quality, crossPlatform }),

  resolveTrack: async (track: Track, quality?: Quality) => {
    const res = await call<{
      found: boolean;
      trail: string[];
      source: {
        url: string;
        quality: Quality;
        format: string;
        resolvedBy: string;
        matchedFrom?: { platform: PlatformId; title: string; artists: string[]; score: number };
        headers?: Record<string, string>;
      };
      streamUrl: string;
    }>('POST', '/api/player/resolve', { track, quality });
    return { ...res, streamUrl: withAuthToken(res.streamUrl) };
  },

  prepareDownload: (body: {
    track: Track;
    quality?: Quality;
    crossPlatform?: boolean;
    autoConvertProfileId?: string | null;
    writeTags?: boolean;
    verifyIntegrity?: boolean;
    filenameTemplate?: string;
    index?: number;
    playlistName?: string;
  }) => call<PreparedDownloadInfo>('POST', '/api/player/prepare-download', body),

  /* ---------------- 转码 ---------------- */

  profiles: () =>
    call<{ profiles: (ConvertProfile & { summary: string })[] }>('GET', '/api/convert/profiles'),

  saveProfile: (profile: Partial<ConvertProfile>) =>
    call<{ profile: ConvertProfile & { summary: string } }>('POST', '/api/convert/profiles', profile),

  deleteProfile: (id: string) =>
    call<{ removed: boolean }>('DELETE', `/api/convert/profiles/${encodeURIComponent(id)}`),

  convert: (body: {
    files: string[];
    profileId: string;
    outDir?: string;
    name?: string;
    onExisting?: 'skip' | 'overwrite' | 'rename';
    deleteSource?: boolean;
  }) => call<{ batchId: string; total: number }>('POST', '/api/convert', body),

  convertFromTasks: (body: { profileId: string; batchId?: string; outDir?: string }) =>
    call<{ batchId: string; total: number }>('POST', '/api/convert/from-tasks', body),

  scanDir: (dir: string, depth = 2, limit = 2000) =>
    call<{
      dir: string;
      truncated: boolean;
      files: { path: string; name: string; ext: string; sizeBytes: number; modifiedAt: number }[];
    }>('POST', '/api/convert/scan', { dir, depth, limit }),

  probeFiles: (files: string[]) =>
    call<{
      info: Record<
        string,
        { durationMs: number; bitrateKbps: number; sampleRate: number; channels: number; codec: string; title?: string; artist?: string } | undefined
      >;
    }>('POST', '/api/convert/probe', { files }),

  /* ---------------- 任务 ---------------- */

  tasks: (filter: { kind?: 'download' | 'convert'; batchId?: string } = {}) =>
    call<{
      tasks: TaskItem[];
      batches: Batch[];
      queues: { download: { running: number; pending: number }; convert: { running: number; pending: number } };
    }>('GET', `/api/tasks${qs(filter)}`),

  cancelTask: (id: string) => call<{ canceled: boolean }>('POST', `/api/tasks/${encodeURIComponent(id)}/cancel`),

  cancelBatch: (id: string) => call<{ canceled: number }>('POST', `/api/batches/${encodeURIComponent(id)}/cancel`),

  cancelAll: (kind?: 'download' | 'convert') => call<{ canceled: number }>('POST', '/api/tasks/cancel-all', { kind }),

  clearFinished: (kind?: 'download' | 'convert') =>
    call<{ cleared: number }>('POST', '/api/tasks/clear-finished', { kind }),

  retryFailed: (batchId?: string) =>
    call<{ batchId: string; total: number }>('POST', '/api/tasks/retry-failed', { batchId }),

  /* ---------------- 设置 ---------------- */

  settings: () => call<AppSettings>('GET', '/api/settings'),

  patchSettings: (patch: Partial<AppSettings>) =>
    call<{ settings: AppSettings; saved: boolean }>('PATCH', '/api/settings', patch),

  clearCache: () => call<{ cleared: boolean }>('POST', '/api/settings/clear-cache'),

  /* ---------------- 音源插件 ---------------- */

  plugins: () =>
    call<{
      plugins: SourcePlugin[];
      templates: { name: string; description: string; preset: Omit<SourcePlugin, 'id'> }[];
    }>('GET', '/api/plugins'),

  savePlugin: (plugin: Partial<SourcePlugin>) =>
    call<{ plugin: SourcePlugin }>('POST', '/api/plugins', plugin),

  importPluginFromUrl: (url: string) =>
    call<{ plugin: SourcePlugin }>('POST', '/api/plugins/import-url', { url }),

  deletePlugin: (id: string) => call<{ removed: boolean }>('DELETE', `/api/plugins/${encodeURIComponent(id)}`),

  testPlugin: (id: string, quality?: Quality) =>
    call<{
      ok: boolean;
      message: string;
      latencyMs: number;
      sample: { platform: PlatformId; id: string; title: string; artists: string[] };
    }>('POST', `/api/plugins/${encodeURIComponent(id)}/test`, { quality }),

  reorderPlugins: (ids: string[]) =>
    call<{ plugins: SourcePlugin[] }>('POST', '/api/plugins/reorder', { ids }),

  /* ---------------- 文件系统 ---------------- */

  chooseDir: () => call<{ path?: string; cancelled: boolean }>('POST', '/api/fs/choose-dir'),

  commonDirs: () => call<{ dirs: { label: string; path: string }[] }>('GET', '/api/fs/common-dirs'),

  browseDir: (path?: string) =>
    call<{ current: string; parent?: string; dirs: string[] }>('POST', '/api/fs/browse-dir', { path }),

  /* ---------------- 播放器 ---------------- */

  resolvePlayAudio: async (track: Track, quality?: Quality) => {
    const res = await call<{
      found: boolean;
      trail: string[];
      source: AudioSource;
      streamUrl: string;
    }>('POST', '/api/player/resolve', { track, quality });
    return { ...res, streamUrl: withAuthToken(res.streamUrl) };
  },

  localAudioStreamUrl: (filePath: string) =>
    withAuthToken(`/api/player/file?path=${encodeURIComponent(filePath)}`),
};
