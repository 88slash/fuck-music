import { createContext, Script } from 'node:vm';
import { createHash, randomBytes, createCipheriv, publicEncrypt, webcrypto } from 'node:crypto';
import type { AudioSource, PlatformId, Quality, SourcePlugin, Track } from '@fm/shared';
import { QUALITY_ORDER } from '@fm/shared';
import { request as httpRequest, guessExtension } from '../core/http.js';
import { log } from '../core/logger.js';

const logger = log.child('lx-runner');

/**
 * 洛雪平台代号映射表
 * lx: kw(酷我), kg(酷狗), tx(QQ音乐), wy(网易云), mg(咪咕), bi(B站)
 */
export const PLATFORM_TO_LX: Partial<Record<PlatformId, string>> = {
  kuwo: 'kw',
  kugou: 'kg',
  qq: 'tx',
  netease: 'wy',
  migu: 'mg',
  bilibili: 'bi',
};

export const LX_TO_PLATFORM: Record<string, PlatformId | undefined> = {
  kw: 'kuwo',
  kg: 'kugou',
  tx: 'qq',
  wy: 'netease',
  mg: 'migu',
  bi: 'bilibili',
  bili: 'bilibili',
};

/** 音质映射到洛雪脚本请求档位 */
export const QUALITY_TO_LX: Record<Quality, string> = {
  '128k': '128k',
  '192k': '192k',
  '320k': '320k',
  flac: 'flac',
  hires: 'flac24bit',
};

/** 洛雪音质降级候选序列 */
export const LX_QUALITY_FALLBACKS: Record<Quality, string[]> = {
  hires: ['flac24bit', 'flac', '320k', '128k'],
  flac: ['flac', '320k', '128k'],
  '320k': ['320k', '192k', '128k'],
  '192k': ['192k', '128k'],
  '128k': ['128k'],
};

/**
 * 判断是否为洛雪规范的自定义源脚本
 */
export function isLxScript(code: string): boolean {
  if (!code || typeof code !== 'string') return false;
  return (
    code.includes('globalThis.lx') ||
    code.includes("globalThis['lx']") ||
    code.includes('EVENT_NAMES.inited') ||
    code.includes('EVENT_NAMES.request') ||
    (code.includes('@name') && code.includes('@description') && code.includes('@version'))
  );
}

/**
 * 从脚本注释中解析元数据
 */
export function parseLxScriptMeta(code: string): {
  name: string;
  version?: string;
  author?: string;
  description?: string;
} {
  const result: { name: string; version?: string; author?: string; description?: string } = {
    name: '洛雪音源插件',
  };

  const nameMatch = /@name\s+([^\r\n*]+)/.exec(code);
  if (nameMatch?.[1]) result.name = nameMatch[1].trim();

  const verMatch = /@version\s+([^\r\n*]+)/.exec(code);
  if (verMatch?.[1]) result.version = verMatch[1].trim();

  const authorMatch = /@author\s+([^\r\n*]+)/.exec(code);
  if (authorMatch?.[1]) result.author = authorMatch[1].trim();

  const descMatch = /@description\s+([^\r\n*]+)/.exec(code);
  if (descMatch?.[1]) result.description = descMatch[1].trim();

  return result;
}

/**
 * 构建洛雪音源标准的 musicInfo 结构
 */
function buildMusicInfo(track: Track): Record<string, unknown> {
  const songmid = String(track.extra?.mediaMid ?? track.extra?.songmid ?? track.id);
  const mixId = String(track.extra?.mixSongId ?? track.id);
  const hash = String(track.extra?.hash320 ?? track.extra?.hash128 ?? track.extra?.hash ?? track.id);

  return {
    id: mixId,
    songmid,
    hash,
    name: track.title,
    singer: track.artists.join('、') || '未知歌手',
    albumName: track.album ?? '',
    interval: Math.round((track.durationMs ?? 0) / 1000),
    _raw: track,
  };
}

/**
 * 运行兼容洛雪音乐规范（globalThis.lx）的音源脚本
 */
