import type { PlatformId, Playlist, PlaylistSummary, Track } from '@fm/shared';
import { trackKey } from '@fm/shared';
import { JsonStore } from '../core/store.js';
import { Errors } from '../core/errors.js';
import { log } from '../core/logger.js';

const logger = log.child('library');

/** 本地保存的歌单，比 Playlist 多几个来源与时间字段 */
export interface StoredPlaylist extends Playlist {
  savedAt: number;
  updatedAt: number;
  /** 从哪来的 */
  sourceKind: 'url' | 'text' | 'file' | 'manual';
  sourceDetail?: string;
}

export interface LibraryData {
  playlists: StoredPlaylist[];
}

const store = new JsonStore<LibraryData>('library', () => ({ playlists: [] }));

/** 列表视图不带 tracks，避免把几千首歌一次性推给前端 */
export function listPlaylists(): (PlaylistSummary & {
  savedAt: number;
  updatedAt: number;
  sourceKind: StoredPlaylist['sourceKind'];
  localKey: string;
})[] {
  return store
    .get()
    .playlists.map((p) => ({
      id: p.id,
      platform: p.platform,
      name: p.name,
      ...(p.cover ? { cover: p.cover } : {}),
      ...(p.creator ? { creator: p.creator } : {}),
      trackCount: p.tracks.length,
      ...(p.description ? { description: p.description } : {}),
      ...(p.webUrl ? { webUrl: p.webUrl } : {}),
      savedAt: p.savedAt,
      updatedAt: p.updatedAt,
      sourceKind: p.sourceKind,
      localKey: localKey(p.platform, p.id),
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** 同一平台下 ID 唯一，跨平台可能撞号，所以本地键带上平台前缀 */
export function localKey(platform: PlatformId, id: string): string {
  return `${platform}:${id}`;
}

export function getPlaylist(key: string): StoredPlaylist {
  const found = store.get().playlists.find((p) => localKey(p.platform, p.id) === key);
  if (!found) throw Errors.notFound(`歌单 ${key} 不在本地歌单库里`);
  return found;
}

export function savePlaylist(
  playlist: Playlist,
  source: { kind: StoredPlaylist['sourceKind']; detail?: string },
): StoredPlaylist {
  const key = localKey(playlist.platform, playlist.id);
  const now = Date.now();
  let saved!: StoredPlaylist;

  store.update((data) => {
    const list = [...data.playlists];
    const idx = list.findIndex((p) => localKey(p.platform, p.id) === key);

    saved = {
      ...playlist,
      // 存进来先去一遍重，同一首歌在歌单里出现两次没有意义
      tracks: dedupe(playlist.tracks),
      savedAt: idx >= 0 ? list[idx]!.savedAt : now,
      updatedAt: now,
      sourceKind: source.kind,
      ...(source.detail ? { sourceDetail: source.detail } : {}),
    };

    if (idx >= 0) list[idx] = saved;
    else list.push(saved);
    return { ...data, playlists: list };
  });

  logger.info(`保存歌单「${saved.name}」${saved.tracks.length} 首`);
  return saved;
}

export function deletePlaylist(key: string): boolean {
  let removed = false;
  store.update((data) => {
    const next = data.playlists.filter((p) => {
      const hit = localKey(p.platform, p.id) === key;
      if (hit) removed = true;
      return !hit;
    });
    return { ...data, playlists: next };
  });
  return removed;
}

export function renamePlaylist(key: string, name: string): StoredPlaylist {
  const trimmed = name.trim();
  if (!trimmed) throw Errors.badRequest('歌单名不能为空');
  let out!: StoredPlaylist;
  store.update((data) => ({
    ...data,
    playlists: data.playlists.map((p) => {
      if (localKey(p.platform, p.id) !== key) return p;
      out = { ...p, name: trimmed, updatedAt: Date.now() };
      return out;
    }),
  }));
  if (!out) throw Errors.notFound(`歌单 ${key} 不存在`);
  return out;
}

/** 从歌单里移除若干首，前端勾掉不想要的歌之后用 */
export function removeTracks(key: string, trackKeys: string[]): StoredPlaylist {
  const drop = new Set(trackKeys);
  let out!: StoredPlaylist;
  store.update((data) => ({
    ...data,
    playlists: data.playlists.map((p) => {
      if (localKey(p.platform, p.id) !== key) return p;
      out = {
        ...p,
        tracks: p.tracks.filter((t) => !drop.has(trackKey(t))),
        updatedAt: Date.now(),
      };
      return out;
    }),
  }));
  if (!out) throw Errors.notFound(`歌单 ${key} 不存在`);
  return out;
}

/** 往已有歌单里追加，用于「把搜索结果加入歌单」 */
export function appendTracks(key: string, tracks: Track[]): StoredPlaylist {
  let out!: StoredPlaylist;
  store.update((data) => ({
    ...data,
    playlists: data.playlists.map((p) => {
      if (localKey(p.platform, p.id) !== key) return p;
      out = { ...p, tracks: dedupe([...p.tracks, ...tracks]), updatedAt: Date.now() };
      return out;
    }),
  }));
  if (!out) throw Errors.notFound(`歌单 ${key} 不存在`);
  return out;
}

/** 新建一个空的本地歌单 */
export function createLocalPlaylist(name: string, tracks: Track[] = []): StoredPlaylist {
  const id = `own-${Date.now().toString(36)}`;
  return savePlaylist(
    {
      id,
      platform: 'local',
      name: name.trim() || '未命名歌单',
      trackCount: tracks.length,
      tracks,
    },
    { kind: 'manual' },
  );
}

/**
 * 去重。
 * 同平台同 ID 直接判重；本地导入的没有可靠 ID，就用「歌名 + 歌手」判。
 */
function dedupe(tracks: Track[]): Track[] {
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const t of tracks) {
    const key =
      t.platform === 'local'
        ? `local:${t.title.toLowerCase()}:${t.artists.join(',').toLowerCase()}`
        : trackKey(t);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

export function flushLibrary(): void {
  store.flush();
}
