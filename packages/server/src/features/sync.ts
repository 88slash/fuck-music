import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SyncPlaylistRecord, SyncPullPushRequest, SyncPullPushResponse, Track } from '@fm/shared';
import { trackKey } from '@fm/shared';
import { SYNC_DIR } from '../core/paths.js';
import { Errors } from '../core/errors.js';
import { log } from '../core/logger.js';

const logger = log.child('sync');

/** 软删除墓碑保留时长（30 天），足够离线设备上线后接收删除事件 */
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface SyncSpaceData {
  rev: number;
  updatedAt: number;
  playlists: Record<string, SyncPlaylistRecord>;
}

/** 校验同步码并映射为安全的空间文件名（仅存 SHA-256 哈希，不存明文） */
export function normalizeSyncSpaceId(syncKey: string | undefined | null): string {
  const trimmed = (syncKey ?? '').trim();
  if (trimmed.length < 4 || trimmed.length > 128) {
    throw Errors.badRequest('同步码长度需在 4 到 128 个字符之间', '请在设置中填写有效的歌单同步码。');
  }
  return createHash('sha256').update(`fm-sync-space:${trimmed}`).digest('hex').slice(0, 32);
}

function spaceFilePath(spaceId: string): string {
  return join(SYNC_DIR, `${spaceId}.json`);
}

function readSpace(spaceId: string): SyncSpaceData {
  const file = spaceFilePath(spaceId);
  try {
    if (!existsSync(file)) {
      return { rev: 0, updatedAt: 0, playlists: {} };
    }
    const raw = readFileSync(file, 'utf8');
    if (!raw.trim()) return { rev: 0, updatedAt: 0, playlists: {} };
    const parsed = JSON.parse(raw) as Partial<SyncSpaceData>;
    return {
      rev: typeof parsed.rev === 'number' ? parsed.rev : 0,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
      playlists: parsed.playlists && typeof parsed.playlists === 'object' ? parsed.playlists : {},
    };
  } catch (err) {
    logger.warn(`读取同步空间 ${spaceId} 失败，初始化为空:`, err);
    return { rev: 0, updatedAt: 0, playlists: {} };
  }
}

function writeSpace(spaceId: string, data: SyncSpaceData): void {
  const file = spaceFilePath(spaceId);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  renameSync(tmp, file);
}

