import type { PlatformId, Playlist, PlaylistSummary, SyncPlaylistRecord, Track } from '@fm/shared';
import { trackKey } from '@fm/shared';

export interface StoredPlaylist extends Playlist {
  savedAt: number;
  updatedAt: number;
  sourceKind: 'url' | 'text' | 'file' | 'manual';
  sourceDetail?: string;
  localKey: string;
  deletedAt?: number;
  rev?: number;
}

const DB_NAME = 'fm_library_db';
const DB_VERSION = 1;
const STORE_NAME = 'playlists';

function openLibraryDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      return reject(new Error('当前浏览器不支持 IndexedDB 本地存储'));
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'localKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function localKey(platform: PlatformId, id: string): string {
  return `${platform}:${id}`;
}

function dedupeTracks(tracks: Track[]): Track[] {
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const t of tracks) {
    const k = trackKey(t);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(t);
    }
  }
  return out;
}

/** 获取歌单中最近一次添加且具有有效封面的歌曲封面 */
export function getLatestCover(tracks?: Track[]): string | undefined {
  if (!tracks || !tracks.length) return undefined;
  for (let i = tracks.length - 1; i >= 0; i--) {
    const c = tracks[i]?.cover?.trim();
    if (c) return c;
  }
  return undefined;
}

/** 获取所有本地歌单摘要列表，按更新时间倒序排列 */
export async function listLocalPlaylists(): Promise<
  (PlaylistSummary & {
    savedAt: number;
    updatedAt: number;
    sourceKind: StoredPlaylist['sourceKind'];
    localKey: string;
  })[]
> {
  try {
    const db = await openLibraryDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const all = ((req.result as StoredPlaylist[]) || []).filter((p) => !p.deletedAt);
        const summaries = all.map((p) => {
          const cover = getLatestCover(p.tracks) || p.cover;
          return {
            id: p.id,
            platform: p.platform,
            name: p.name,
            ...(cover ? { cover } : {}),
            ...(p.creator ? { creator: p.creator } : {}),
            trackCount: p.tracks?.length || 0,
            ...(p.description ? { description: p.description } : {}),
            ...(p.webUrl ? { webUrl: p.webUrl } : {}),
            savedAt: p.savedAt,
            updatedAt: p.updatedAt,
            sourceKind: p.sourceKind,
            localKey: p.localKey,
          };
        });
        summaries.sort((a, b) => b.updatedAt - a.updatedAt);
        resolve(summaries);
      };
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.error('读取本地歌单失败', err);
    return [];
  }
}

/** 获取单个本地歌单完整详情 */
export async function getLocalPlaylist(key: string): Promise<StoredPlaylist> {
  const db = await openLibraryDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(key);
    req.onsuccess = () => {
      const p = req.result as StoredPlaylist | undefined;
      if (!p || p.deletedAt) {
        return reject(new Error(`歌单未找到: ${key}`));
      }
      const cover = getLatestCover(p.tracks) || p.cover;
      if (cover) {
        p.cover = cover;
      }
      resolve(p);
    };
    req.onerror = () => reject(req.error);
  });
}

/** 保存或更新歌单到当前浏览器本地 */
export async function saveLocalPlaylist(
  playlist: Playlist,
  source: { kind: StoredPlaylist['sourceKind']; detail?: string },
): Promise<StoredPlaylist> {
  const key = localKey(playlist.platform, playlist.id);
  const now = Date.now();
  let existing: StoredPlaylist | null = null;
  try {
    existing = await getLocalPlaylist(key);
  } catch {
    // 首次创建
  }

  const tracks = dedupeTracks(playlist.tracks || []);
  const cover = getLatestCover(tracks) || playlist.cover;

  const stored: StoredPlaylist = {
    ...playlist,
    ...(cover ? { cover } : {}),
    tracks,
    trackCount: tracks.length,
    savedAt: existing ? existing.savedAt : now,
    updatedAt: now,
    sourceKind: source.kind,
    ...(source.detail ? { sourceDetail: source.detail } : {}),
    localKey: key,
  };

  const db = await openLibraryDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(stored);
    req.onsuccess = () => resolve(stored);
    req.onerror = () => reject(req.error);
  });
}

