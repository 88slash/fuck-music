import { createContext, Script } from 'node:vm';
import { createHash } from 'node:crypto';
import type { AudioSource, PlatformId, Quality, SourcePlugin, Track } from '@fm/shared';
import { QUALITY_ORDER } from '@fm/shared';
import { JsonStore } from '../core/store.js';
import { getJson, request, guessExtension } from '../core/http.js';
import { Errors } from '../core/errors.js';
import { log } from '../core/logger.js';

const logger = log.child('plugins');

/**
 * 音源插件系统。
 *
 * 为什么需要它：各平台的播放地址接口带签名校验且改动频繁，把逆向结果写死在项目里
 * 只会得到一堆很快失效的代码。所以这里把「怎么拿到音频地址」做成可插拔的：
 * 使用者接自己的解析服务，项目负责调度、降级和落盘。
 *
 * 两种插件形态：
 *   http   —— 填个 URL 模板和取值路径就能用，覆盖绝大多数自建 API 的场景。
 *   script —— 写一小段 JS，适合需要签名计算的场景。运行在 node:vm 的受限上下文里，
 *            没有 require / process / fs，只能用注入的几个函数。
 *
 * 安全边界要说清楚：script 插件是使用者主动粘进来的代码，性质等同于安装一个扩展。
 * vm 提供的是隔离而非防越狱的沙箱，所以只应该加载自己看得懂、来源可信的脚本。
 */

function defaults(): SourcePlugin[] {
  return [];
}

const store = new JsonStore<SourcePlugin[]>('plugins', defaults);

export function listPlugins(): SourcePlugin[] {
  return store.get();
}

export function getPlugin(id: string): SourcePlugin | undefined {
  return store.get().find((p) => p.id === id);
}

export function savePlugin(input: Omit<SourcePlugin, 'id'> & { id?: string }): SourcePlugin {
  validatePlugin(input);
  const list = [...store.get()];
  const id = input.id ?? `plugin-${Date.now().toString(36)}`;
  const plugin: SourcePlugin = { ...input, id } as SourcePlugin;

  const idx = list.findIndex((p) => p.id === id);
  if (idx >= 0) list[idx] = plugin;
  else list.push(plugin);

  list.sort((a, b) => a.priority - b.priority);
  store.set(list);
  logger.info(`保存音源插件「${plugin.name}」(${plugin.kind})`);
  return plugin;
}

export function deletePlugin(id: string): boolean {
  const list = store.get();
  const next = list.filter((p) => p.id !== id);
  if (next.length === list.length) return false;
  store.set(next);
  return true;
}

export function setPluginHealth(id: string, health: SourcePlugin['health']): void {
  store.update((list) =>
    list.map((p) => (p.id === id ? { ...p, ...(health ? { health } : {}) } : p)),
  );
}

function validatePlugin(p: Partial<SourcePlugin>): void {
  if (!p.name?.trim()) throw Errors.badRequest('插件需要一个名字');
  if (p.kind !== 'http' && p.kind !== 'script') throw Errors.badRequest('插件类型只能是 http 或 script');

  if (p.kind === 'http') {
    if (!p.http?.urlTemplate?.trim()) throw Errors.badRequest('http 插件需要填 URL 模板');
    if (!/^https?:\/\//i.test(p.http.urlTemplate)) {
      throw Errors.badRequest('URL 模板必须以 http:// 或 https:// 开头');
    }
    if (!p.http.urlPath?.trim()) {
      throw Errors.badRequest('http 插件需要填「取值路径」', '例如响应是 {"data":{"url":"..."}} 就填 data.url');
    }
  }
  if (p.kind === 'script' && !p.script?.trim()) {
    throw Errors.badRequest('script 插件需要填脚本内容');
  }
}

/* ------------------------------------------------------------------ *
 * 占位符替换
 * ------------------------------------------------------------------ */