function dedupeTracks(tracks: Track[]): Track[] {
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const t of tracks) {
    const k =
      t.platform === 'local'
        ? `local:${t.title.toLowerCase()}:${t.artists.join(',').toLowerCase()}`
        : trackKey(t);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

function trackSignature(tracks: Track[]): string {
  return tracks.map((t) => trackKey(t)).join('|');
}

function latestCover(tracks: Track[], fallback?: string): string | undefined {
  for (let i = tracks.length - 1; i >= 0; i -= 1) {
    const c = tracks[i]?.cover?.trim();
    if (c) return c;
  }
  return fallback;
}

function normalizeRecord(raw: SyncPlaylistRecord, rev: number): SyncPlaylistRecord {
  const key = (raw.localKey || `${raw.platform}:${raw.id}`).trim();
  const isDeleted = typeof raw.deletedAt === 'number' && raw.deletedAt > 0;
  const tracks = isDeleted ? [] : dedupeTracks(raw.tracks ?? []);
  const cover = isDeleted ? undefined : latestCover(tracks, raw.cover);
  const now = Date.now();
  const savedAt = typeof raw.savedAt === 'number' && raw.savedAt > 0 ? raw.savedAt : now;
  const updatedAt = typeof raw.updatedAt === 'number' && raw.updatedAt > 0 ? raw.updatedAt : savedAt;

  return {
    id: raw.id,
    platform: raw.platform,
    name: raw.name?.trim() || '未命名歌单',
    ...(cover ? { cover } : {}),
    ...(raw.creator ? { creator: raw.creator } : {}),
    ...(raw.description ? { description: raw.description } : {}),
    ...(raw.webUrl ? { webUrl: raw.webUrl } : {}),
    tracks,
    trackCount: tracks.length,
    localKey: key,
    savedAt,
    updatedAt,
    sourceKind: raw.sourceKind ?? 'manual',
    ...(raw.sourceDetail ? { sourceDetail: raw.sourceDetail } : {}),
    ...(isDeleted ? { deletedAt: raw.deletedAt } : {}),
    rev,
  };
}

/** 轻量查询某同步空间的当前状态（便于客户端判断是否需要同步） */
export function getSyncSpaceStatus(syncKey: string): {
  rev: number;
  updatedAt: number;
  playlistCount: number;
} {
  const spaceId = normalizeSyncSpaceId(syncKey);
  const space = readSpace(spaceId);
  const activeCount = Object.values(space.playlists).filter((p) => !p.deletedAt).length;
  return {
    rev: space.rev,
    updatedAt: space.updatedAt,
    playlistCount: activeCount,
  };
}

/**
 * 歌单双向合并：
 * - 单边改动（server.rev <= sinceRev）完全尊重客户端结果（支持正常删歌、改名、重排）；
 * - 真正发生双端离线并发编辑同一歌单，或首次同步（sinceRev === 0）时，对曲目做无损并集去重；
 * - 删除操作通过 deletedAt 软删除传播，30 天后自动清理过期墓碑。
 */
export function pullPushSyncSpace(syncKey: string, req: SyncPullPushRequest): SyncPullPushResponse {
  const spaceId = normalizeSyncSpaceId(syncKey);
  const space = readSpace(spaceId);
  const now = Date.now();
  const sinceRev = typeof req.sinceRev === 'number' && req.sinceRev > 0 ? req.sinceRev : 0;

  let changed = false;
  let mergedCount = 0;

  // 1. 清理超期软删除墓碑
  for (const [k, rec] of Object.entries(space.playlists)) {
    if (rec.deletedAt && now - rec.deletedAt > TOMBSTONE_TTL_MS) {
      delete space.playlists[k];
      changed = true;
    }
  }

  const nextRev = space.rev + 1;

  // 2. 逐歌单合并客户端提交的记录
  for (const incoming of req.playlists) {
    const key = (incoming.localKey || `${incoming.platform}:${incoming.id}`).trim();
    if (!key) continue;

    const existing = space.playlists[key];
    if (!existing) {
      // 超期已久的历史墓碑无需再写入
      if (incoming.deletedAt && now - incoming.deletedAt > TOMBSTONE_TTL_MS) continue;
      space.playlists[key] = normalizeRecord({ ...incoming, localKey: key }, nextRev);
      changed = true;
      mergedCount += 1;
      continue;
    }

    const clientDeleted = Boolean(incoming.deletedAt);
    const serverDeleted = Boolean(existing.deletedAt);
    const clientTs = Math.max(incoming.updatedAt || 0, incoming.deletedAt || 0);
    const serverTs = Math.max(existing.updatedAt || 0, existing.deletedAt || 0);

    // 情况 A：任一方为删除状态，按最新时间戳胜出
    if (clientDeleted || serverDeleted) {
      if (clientTs > serverTs) {
        space.playlists[key] = normalizeRecord({ ...incoming, localKey: key }, nextRev);
        changed = true;
        mergedCount += 1;
      }
      continue;
    }

    // 情况 B：双方均有效
    const serverPlRev = existing.rev ?? space.rev;
    const incomingDeduped = dedupeTracks(incoming.tracks ?? []);
    const sameContent =
      existing.name === (incoming.name?.trim() || existing.name) &&
      trackSignature(existing.tracks) === trackSignature(incomingDeduped);

    if (sameContent) continue;

    // B1. 自客户端上次同步以来，服务端该歌单没有被其他端改过 -> 信任客户端（可正确删除单曲）
    if (sinceRev > 0 && serverPlRev <= sinceRev) {
      if (incoming.updatedAt >= existing.updatedAt) {
        space.playlists[key] = normalizeRecord(
          {
            ...existing,
            ...incoming,
            localKey: key,
            savedAt: Math.min(existing.savedAt, incoming.savedAt || existing.savedAt),
          },
          nextRev,
        );
        changed = true;
        mergedCount += 1;
      }
      continue;
    }

    // B2. 首次绑定同步（sinceRev === 0）或离线双端并发修改同一歌单 -> 无损并集去重合并
    const clientNewer = incoming.updatedAt >= existing.updatedAt;
    const primary = clientNewer ? incoming : existing;
    const secondary = clientNewer ? existing : incoming;
    const unionTracks = dedupeTracks([...(primary.tracks ?? []), ...(secondary.tracks ?? [])]);
    const mergedName = primary.name?.trim() || secondary.name?.trim() || '未命名歌单';

    const reallyChanged =
      mergedName !== existing.name || trackSignature(unionTracks) !== trackSignature(existing.tracks);

    if (reallyChanged) {
      space.playlists[key] = normalizeRecord(
        {
          ...secondary,
          ...primary,
          localKey: key,
          name: mergedName,
          tracks: unionTracks,
          savedAt: Math.min(existing.savedAt, incoming.savedAt || existing.savedAt),
          updatedAt: Math.max(existing.updatedAt, incoming.updatedAt || 0, now),
        },
        nextRev,
      );
      changed = true;
      mergedCount += 1;
    }
  }

  if (changed) {
    space.rev = nextRev;
    space.updatedAt = now;
    writeSpace(spaceId, space);
    logger.info(`同步空间 ${spaceId.slice(0, 8)} 更新至 rev=${space.rev}（合并 ${mergedCount} 个歌单）`);
  }

  const allPlaylists = Object.values(space.playlists).sort((a, b) => b.updatedAt - a.updatedAt);

  return {
    rev: space.rev,
    serverTime: now,
    playlists: allPlaylists,
    mergedCount,
  };
}
