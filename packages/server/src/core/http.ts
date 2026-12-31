import { Agent, ProxyAgent, fetch as undiciFetch, type Dispatcher } from 'undici';
import { AppError, Errors } from './errors.js';
import { getSettings } from './settings.js';
import { log } from './logger.js';

const logger = log.child('http');

export const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

/* ------------------------------------------------------------------ *
 * dispatcher 缓存：代理配置变了才重建
 * ------------------------------------------------------------------ */

let cachedDispatcher: Dispatcher | null = null;
let cachedProxy: string | null | undefined;

export function getDispatcher(): Dispatcher {
  const proxy = getSettings().proxy?.trim() || null;
  if (cachedDispatcher && cachedProxy === proxy) return cachedDispatcher;

  cachedDispatcher?.close?.().catch(() => {});
  cachedProxy = proxy;
  cachedDispatcher = proxy
    ? new ProxyAgent({
        uri: proxy,
        connectTimeout: 10_000,
        headersTimeout: 20_000,
        bodyTimeout: 0,
        connections: 48,
      })
    : new Agent({
        connectTimeout: 10_000,
        headersTimeout: 20_000,
        bodyTimeout: 0,
        keepAliveTimeout: 30_000,
        keepAliveMaxTimeout: 60_000,
        connections: 64,
      });

  if (proxy) logger.info(`走代理：${proxy}`);
  return cachedDispatcher;
}

export function resetDispatcher(): void {
  cachedDispatcher?.close?.().catch(() => {});
  cachedDispatcher = null;
  cachedProxy = undefined;
}

/* ------------------------------------------------------------------ *
 * 请求
 * ------------------------------------------------------------------ */

export interface RequestOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  /** URL 查询参数，undefined 的键会被跳过 */
  query?: Record<string, string | number | boolean | undefined>;
  /** 表单体，会编码成 application/x-www-form-urlencoded */
  form?: Record<string, string | number | boolean | undefined>;
  /** JSON 体 */
  json?: unknown;
  /** 原始体 */
  body?: string;
  /** 毫秒，默认 15000 */
  timeout?: number;
  /** 失败重试次数，默认 1 */
  retries?: number;
  /** 是否跟随重定向，默认 true */
  redirect?: 'follow' | 'manual';
  signal?: AbortSignal;
}

export interface RawResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
  url: string;
}

function buildUrl(url: string, query?: RequestOptions['query']): string {
  if (!query) return url;
  const u = new URL(url);
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue;
    u.searchParams.set(k, String(v));
  }
  return u.toString();
}

export async function request(url: string, opts: RequestOptions = {}): Promise<RawResponse> {
  const retries = opts.retries ?? 1;
  const timeout = opts.timeout ?? 15_000;
  let lastErr: unknown;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const timer = new AbortController();
    const to = setTimeout(() => timer.abort(new Error(`请求超时 ${timeout}ms`)), timeout);
    // 把调用方的 signal 和超时 signal 合成一个
    const onAbort = () => timer.abort(opts.signal?.reason);
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const headers: Record<string, string> = {
        'user-agent': DESKTOP_UA,
        accept: '*/*',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        ...opts.headers,
      };

      let body: string | undefined;
      if (opts.form) {
        const sp = new URLSearchParams();
        for (const [k, v] of Object.entries(opts.form)) {
          if (v === undefined || v === null) continue;
          sp.set(k, String(v));
        }
        body = sp.toString();
        headers['content-type'] ??= 'application/x-www-form-urlencoded';
      } else if (opts.json !== undefined) {
        body = JSON.stringify(opts.json);
        headers['content-type'] ??= 'application/json';
      } else if (opts.body !== undefined) {
        body = opts.body;
      }

      const res = await undiciFetch(buildUrl(url, opts.query), {
        method: opts.method ?? (body ? 'POST' : 'GET'),
        headers,
        ...(body !== undefined ? { body } : {}),
        redirect: opts.redirect ?? 'follow',
        dispatcher: getDispatcher(),
        signal: timer.signal,
      } as Parameters<typeof undiciFetch>[1]);

      const text = await res.text();
      const outHeaders: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        outHeaders[k] = v;
      });

      return { status: res.status, headers: outHeaders, text, url: res.url || url };
    } catch (err) {
      lastErr = err;
      if (opts.signal?.aborted) throw err;
      if (attempt < retries) {
        const backoff = 400 * 2 ** attempt;
        logger.debug(`${url} 第 ${attempt + 1} 次失败，${backoff}ms 后重试`);
        await new Promise((r) => setTimeout(r, backoff));
      }
    } finally {
      clearTimeout(to);
      opts.signal?.removeEventListener('abort', onAbort);
    }
  }

  throw Errors.upstream(
    `请求失败：${url}`,
    '检查网络连通性；如果在国内访问 Spotify / Apple Music / YouTube，需要在设置里配置代理。',
    lastErr,
  );
}

