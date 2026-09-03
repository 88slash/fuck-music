import { createWriteStream, existsSync, statSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { Agent, ProxyAgent, fetch as undiciFetch, type Dispatcher } from 'undici';
import { Errors } from '../core/errors.js';
import { getSettings } from '../core/settings.js';
import { log } from '../core/logger.js';

const logger = log.child('downloader');

export interface DownloadProgress {
  receivedBytes: number;
  totalBytes: number;
  /** 瞬时速度，字节/秒 */
  speedBps: number;
  /** 0-100，总大小未知时为 -1 */
  percent: number;
}

export interface DownloadOptions {
  url: string;
  /** 最终落盘路径 */
  dest: string;
  headers?: Record<string, string>;
  /** 平台声明的大小，用于校验下载是否完整 */
  expectedSize?: number;
  onProgress?: (p: DownloadProgress) => void;
  signal?: AbortSignal;
  /** 允许断点续传，默认开 */
  resume?: boolean;
  timeoutMs?: number;
}

export interface DownloadResult {
  path: string;
  bytes: number;
  /** 是否是接着上次的进度下完的 */
  resumed: boolean;
  contentType?: string;
}

/**
 * 下载专用 dispatcher。
 * 和 core/http.ts 分开是因为这里要长连接跑几十兆，
 * bodyTimeout 必须关掉，headersTimeout 也要放宽。
 */
let dispatcher: Dispatcher | null = null;
let dispatcherProxy: string | null | undefined;

function getDispatcher(): Dispatcher {
  const proxy = getSettings().proxy?.trim() || null;
  if (dispatcher && dispatcherProxy === proxy) return dispatcher;
  dispatcher?.close?.().catch(() => {});
  dispatcherProxy = proxy;
  dispatcher = proxy
    ? new ProxyAgent({ uri: proxy, connectTimeout: 20_000, headersTimeout: 60_000, bodyTimeout: 0 })
    : new Agent({ connectTimeout: 20_000, headersTimeout: 60_000, bodyTimeout: 0 });
  return dispatcher;
}

export function resetDownloadDispatcher(): void {
  dispatcher?.close?.().catch(() => {});
  dispatcher = null;
  dispatcherProxy = undefined;
}

/**
 * 下载一个文件。
 *
 * 落盘策略：先写 dest + ".part"，全部写完再 rename 到 dest。
 * 这样中途被杀进程不会留下一个看起来正常、实际截断的音频文件 ——
 * 那种文件最讨厌，播放器能打开但放到一半就断。
 */
export async function downloadFile(opts: DownloadOptions): Promise<DownloadResult> {
  const partPath = `${opts.dest}.part`;
  mkdirSync(dirname(opts.dest), { recursive: true });

  // 已有 .part 且服务端支持 Range 时接着下
  let startAt = 0;
  const allowResume = opts.resume !== false;
  if (allowResume && existsSync(partPath)) {
    const size = statSync(partPath).size;
    // 太小就不值得续传，重下更省事
    if (size > 64 * 1024) startAt = size;
    else safeUnlink(partPath);
  }

  const headers: Record<string, string> = { ...opts.headers };
  if (startAt > 0) headers['range'] = `bytes=${startAt}-`;

  const controller = new AbortController();
  const onAbort = () => controller.abort(opts.signal?.reason ?? new Error('下载被取消'));
  opts.signal?.addEventListener('abort', onAbort, { once: true });

  // 整体超时兜底：默认 10 分钟，慢速网络下的大 flac 也够
  const overallTimeout = setTimeout(
    () => controller.abort(new Error('下载超时')),
    opts.timeoutMs ?? 10 * 60 * 1000,
  );

  try {
    const res = await undiciFetch(opts.url, {
      method: 'GET',
      headers,
      dispatcher: getDispatcher(),
      signal: controller.signal,
      redirect: 'follow',
    } as Parameters<typeof undiciFetch>[1]);

    if (res.status === 416) {
      // 服务端说范围不对，说明 .part 已经是完整的或已失效，删了重来
      safeUnlink(partPath);
      opts.signal?.removeEventListener('abort', onAbort);
      clearTimeout(overallTimeout);
      return downloadFile({ ...opts, resume: false });
    }
    if (res.status >= 400) {
      throw Errors.upstream(
        `下载失败 HTTP ${res.status}`,
        res.status === 403
          ? '音源地址通常带时效签名，过期后会返回 403。重新解析一次即可。'
          : undefined,
      );
    }
    if (!res.body) throw Errors.upstream('响应里没有数据流');

    const resumed = res.status === 206 && startAt > 0;
    if (startAt > 0 && !resumed) {
      // 服务端忽略了 Range，只能从头写
      logger.debug('服务端不支持断点续传，从头下载');
      safeUnlink(partPath);
      startAt = 0;
    }

    const contentLength = Number(res.headers.get('content-length') ?? 0);
    const totalBytes = resumed
      ? startAt + contentLength
      : contentLength || opts.expectedSize || 0;

    let received = startAt;
    let lastTick = Date.now();
    let lastBytes = received;
    let speedBps = 0;

    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        received += chunk.length;
        const now = Date.now();
        const dt = now - lastTick;
        if (dt >= 400) {
          speedBps = Math.round(((received - lastBytes) * 1000) / dt);
          lastTick = now;
          lastBytes = received;
          opts.onProgress?.({
            receivedBytes: received,
            totalBytes,
            speedBps,
            percent: totalBytes > 0 ? Math.min(99, (received / totalBytes) * 100) : -1,
          });
        }
        cb(null, chunk);
      },
    });

    const out = createWriteStream(partPath, resumed ? { flags: 'a' } : { flags: 'w' });
    await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), counter, out);

    // 长度校验：服务端给了 content-length 就必须对得上，差一个字节都算失败
    if (totalBytes > 0 && received < totalBytes) {
      throw Errors.upstream(
        `下载不完整：拿到 ${received} 字节，预期 ${totalBytes} 字节`,
        '通常是网络中断。重试会从断点接着下。',
      );
    }
    // 小于 16KB 的音频文件基本都是错误页或占位文件
    if (received < 16 * 1024) {
      safeUnlink(partPath);
      throw Errors.upstream(
        `下载到的文件只有 ${received} 字节，不是有效音频`,
        '音源地址可能已失效，或者这首歌在该平台只提供试听片段。',
      );
    }

    // 目标已存在（并发或上次残留）时先删掉，rename 在部分平台不覆盖
    if (existsSync(opts.dest)) safeUnlink(opts.dest);
    renameSync(partPath, opts.dest);

    opts.onProgress?.({
      receivedBytes: received,
      totalBytes: totalBytes || received,
      speedBps,
      percent: 100,
    });

    const contentType = res.headers.get('content-type');
    return {
      path: opts.dest,
      bytes: received,
      resumed,
      ...(contentType ? { contentType } : {}),
    };
  } catch (err) {
    // 被取消时保留 .part，下次可以接着下；其它错误也保留，重试同理
    if (controller.signal.aborted && !opts.signal?.aborted) {
      throw Errors.upstream('下载超时', '可以调低并发数或检查代理设置', err);
    }
    throw err;
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    clearTimeout(overallTimeout);
  }
}

/** 下载小文件到内存，用于封面和歌词 */
export async function downloadBuffer(
  url: string,
  headers?: Record<string, string>,
  maxBytes = 12 * 1024 * 1024,
): Promise<Buffer | null> {
  try {
    const res = await undiciFetch(url, {
      headers: headers ?? {},
      dispatcher: getDispatcher(),
      redirect: 'follow',
    } as Parameters<typeof undiciFetch>[1]);
    if (res.status >= 400 || !res.body) return null;

    const size = Number(res.headers.get('content-length') ?? 0);
    if (size > maxBytes) {
      logger.debug(`跳过过大的附件 ${url}（${size} 字节）`);
      return null;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > 0 && buf.length <= maxBytes ? buf : null;
  } catch {
    return null;
  }
}

function safeUnlink(p: string): void {
  try {
    if (existsSync(p)) unlinkSync(p);
  } catch (err) {
    logger.debug(`删除 ${p} 失败：`, err);
  }
}

/** 清理某个目录下的残留 .part 文件 */
export function cleanupPartFile(dest: string): void {
  safeUnlink(`${dest}.part`);
}
