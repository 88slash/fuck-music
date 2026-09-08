import type { Track, Quality } from '@fm/shared';
import { renderFilename, sanitizeFilename } from '@fm/shared';
import { api } from './api.ts';
import { getLocalCustomSettings } from './local-settings.ts';

const DB_NAME = 'fm_storage';
const STORE_NAME = 'handles';
const KEY_DOWNLOAD_DIR = 'download_dir_handle';
const LS_DOWNLOAD_DIR_NAME = 'fm_local_download_dir_name';

/** 打开简易 IndexedDB */
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      return reject(new Error('IndexedDB not supported'));
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** 从 IndexedDB 获取保存的本地文件夹 Handle */
export async function getStoredDownloadDirHandle(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) return null;
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(KEY_DOWNLOAD_DIR);
      req.onsuccess = async () => {
        const handle = req.result as FileSystemDirectoryHandle | undefined;
        if (!handle) return resolve(null);
        try {
          // 验证是否有读写权限
          // @ts-expect-error queryPermission 是 File System Access API 方法
          const perm = await handle.queryPermission?.({ mode: 'readwrite' });
          if (perm === 'granted') return resolve(handle);
          // @ts-expect-error requestPermission
          const reqPerm = await handle.requestPermission?.({ mode: 'readwrite' });
          if (reqPerm === 'granted') return resolve(handle);
        } catch {
          // 权限不可用
        }
        resolve(null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

/** 存储文件夹 Handle 到 IndexedDB */
export async function storeDownloadDirHandle(handle: FileSystemDirectoryHandle): Promise<void> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) return;
  try {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(handle, KEY_DOWNLOAD_DIR);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LS_DOWNLOAD_DIR_NAME, handle.name);
    }
  } catch {
    // 忽略存储失败
  }
}

/** 清理保存的 Handle */
export async function clearStoredDownloadDirHandle(): Promise<void> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) return;
  try {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(KEY_DOWNLOAD_DIR);
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(LS_DOWNLOAD_DIR_NAME);
    }
  } catch {
    // 忽略
  }
}

/** 获取保存的目录展示名称 */
export function getStoredDirName(): string {
  if (typeof localStorage === 'undefined') return '';
  return localStorage.getItem(LS_DOWNLOAD_DIR_NAME) || '';
}

/** 调用系统选择器让用户挑选本地下载文件夹 */
export async function pickDownloadDirHandle(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof window === 'undefined' || !('showDirectoryPicker' in window)) return null;
  try {
    const handle = await (window as any).showDirectoryPicker({ mode: 'readwrite' });
    if (handle) {
      await storeDownloadDirHandle(handle);
      return handle;
    }
    return null;
  } catch (err: any) {
    if (err?.name === 'AbortError') return null; // 用户主动取消选择
    throw err;
  }
}

/**
 * 确保已配置下载目录：
 * 1. 如果已配置且有效，直接返回；
 * 2. 如果未配置，立即唤起系统文件夹选择器让用户选择；
 * 3. 若用户取消，返回 canceled = true，调用方应立即终止下载，切勿下载到服务器！
 * 4. 若浏览器不支持 showDirectoryPicker，返回 isFallback = true。
 */
export async function ensureDownloadDirOrPrompt(): Promise<{
  handle: FileSystemDirectoryHandle | null;
  canceled?: boolean;
  isFallback?: boolean;
}> {
  // 1. 先检查本地是否已有可用的 Handle
  const existing = await getStoredDownloadDirHandle();
  if (existing) {
    return { handle: existing };
  }

  // 2. 若未配置，检查是否支持 File System Access API
  if (typeof window !== 'undefined' && 'showDirectoryPicker' in window) {
    try {
      const picked = await (window as any).showDirectoryPicker({ mode: 'readwrite' });
      if (picked) {
        await storeDownloadDirHandle(picked);
        return { handle: picked };
      }
      return { handle: null, canceled: true };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { handle: null, canceled: true };
      }
      // 其他错误尝试降级
    }
  }

  // 3. 浏览器不支持或被阻止，标记降级
  return { handle: null, isFallback: true };
}

/** 生成合法的文件名 */
export function sanitizeFileName(name: string): string {
  return sanitizeFilename(name);
}

/**
 * 根据用户设置的文件名模板计算文件名
 */
export function computeFilename(
  track: Track,
  format: string,
  options?: {
    index?: number;
    playlistName?: string;
    quality?: Quality;
  },
): string {
  const custom = getLocalCustomSettings();
  const template = custom.filenameTemplate?.trim() || '{artist} - {title}';
  const ext = (format || 'mp3').toLowerCase().replace(/^\./, '') || 'mp3';
  const artistStr = (track.artists || []).join('、') || '群星';

  const stemRaw = renderFilename(template, {
    title: track.title,
    artist: artistStr,
    album: track.album ?? '',
    index: options?.index !== undefined ? String(options.index).padStart(2, '0') : '',
    platform: track.platform,
    quality: options?.quality ?? '',
    playlist: options?.playlistName ?? '',
    ext,
  });

  const stem = sanitizeFilename(stemRaw || `${artistStr} - ${track.title}`);
  return `${stem}.${ext}`;
}

/**
 * 将一首歌曲直接下载保存到用户的当前电脑上：
 * 1. 优先调用服务端 /api/player/download-file，自动下载并内嵌高清封面图与 ID3 元数据标签；
 * 2. 按照用户在设置中自定义的文件名模板命名；
 * 3. 若配置了本地文件夹句柄，直接写入该本地文件夹；否则触发浏览器原生下载流。
 */