/**
 * 取 JSON。
 * 顺带处理两种常见的脏返回：JSONP 包裹，以及前面带 BOM / 空白。
 */
export async function getJson<T = unknown>(url: string, opts: RequestOptions = {}): Promise<T> {
  const res = await request(url, opts);

  if (res.status === 401 || res.status === 403) {
    throw Errors.needAuth(`平台返回 ${res.status}，需要登录态：${url}`);
  }
  if (res.status >= 400) {
    throw Errors.upstream(`平台返回 ${res.status}：${url}`, res.text.slice(0, 200));
  }

  return parseLooseJson<T>(res.text, url);
}

export function parseLooseJson<T>(text: string, from = ''): T {
  let s = text.replace(/^\uFEFF/, '').trim();
  if (!s) throw Errors.upstream(`平台返回了空响应${from ? `：${from}` : ''}`);

  // JSONP: callback({...}) / jQuery123({...});
  const jsonp = /^[\w$.]+\s*\(([\s\S]*)\)\s*;?$/.exec(s);
  if (jsonp?.[1]) s = jsonp[1].trim();

  try {
    return JSON.parse(s) as T;
  } catch {
    // 兜底：抓出第一个完整的 JSON 对象或数组
    const start = s.search(/[[{]/);
    if (start >= 0) {
      const open = s[start]!;
      const close = open === '{' ? '}' : ']';
      const end = s.lastIndexOf(close);
      if (end > start) {
        try {
          return JSON.parse(s.slice(start, end + 1)) as T;
        } catch {
          /* 落到下面统一抛错 */
        }
      }
    }
    throw Errors.upstream(
      `解析平台响应失败${from ? `：${from}` : ''}`,
      `响应开头：${s.slice(0, 120)}`,
    );
  }
}

/** HEAD 探测文件大小与类型，下载前用它决定是否能断点续传 */
export async function probeUrl(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ size?: number; contentType?: string; acceptRanges: boolean; status: number }> {
  try {
    const res = await request(url, { method: 'GET', headers: { ...headers, range: 'bytes=0-0' }, retries: 0, timeout: 3_500 });
    const range = res.headers['content-range'];
    const total = range ? Number(/\/(\d+)$/.exec(range)?.[1]) : Number(res.headers['content-length']);
    return {
      ...(Number.isFinite(total) && total > 0 ? { size: total } : {}),
      ...(res.headers['content-type'] ? { contentType: res.headers['content-type'] } : {}),
      acceptRanges: res.status === 206 || res.headers['accept-ranges'] === 'bytes',
      status: res.status,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw Errors.upstream(`探测下载地址失败：${url}`, undefined, err);
  }
}

/** 从 URL 或 content-type 猜扩展名 */
export function guessExtension(url: string, contentType?: string): string {
  const byType: Record<string, string> = {
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/flac': 'flac',
    'audio/x-flac': 'flac',
    'audio/mp4': 'm4a',
    'audio/m4a': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/aac': 'aac',
    'audio/ogg': 'ogg',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/webm': 'webm',
    'video/mp4': 'm4a',
  };
  const ct = contentType?.split(';')[0]?.trim().toLowerCase();
  if (ct && byType[ct]) return byType[ct]!;

  const path = (() => {
    try {
      return new URL(url).pathname;
    } catch {
      return url;
    }
  })();
  const m = /\.([a-z0-9]{2,5})$/i.exec(path);
  const ext = m?.[1]?.toLowerCase();
  if (ext && ['mp3', 'flac', 'm4a', 'aac', 'ogg', 'wav', 'ape', 'wma', 'opus', 'webm'].includes(ext)) {
    return ext;
  }
  return 'mp3';
}