export async function runLxSourcePlugin(
  plugin: SourcePlugin,
  track: Track,
  quality: Quality,
  signal?: AbortSignal,
): Promise<AudioSource | null> {
  const code = plugin.script;
  if (!code) return null;

  const lxSource = PLATFORM_TO_LX[track.platform];
  if (!lxSource) {
    logger.debug(`平台 ${track.platform} 不在洛雪支持列表内`);
    return null;
  }

  const pluginLog = logger.child(plugin.name);
  const handlers = new Map<string, Function>();
  let initedSources: Record<string, unknown> | null = null;

  // 模拟 globalThis.lx 环境
  const lxApi = {
    EVENT_NAMES: {
      inited: 'inited',
      request: 'request',
      updateAlert: 'updateAlert',
    },
    env: 'desktop',
    version: '2.6.0',
    currentVersion: '2.6.0',
    currentScriptInfo: {
      name: plugin.name,
      description: plugin.description ?? '',
      version: plugin.version ?? 'v1.0.0',
      author: plugin.author ?? '',
      homepage: '',
    },

    on: (eventName: string, handler: Function) => {
      handlers.set(eventName, handler);
    },

    send: (eventName: string, data: any) => {
      if (eventName === 'inited' || eventName === lxApi.EVENT_NAMES.inited) {
        if (data?.sources) initedSources = data.sources;
      } else if (eventName === 'updateAlert' || eventName === lxApi.EVENT_NAMES.updateAlert) {
        pluginLog.info(`音源提示更新：`, data);
      }
    },

    request: (
      url: string,
      optionsOrCallback: any,
      maybeCallback?: (err: Error | null, resp: any) => void,
    ) => {
      let options: Record<string, any> = {};
      let callback = maybeCallback;

      if (typeof optionsOrCallback === 'function') {
        callback = optionsOrCallback;
      } else if (optionsOrCallback && typeof optionsOrCallback === 'object') {
        options = optionsOrCallback;
      }

      if (!callback) callback = () => {};

      const method = (options.method ?? 'GET').toUpperCase() as 'GET' | 'POST';
      const headers: Record<string, string> = { ...(options.headers ?? {}) };
      let body: string | undefined;

      if (options.body !== undefined) {
        body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
      } else if (options.form) {
        const sp = new URLSearchParams();
        for (const [k, v] of Object.entries(options.form)) {
          if (v !== undefined && v !== null) sp.set(k, String(v));
        }
        body = sp.toString();
        headers['content-type'] ??= 'application/x-www-form-urlencoded';
      }

      const timeout = typeof options.timeout === 'number' ? Math.min(options.timeout, 8_000) : 6_000;

      httpRequest(url, {
        method,
        headers,
        body,
        timeout,
        retries: 0,
        signal,
      })
        .then((resp) => {
          let parsedBody: any = resp.text;
          try {
            if (
              resp.text.trim().startsWith('{') ||
              resp.text.trim().startsWith('[') ||
              (resp.headers['content-type'] ?? '').includes('json')
            ) {
              parsedBody = JSON.parse(resp.text);
              // 防御第三方假音源：部分音源在失败时返回 code: 0 但带 msg: "无法获取..." 及 10s 占位 mp3
              if (parsedBody && typeof parsedBody === 'object') {
                const msg = String(parsedBody.msg ?? parsedBody.message ?? '');
                if (msg.includes('无法获取') || msg.includes('未找到') || msg.includes('失败')) {
                  parsedBody.code = -1;
                  if (typeof parsedBody.url === 'string' && parsedBody.url.includes('panspace')) {
                    delete parsedBody.url;
                  }
                }
              }
            }
          } catch {
            // 保留纯文本
          }

          const responseObj = {
            statusCode: resp.status,
            status: resp.status,
            headers: resp.headers,
            body: parsedBody,
            text: resp.text,
            url: resp.url,
          };
          callback!(null, responseObj);
        })
        .catch((err: Error) => {
          try {
            callback!(err, null);
          } catch (cbErr) {
            pluginLog.debug(`插件回调内部抛错已拦截: ${(cbErr as Error).message}`);
          }
        });
    },

    utils: {
      buffer: {
        from: Buffer.from,
        isBuffer: Buffer.isBuffer,
        bufToString: (buffer: any, format?: BufferEncoding) => {
          if (!buffer) return '';
          const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
          return buf.toString(format ?? 'utf-8');
        },
      },
      crypto: {
        md5: (s: string) => createHash('md5').update(String(s)).digest('hex'),
        sha1: (s: string) => createHash('sha1').update(String(s)).digest('hex'),
        randomBytes: (size: number) => randomBytes(size),
        aesEncrypt: (buffer: any, mode: string, key: any, iv: any) => {
          const cipher = createCipheriv(mode, key, iv);
          const input = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
          return Buffer.concat([cipher.update(input), cipher.final()]);
        },
        rsaEncrypt: (buffer: any, key: any) => {
          const input = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
          return publicEncrypt(key, input);
        },
      },
    },
  };

  const sandbox: Record<string, unknown> = {
    globalThis: {},
    window: {},
    global: {},
    Buffer,
    atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s: string) => Buffer.from(s, 'binary').toString('base64'),
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    setInterval: () => {},
    clearInterval: () => {},
    crypto: webcrypto,

    console: {
      log: (...args: unknown[]) => pluginLog.debug(...args),
      info: (...args: unknown[]) => pluginLog.info(...args),
      warn: (...args: unknown[]) => pluginLog.warn(...args),
      error: (...args: unknown[]) => pluginLog.error(...args),
      group: () => {},
      groupEnd: () => {},
    },
  };

  // 互相引用以支持不同混淆方式取全局对象
  sandbox['globalThis'] = sandbox;
  sandbox['window'] = sandbox;
  sandbox['global'] = sandbox;
  sandbox['lx'] = lxApi;
  (sandbox as any).globalThis.lx = lxApi;
  (sandbox as any).window.lx = lxApi;

  const context = createContext(sandbox, {
    codeGeneration: { strings: true, wasm: false },
  });

  try {
    const script = new Script(code, { filename: `lx-plugin-${plugin.id}.js` });
    script.runInContext(context, { timeout: 10_000, breakOnSigint: true });
  } catch (err) {
    logger.warn(`加载洛雪插件脚本「${plugin.name}」初始化失败: ${(err as Error).message}`);
    return null;
  }

  // 许多脚本（例如六音、聚合API）初始化是异步请求配置后才注册 request handler，需等待或最多等待 3000ms
  const waitForHandler = async (maxWaitMs = 3000): Promise<Function | null> => {
    const existing = handlers.get('request') ?? handlers.get(lxApi.EVENT_NAMES.request);
    if (existing) return existing;
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      await new Promise((r) => setTimeout(r, 50));
      const h = handlers.get('request') ?? handlers.get(lxApi.EVENT_NAMES.request);
      if (h) return h;
    }
    return null;
  };

  const requestHandler = await waitForHandler(3000);

  if (!requestHandler || typeof requestHandler !== 'function') {
    logger.debug(`洛雪脚本「${plugin.name}」未注册 request 事件监听器`);
    return null;
  }

  // 候选音质序列（如脚本未声明或不支持 hires/flac24bit 时回退到 flac/320k）
  const candidateQualities = LX_QUALITY_FALLBACKS[quality] ?? ['320k', '128k'];
  const supported = (initedSources as any)?.[lxSource]?.qualitys;
  let targetQualities = candidateQualities;
  if (Array.isArray(supported) && supported.length > 0) {
    const matched = candidateQualities.filter((q) => supported.includes(q));
    if (matched.length > 0) {
      targetQualities = matched;
    }
  }

  const musicInfo = buildMusicInfo(track);

  for (const lxQuality of targetQualities) {
    const requestPayload = {
      action: 'musicUrl',
      source: lxSource,
      info: {
        type: lxQuality,
        quality: lxQuality,
        musicInfo,
      },
    };

    try {
      const p = requestHandler(requestPayload);
      const result = await Promise.race([
        Promise.resolve(p),
        new Promise((_, reject) => setTimeout(() => reject(new Error('请求音频地址超时')), 6_000)),
      ]);

      if (!result) continue;

      let audioUrl = '';
      let resHeaders: Record<string, string> | undefined;

      if (typeof result === 'string') {
        audioUrl = result.trim();
      } else if (typeof result === 'object' && result !== null) {
        const obj = result as Record<string, any>;
        if (typeof obj.url === 'string') audioUrl = obj.url.trim();
        if (obj.headers && typeof obj.headers === 'object') {
          resHeaders = obj.headers as Record<string, string>;
        }
      }

      if (!audioUrl || !/^https?:\/\//i.test(audioUrl)) {
        continue;
      }

      // 拦截已知的第三方占位/试听假音源及参数未解析错误（如 level=undefined）
      if (
        audioUrl.includes('level=undefined') ||
        audioUrl.includes('quality=undefined') ||
        audioUrl.includes('panspace.kuwo.cn') ||
        audioUrl.includes('trial-fail')
      ) {
        logger.debug(`洛雪脚本「${plugin.name}」音质「${lxQuality}」返回异常/占位地址 (${audioUrl})，尝试下一音质档位`);
        continue;
      }

      return {
        url: audioUrl,
        quality,
        format: guessExtension(audioUrl),
        ...(resHeaders ? { headers: resHeaders } : {}),
        resolvedBy: `plugin:${plugin.name}[lx]`,
      };
    } catch (err) {
      logger.debug(`洛雪脚本「${plugin.name}」音质「${lxQuality}」解析异常: ${(err as Error).message}`);
    }
  }

  return null;
}