function buildVars(track: Track, quality: Quality): Record<string, string> {
  return {
    platform: track.platform,
    id: track.id,
    mid: String(track.extra?.mediaMid ?? track.extra?.mixSongId ?? track.id),
    hash: String(track.extra?.hash320 ?? track.extra?.hash128 ?? track.id),
    quality,
    // 有些自建 API 用 br 数字而不是档位名
    br: quality === 'flac' || quality === 'hires' ? '999' : quality.replace('k', ''),
    title: track.title,
    artist: track.artists.join(' '),
    album: track.album ?? '',
    keyword: `${track.artists.join(' ')} ${track.title}`.trim(),
  };
}

function fillTemplate(template: string, vars: Record<string, string>, encode: boolean): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const v = vars[key] ?? '';
    return encode ? encodeURIComponent(v) : v;
  });
}

/** 按 "data.url" 或 "0.list.1.url" 这种路径取值 */
function pickByPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const seg of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(seg);
      cur = Number.isInteger(idx) ? cur[idx] : undefined;
    } else if (typeof cur === 'object') {
      cur = (cur as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return cur;
}

/* ------------------------------------------------------------------ *
 * http 插件
 * ------------------------------------------------------------------ */

async function runHttpPlugin(
  plugin: SourcePlugin,
  track: Track,
  quality: Quality,
  signal?: AbortSignal,
): Promise<AudioSource | null> {
  const cfg = plugin.http;
  if (!cfg) return null;

  const vars = buildVars(track, quality);
  const url = fillTemplate(cfg.urlTemplate, vars, true);
  const method = cfg.method ?? (cfg.bodyTemplate ? 'POST' : 'GET');

  const res = await getJson<unknown>(url, {
    method,
    ...(cfg.headers ? { headers: cfg.headers } : {}),
    ...(cfg.bodyTemplate ? { body: fillTemplate(cfg.bodyTemplate, vars, false) } : {}),
    retries: 0,
    timeout: 15_000,
    ...(signal ? { signal } : {}),
  });

  const raw = pickByPath(res, cfg.urlPath);
  const audioUrl = typeof raw === 'string' ? raw.trim() : '';
  if (!audioUrl || !/^https?:\/\//i.test(audioUrl)) return null;

  // 插件可以报告实际给到的音质，报了就按映射表翻译，没报就按请求档位记
  let actual: Quality = quality;
  if (cfg.qualityPath) {
    const q = pickByPath(res, cfg.qualityPath);
    const mapped = typeof q === 'string' ? cfg.qualityMap?.[q] : undefined;
    if (mapped) actual = mapped;
  }

  return {
    url: audioUrl,
    quality: actual,
    format: guessExtension(audioUrl),
    ...(cfg.headers ? { headers: cfg.headers } : {}),
    resolvedBy: `plugin:${plugin.name}`,
  };
}

/* ------------------------------------------------------------------ *
 * script 插件
 * ------------------------------------------------------------------ */

/**
 * 脚本约定：把结果赋给全局的 result，或者用 return 一个对象。
 * 可以是字符串（直接当 URL），也可以是 { url, quality, format, headers }。
 *
 * 脚本里能用的东西：
 *   track     当前曲目（只读副本）
 *   quality   请求的音质档位
 *   vars      占位符变量表
 *   fetchJson(url, options)  取 JSON
 *   fetchText(url, options)  取文本
 *   md5(str)  / sha1(str) / base64Encode(str) / base64Decode(str)
 *   console.log
 */
async function runScriptPlugin(
  plugin: SourcePlugin,
  track: Track,
  quality: Quality,
  signal?: AbortSignal,
): Promise<AudioSource | null> {
  const code = plugin.script;
  if (!code) return null;

  const pluginLog = logger.child(plugin.name);

  const sandbox: Record<string, unknown> = {
    track: structuredClone({ ...track }),
    quality,
    vars: buildVars(track, quality),
    result: undefined,

    fetchJson: (url: string, options?: Record<string, unknown>) =>
      getJson(url, { ...(options as object), retries: 0, timeout: 15_000, ...(signal ? { signal } : {}) }),

    fetchText: async (url: string, options?: Record<string, unknown>) => {
      const r = await request(url, {
        ...(options as object),
        retries: 0,
        timeout: 15_000,
        ...(signal ? { signal } : {}),
      });
      return r.text;
    },

    md5: (s: string) => createHash('md5').update(String(s)).digest('hex'),
    sha1: (s: string) => createHash('sha1').update(String(s)).digest('hex'),
    base64Encode: (s: string) => Buffer.from(String(s), 'utf8').toString('base64'),
    base64Decode: (s: string) => Buffer.from(String(s), 'base64').toString('utf8'),

    console: {
      log: (...args: unknown[]) => pluginLog.info(...args),
      warn: (...args: unknown[]) => pluginLog.warn(...args),
      error: (...args: unknown[]) => pluginLog.error(...args),
    },
  };

  // 不注入 require / process / global / Buffer，脚本碰不到文件系统和子进程
  const context = createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });

  // 包一层 async 函数，脚本里可以直接 await
  const wrapped = `(async () => {\n${code}\n})().then(r => { if (r !== undefined) result = r; })`;
  const script = new Script(wrapped, { filename: `plugin-${plugin.id}.js` });

  const pending = script.runInContext(context, { timeout: 10_000, breakOnSigint: true }) as Promise<void>;
  await Promise.race([
    pending,
    new Promise((_, reject) => setTimeout(() => reject(new Error('插件脚本执行超过 15 秒')), 15_000)),
  ]);

  const out = sandbox['result'];
  if (!out) return null;

  if (typeof out === 'string') {
    if (!/^https?:\/\//i.test(out)) return null;
    return {
      url: out,
      quality,
      format: guessExtension(out),
      resolvedBy: `plugin:${plugin.name}`,
    };
  }

  const obj = out as Partial<AudioSource>;
  if (typeof obj.url !== 'string' || !/^https?:\/\//i.test(obj.url)) return null;
  return {
    url: obj.url,
    quality: QUALITY_ORDER.includes(obj.quality as Quality) ? (obj.quality as Quality) : quality,
    format: obj.format ?? guessExtension(obj.url),
    ...(obj.size ? { size: obj.size } : {}),
    ...(obj.headers ? { headers: obj.headers } : {}),
    resolvedBy: `plugin:${plugin.name}`,
  };
}

/* ------------------------------------------------------------------ *
 * 调度
 * ------------------------------------------------------------------ */

/** 按优先级依次尝试所有启用的插件，第一个给出可用地址的胜出 */
export async function resolveViaPlugins(
  track: Track,
  quality: Quality,
  signal?: AbortSignal,
): Promise<AudioSource | null> {
  const enabled = listPlugins()
    .filter((p) => p.enabled)
    .filter((p) => !p.platforms?.length || p.platforms.includes(track.platform))
    .sort((a, b) => a.priority - b.priority);

  for (const plugin of enabled) {
    const t0 = Date.now();
    try {
      const src = plugin.kind === 'http'
        ? await runHttpPlugin(plugin, track, quality, signal)
        : await runScriptPlugin(plugin, track, quality, signal);

      if (src) {
        setPluginHealth(plugin.id, { ok: true, checkedAt: Date.now(), latencyMs: Date.now() - t0 });
        return src;
      }
      setPluginHealth(plugin.id, {
        ok: false,
        checkedAt: Date.now(),
        latencyMs: Date.now() - t0,
        message: '返回里没有可用的音频地址',
      });
    } catch (err) {
      const message = (err as Error).message.slice(0, 200);
      logger.debug(`插件「${plugin.name}」失败：${message}`);
      setPluginHealth(plugin.id, {
        ok: false,
        checkedAt: Date.now(),
        latencyMs: Date.now() - t0,
        message,
      });
    }
  }
  return null;
}

/** 用一首指定的歌试跑插件，用于「设置」页里的连通性检测 */
export async function testPlugin(
  id: string,
  sample: { title: string; artists: string[]; platform: PlatformId; id: string },
  quality: Quality = '320k',
): Promise<{ ok: boolean; message: string; source?: AudioSource; latencyMs: number }> {
  const plugin = getPlugin(id);
  if (!plugin) throw Errors.notFound(`没有 id 为 ${id} 的插件`);

  const track: Track = {
    id: sample.id,
    platform: sample.platform,
    title: sample.title,
    artists: sample.artists,
    durationMs: 0,
    unavailable: false,
  };

  const t0 = Date.now();
  try {
    const src =
      plugin.kind === 'http'
        ? await runHttpPlugin(plugin, track, quality)
        : await runScriptPlugin(plugin, track, quality);
    const latencyMs = Date.now() - t0;

    if (!src) {
      setPluginHealth(id, { ok: false, checkedAt: Date.now(), latencyMs, message: '没返回音频地址' });
      return { ok: false, message: '插件跑通了，但没返回可用的音频地址', latencyMs };
    }

    // 真去 HEAD 一下，确认地址不是死链
    const probe = await request(src.url, {
      method: 'GET',
      headers: { ...src.headers, range: 'bytes=0-0' },
      retries: 0,
      timeout: 10_000,
    }).catch(() => null);

    const alive = Boolean(probe && probe.status < 400);
    setPluginHealth(id, {
      ok: alive,
      checkedAt: Date.now(),
      latencyMs,
      ...(alive ? {} : { message: '返回的地址访问不通' }),
    });
    return {
      ok: alive,
      message: alive
        ? `拿到 ${src.quality}/${src.format} 音源，地址可访问`
        : '拿到了地址，但实际访问不通（可能需要特定请求头或已过期）',
      source: src,
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Date.now() - t0;
    const message = (err as Error).message;
    setPluginHealth(id, { ok: false, checkedAt: Date.now(), latencyMs, message: message.slice(0, 200) });
    return { ok: false, message, latencyMs };
  }
}

/* ------------------------------------------------------------------ *
 * 示例模板，前端「添加插件」时直接填进表单
 * ------------------------------------------------------------------ */

export const PLUGIN_TEMPLATES: { name: string; description: string; preset: Omit<SourcePlugin, 'id'> }[] = [
  {
    name: '通用 HTTP 音源',
    description: '最常见的形态：GET 一个 URL，从 JSON 里取播放地址。把 urlTemplate 换成自己的服务地址即可。',
    preset: {
      name: '我的音源服务',
      enabled: true,
      kind: 'http',
      priority: 10,
      http: {
        urlTemplate: 'https://example.com/api/url?platform={platform}&id={id}&quality={quality}',
        method: 'GET',
        urlPath: 'data.url',
        qualityPath: 'data.quality',
        qualityMap: { '128k': '128k', '320k': '320k', flac: 'flac' },
      },
    },
  },
  {
    name: 'NeteaseCloudMusicApi 自建实例',
    description: '如果自己部署了 NeteaseCloudMusicApi，填上实例地址就能用它解析网易云音源。',
    preset: {
      name: '自建网易云 API',
      enabled: true,
      kind: 'http',
      priority: 5,
      platforms: ['netease'],
      http: {
        urlTemplate: 'http://127.0.0.1:3000/song/url/v1?id={id}&level=exhigh',
        method: 'GET',
        urlPath: 'data.0.url',
      },
    },
  },
  {
    name: '脚本音源（带签名计算）',
    description: '需要算签名时用这个。脚本里可以 await，把结果 return 出来即可。',
    preset: {
      name: '脚本音源示例',
      enabled: false,
      kind: 'script',
      priority: 20,
      script: `// 可用变量：track / quality / vars
// 可用函数：fetchJson / fetchText / md5 / sha1 / base64Encode / base64Decode / console.log
const sign = md5(vars.id + quality + 'your-salt');
const res = await fetchJson(
  \`https://example.com/api/song?id=\${vars.id}&q=\${quality}&sign=\${sign}\`,
  { headers: { referer: 'https://example.com/' } }
);
if (!res?.url) return null;
return { url: res.url, quality, format: 'mp3', headers: { referer: 'https://example.com/' } };`,
    },
  },
];
