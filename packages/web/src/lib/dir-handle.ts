import type { Track, Quality } from '@fm/shared';
import { api } from './api.ts';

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
  return name.replace(/[/\\?%*:|"<>]/g, '_').trim();
}

/**
 * 将一首歌曲直接下载保存到用户的当前电脑上：
 * 1. 若提供了 dirHandle 或能获取到本地文件夹句柄，直接写入该本地文件夹；
 * 2. 否则触发浏览器原生下载流（保存到电脑默认下载目录）。
 */
export async function downloadTrackToClient(
  track: Track,
  quality?: Quality,
  prepickedDir?: FileSystemDirectoryHandle | null,
  options?: {
    onProgress?: (progress: number, receivedBytes: number, totalBytes: number, speedBps: number) => void;
    signal?: AbortSignal;
  },
): Promise<{ ok: boolean; filename: string; error?: string }> {
  try {
    // 1. 请求服务端解析真实音频与流地址
    const res = await api.resolveTrack(track, quality);
    if (!res || !res.streamUrl) {
      return { ok: false, filename: track.title, error: '未能解析到可用的音频流' };
    }
    const ext = res.source?.format || 'mp3';
    const artistStr = (track.artists || []).join('、') || '群星';
    const filename = sanitizeFileName(`${artistStr} - ${track.title}.${ext}`);
    const streamUrl = `${res.streamUrl}&download=1&filename=${encodeURIComponent(filename)}`;

    // 2. 检查本地文件夹读写句柄
    const dirHandle = prepickedDir ?? (await getStoredDownloadDirHandle());

    const fetchRes = await fetch(streamUrl, { signal: options?.signal });
    if (!fetchRes.ok || !fetchRes.body) {
      throw new Error(`获取音频流失败 (HTTP ${fetchRes.status})`);
    }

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

    // 3. 降级方式：如果 dirHandle 无法写入或不存在，流式收集 chunks 转为 Blob 原生下载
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

    const blob = new Blob(chunks, { type: 'audio/mpeg' });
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