/** 创建自定义本地歌单 */
export async function createLocalPlaylist(name: string, tracks: Track[] = []): Promise<{ playlist: Playlist; localKey: string }> {
  const id = `local_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const key = localKey('local' as PlatformId, id);
  const now = Date.now();
  const dedupedTracks = dedupeTracks(tracks);
  const cover = getLatestCover(dedupedTracks);
  const stored: StoredPlaylist = {
    id,
    platform: 'local' as PlatformId,
    name: name.trim() || '新歌单',
    ...(cover ? { cover } : {}),
    tracks: dedupedTracks,
    trackCount: dedupedTracks.length,
    savedAt: now,
    updatedAt: now,
    sourceKind: 'manual',
    localKey: key,
  };

  const db = await openLibraryDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(stored);
    req.onsuccess = () => resolve({ playlist: stored, localKey: key });
    req.onerror = () => reject(req.error);
  });
}

/** 重命名本地歌单 */
export async function renameLocalPlaylist(key: string, name: string): Promise<StoredPlaylist> {
  const p = await getLocalPlaylist(key);
  p.name = name.trim() || p.name;
  p.updatedAt = Date.now();

  const db = await openLibraryDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(p);
    req.onsuccess = () => resolve(p);
    req.onerror = () => reject(req.error);
  });
}

/** 删除本地歌单（记录软删除时间戳供多端同步传播） */
export async function deleteLocalPlaylist(key: string): Promise<{ removed: boolean }> {
  const db = await openLibraryDB();
  let existing: StoredPlaylist | undefined;
  try {
    existing = await new Promise<StoredPlaylist | undefined>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result as StoredPlaylist | undefined);
      req.onerror = () => resolve(undefined);
    });
  } catch {
    existing = undefined;
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const now = Date.now();
    const req = existing
      ? store.put({
          ...existing,
          tracks: [],
          trackCount: 0,
          updatedAt: now,
          deletedAt: now,
        } satisfies StoredPlaylist)
      : store.delete(key);
    req.onsuccess = () => resolve({ removed: true });
    req.onerror = () => reject(req.error);
  });
}

/** 读取全部本地歌单（含软删除墓碑），专供多端同步引擎使用 */
export async function getAllRawLocalPlaylists(): Promise<SyncPlaylistRecord[]> {
  try {
    const db = await openLibraryDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as SyncPlaylistRecord[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

/** 将服务端合并结果写回本地 IndexedDB */
export async function applySyncedPlaylists(records: SyncPlaylistRecord[]): Promise<void> {
  const db = await openLibraryDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.clear();
    for (const rec of records) {
      store.put(rec);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** 向本地歌单添加歌曲 */
export async function addTracksToLocalPlaylist(
  key: string,
  tracks: Track[],
): Promise<{ playlist: Playlist; added: number }> {
  const p = await getLocalPlaylist(key);
  const initialCount = p.tracks.length;
  p.tracks = dedupeTracks([...p.tracks, ...tracks]);
  p.trackCount = p.tracks.length;
  p.updatedAt = Date.now();
  // 歌单封面用最近一次添加的音乐的封面
  const cover = getLatestCover(p.tracks);
  if (cover) {
    p.cover = cover;
  }
  const added = p.tracks.length - initialCount;

  const db = await openLibraryDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(p);
    req.onsuccess = () => resolve(p);
    req.onerror = () => reject(req.error);
  });

  return { playlist: p, added };
}

/** 从本地歌单移除歌曲 */
export async function removeTracksFromLocalPlaylist(key: string, trackKeys: string[]): Promise<Playlist> {
  const p = await getLocalPlaylist(key);
  const removeSet = new Set(trackKeys);
  p.tracks = p.tracks.filter((t) => !removeSet.has(trackKey(t)) && !removeSet.has(t.id));
  p.trackCount = p.tracks.length;
  p.updatedAt = Date.now();
  // 重新同步最近有效封面
  p.cover = getLatestCover(p.tracks);

  const db = await openLibraryDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(p);
    req.onsuccess = () => resolve(p);
    req.onerror = () => reject(req.error);
  });

  return p;
}

function csvCell(v: string): string {
  if (v.includes(',') || v.includes('"') || v.includes('\n') || v.includes('\r')) {
    return `"${v.replace(/"/g, '""')}"`;
  }
  return v;
}

/** 纯前端客户端导出歌单 */
export function exportLocalPlaylist(
  playlist: Playlist,
  format: 'json' | 'csv' | 'm3u' | 'txt',
): { blob: Blob; filename: string } {
  let body = '';
  let mime = 'text/plain';
  const ext = format;
  const safeName = playlist.name.replace(/[/\\?%*:|"<>]/g, '_').trim() || 'playlist';

  switch (format) {
    case 'json':
      body = JSON.stringify(playlist, null, 2);
      mime = 'application/json';
      break;
    case 'csv': {
      const rows = [
        ['歌名', '歌手', '专辑', '时长(秒)', '平台', '平台ID', '链接'],
        ...playlist.tracks.map((t) => [
          t.title,
          t.artists.join(' / '),
          t.album ?? '',
          String(Math.round((t.durationMs ?? 0) / 1000)),
          t.platform,
          t.id,
          t.webUrl ?? '',
        ]),
      ];
      body = '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
      mime = 'text/csv';
      break;
    }
    case 'm3u': {
      const lines = ['#EXTM3U', `#PLAYLIST:${playlist.name}`];
      for (const t of playlist.tracks) {
        const sec = Math.round((t.durationMs ?? 0) / 1000) || -1;
        lines.push(`#EXTINF:${sec},${t.artists.join(' / ')} - ${t.title}`);
        lines.push(String(t.extra?.localPath || t.webUrl || `${t.artists.join(' / ')} - ${t.title}`));
      }
      body = lines.join('\n');
      mime = 'audio/x-mpegurl';
      break;
    }
    case 'txt':
      body = playlist.tracks.map((t) => `${t.artists.join(' / ')} - ${t.title}`).join('\n');
      mime = 'text/plain';
      break;
  }

  const blob = new Blob([body], { type: `${mime};charset=utf-8` });
  return { blob, filename: `${safeName}.${ext}` };
}