export async function downloadTrackToClient(
  track: Track,
  quality?: Quality,
  prepickedDir?: FileSystemDirectoryHandle | null,
  options?: {
    index?: number;
    playlistName?: string;
    onProgress?: (progress: number, receivedBytes: number, totalBytes: number, speedBps: number) => void;
    signal?: AbortSignal;
  },
): Promise<{ ok: boolean; filename: string; error?: string }> {
  try {
    let fetchRes: Response | null = null;
    let ext = 'mp3';

    // 1. 优先请求服务端带内嵌封面和 ID3 标签的专用下载流
    try {
      const tagRes = await fetch('/api/player/download-file', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ track, quality }),
        signal: options?.signal,
      });
      if (tagRes.ok && tagRes.body) {
        fetchRes = tagRes;
        ext = tagRes.headers.get('x-audio-format') || 'mp3';
      }
    } catch (err: any) {
      if (options?.signal?.aborted || err?.name === 'AbortError') {
        return { ok: false, filename: track.title, error: '已取消下载' };
      }
      console.warn('下载带标签音频流异常，尝试降级为原始流', err);
    }

    // 2. 降级方案：若带封面下载不可用，走原有的解析音源与流反代
    if (!fetchRes) {
      const res = await api.resolveTrack(track, quality);
      if (!res || !res.streamUrl) {
        return { ok: false, filename: track.title, error: '未能解析到可用的音频流' };
      }
      ext = res.source?.format || 'mp3';
      const streamUrl = `${res.streamUrl}&download=1`;
      fetchRes = await fetch(streamUrl, { signal: options?.signal });
      if (!fetchRes.ok || !fetchRes.body) {
        throw new Error(`获取音频流失败 (HTTP ${fetchRes.status})`);
      }
    }

    // 3. 计算符合用户设置格式的文件名
    const filename = computeFilename(track, ext, {
      index: options?.index,
      playlistName: options?.playlistName,
      quality,
    });

    // 4. 检查本地文件夹读写句柄
    const dirHandle = prepickedDir ?? (await getStoredDownloadDirHandle());

    const contentLength = fetchRes.headers.get('content-length');
    const totalBytes = contentLength ? parseInt(contentLength, 10) : 0;
    const reader = fetchRes.body.getReader();
    let receivedBytes = 0;
    let lastTime = Date.now();
    let lastReceived = 0;
    let speedBps = 0;

    if (dirHandle) {
      try {
        const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
        const writable = await fileHandle.createWritable();
        try {
          while (true) {
            if (options?.signal?.aborted) {
              await reader.cancel();
              await writable.abort();
              throw new Error('已取消下载');
            }
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              receivedBytes += value.byteLength;
              await writable.write(value);
              const now = Date.now();
              if (now - lastTime >= 300) {
                speedBps = Math.round(((receivedBytes - lastReceived) * 1000) / Math.max(1, now - lastTime));
                lastTime = now;
                lastReceived = receivedBytes;
                const progress = totalBytes > 0 ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : 50;
                options?.onProgress?.(progress, receivedBytes, totalBytes, speedBps);
              }
            }
          }
          await writable.close();
          options?.onProgress?.(100, receivedBytes, totalBytes || receivedBytes, 0);
          return { ok: true, filename };
        } catch (err: any) {
          try {
            await writable.abort();
          } catch {}
          if (options?.signal?.aborted || err?.message === '已取消下载') {
            return { ok: false, filename, error: '已取消下载' };
          }
          throw err;
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || options?.signal?.aborted) {
          return { ok: false, filename, error: '已取消下载' };
        }
        // 若写入文件夹异常，尝试降级到浏览器原生触发
        console.warn('本地文件夹写入异常，降级为浏览器下载', err);
      }
    }

    // 5. 降级方式：如果 dirHandle 无法写入或不存在，流式收集 chunks 转为 Blob 原生下载
    const chunks: Uint8Array[] = [];
    while (true) {
      if (options?.signal?.aborted) {
        await reader.cancel();
        return { ok: false, filename, error: '已取消下载' };
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        receivedBytes += value.byteLength;
        const now = Date.now();
        if (now - lastTime >= 300) {
          speedBps = Math.round(((receivedBytes - lastReceived) * 1000) / Math.max(1, now - lastTime));
          lastTime = now;
          lastReceived = receivedBytes;
          const progress = totalBytes > 0 ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : 50;
          options?.onProgress?.(progress, receivedBytes, totalBytes, speedBps);
        }
      }
    }

    const mimeType = ext === 'flac' ? 'audio/flac' : ext === 'm4a' ? 'audio/mp4' : 'audio/mpeg';
    const blob = new Blob(chunks, { type: mimeType });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
    options?.onProgress?.(100, receivedBytes, totalBytes || receivedBytes, 0);

    return { ok: true, filename };
  } catch (err: any) {
    if (options?.signal?.aborted || err?.name === 'AbortError' || err?.message === '已取消下载') {
      return { ok: false, filename: track.title, error: '已取消下载' };
    }
    return {
      ok: false,
      filename: track.title,
      error: err?.message || '音源解析或下载失败',
    };
  }
}

/**
 * 客户端批量下载多首歌曲，直接保存到当前电脑本地：
 */
export async function downloadTracksToClient(
  tracks: Track[],
  options: {
    quality?: Quality;
    playlistName?: string;
    dirHandle?: FileSystemDirectoryHandle | null;
    onProgress?: (done: number, total: number, currentTrack: Track) => void;
  } = {},
): Promise<{ total: number; successCount: number; failedCount: number }> {
  const total = tracks.length;
  let successCount = 0;
  let failedCount = 0;

  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i]!;
    options.onProgress?.(i + 1, total, track);
    try {
      const res = await downloadTrackToClient(track, options.quality, options.dirHandle);
      if (res.ok) {
        successCount++;
      } else {
        failedCount++;
      }
    } catch {
      failedCount++;
    }
  }

  return { total, successCount, failedCount };
}
