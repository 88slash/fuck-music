import { api } from './api.ts';
import { applySyncedPlaylists, getAllRawLocalPlaylists } from './local-library.ts';

const SYNC_KEY_STORAGE = 'fm_playlist_sync_key';
const SYNC_REV_STORAGE = 'fm_playlist_sync_rev';

let syncTimer: number | undefined;
let inflight: Promise<{ rev: number; activeCount: number; mergedCount: number }> | null = null;

export function getSyncKey(): string {
  try {
    return localStorage.getItem(SYNC_KEY_STORAGE)?.trim() ?? '';
  } catch {
    return '';
  }
}

export function setSyncKey(key: string): void {
  const trimmed = key.trim();
  const prev = getSyncKey();
  try {
    if (trimmed) {
      localStorage.setItem(SYNC_KEY_STORAGE, trimmed);
      // 更换同步码时重置本地 rev，触发一次无损双向合并
      if (trimmed !== prev) {
        localStorage.setItem(SYNC_REV_STORAGE, '0');
      }
    } else {
      localStorage.removeItem(SYNC_KEY_STORAGE);
      localStorage.removeItem(SYNC_REV_STORAGE);
    }
  } catch {
    // ignore
  }
}

export function getLastSyncRev(): number {
  try {
    const raw = localStorage.getItem(SYNC_REV_STORAGE);
    const n = raw ? parseInt(raw, 10) : 0;
    return Number.isFinite(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

function setLastSyncRev(rev: number): void {
  try {
    localStorage.setItem(SYNC_REV_STORAGE, String(rev));
  } catch {
    // ignore
  }
}

export async function syncPlaylistsNow(
  explicitKey?: string,
): Promise<{ rev: number; activeCount: number; mergedCount: number }> {
  const key = (explicitKey ?? getSyncKey()).trim();
  if (!key) {
    throw new Error('请先填写 4 位以上的同步码');
  }

  if (inflight) return inflight;

  inflight = (async () => {
    const localRecords = await getAllRawLocalPlaylists();
    const sinceRev = explicitKey && explicitKey.trim() !== getSyncKey() ? 0 : getLastSyncRev();
    const res = await api.syncPullPush(key, {
      sinceRev,
      playlists: localRecords,
    });
    await applySyncedPlaylists(res.playlists);
    setLastSyncRev(res.rev);
    const activeCount = res.playlists.filter((p) => !p.deletedAt).length;
    return { rev: res.rev, activeCount, mergedCount: res.mergedCount };
  })().finally(() => {
    inflight = null;
  });

  return inflight;
}

/** 歌单增删改后静默防抖触发同步，不影响页面操作流畅度 */
export function schedulePlaylistSync(): void {
  if (!getSyncKey()) return;
  if (syncTimer) window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => {
    syncTimer = undefined;
    void syncPlaylistsNow().catch((err) => {
      console.warn('后台歌单同步失败:', err);
    });
  }, 800);
}
