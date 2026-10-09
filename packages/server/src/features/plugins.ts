import { createContext, Script } from 'node:vm';
import { createHash } from 'node:crypto';
import type { AudioSource, PlatformId, Quality, SourcePlugin, Track } from '@fm/shared';
import { QUALITY_ORDER } from '@fm/shared';
import { JsonStore } from '../core/store.js';
import { getJson, request, guessExtension } from '../core/http.js';
import { Errors } from '../core/errors.js';
import { log } from '../core/logger.js';
import { isLxScript, parseLxScriptMeta, runLxSourcePlugin } from './lx-runner.js';

const logger = log.child('plugins');

/**
 * 音源插件系统。
 *
 * 两种插件形态：
 *   http   —— 填个 URL 模板和取值路径就能用，覆盖绝大多数自建 API 的场景。
 *   script —— 写一小段 JS，支持算签名或原生运行洛雪音乐（LX Music）格式的自定义音源脚本。
 *
 * 安全边界：script 插件是使用者主动导入的代码，运行在受限沙箱隔离中。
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

/** 按照给定的 ID 顺序重新设置插件优先级 (1, 2, 3...) */
export function reorderPlugins(ids: string[]): SourcePlugin[] {
  const current = store.get();
  const idMap = new Map<string, number>();
  ids.forEach((id, idx) => idMap.set(id, idx + 1));

  const updated = current.map((p) => {
    if (idMap.has(p.id)) {
      return { ...p, priority: idMap.get(p.id)! };
    }
    return p;
  });

  updated.sort((a, b) => a.priority - b.priority);
  store.set(updated);
  logger.info(`已重新调整音源插件优先级顺序 (${ids.length} 个)`);
  return updated;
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

  // 洛雪音乐脚本原生适配
  if (isLxScript(code)) {
    return runLxSourcePlugin(plugin, track, quality, signal);
  }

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
    new Promise((_, reject) => setTimeout(() => reject(new Error('插件脚本执行超过 6 秒')), 6_000)),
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

/**
 * 校验音频源是否为短试听片段、占位音频或失效坏链
 */
export function isTrialOrInvalidAudio(
  src: AudioSource,
  track: Track,
  options?: { size?: number },
): boolean {
  if (!src.url) return true;
  const url = src.url.toLowerCase();

  // 1. 过滤第三方音源在失败时返回的语音提示占位地址或参数未解析的坏链接
  if (
    url.includes('panspace.kuwo.cn') ||
    url.includes('trial-fail') ||
    url.includes('audio-fail') ||
    url.includes('level=undefined') ||
    url.includes('quality=undefined')
  ) {
    return true;
  }

  const trackDurationMs = track.durationMs ?? 0;
  const size = options?.size ?? src.size;

  // 2. 过滤显式标记的短时长试听片段（原曲大于 45 秒，但音频时长 <= 45 秒或严重缩水）
  if (src.duration && src.duration > 0 && trackDurationMs > 45_000) {
    if (src.duration <= 45 || (src.duration < (trackDurationMs / 1000) * 0.4 && src.duration < 90)) {
      return true;
    }
  }

  // 3. 过滤文件大小明显异常的试听片段（按整曲等效平均码率计算）
  if (size && size > 0 && trackDurationMs > 45_000) {
    const trackSec = trackDurationMs / 1000;
    // 等效码率 (kbps) = size(bytes) * 8 / seconds / 1000
    const apparentKbps = (size * 8) / (trackSec * 1000);
    // 正常音乐即使是 64k 音质也有 ~64kbps，30 秒试听（约 480KB）对长歌曲而言等效码率极低
    if (apparentKbps < 48) {
      return true;
    }
    // 原曲大于 60 秒，但总文件大小不足 600KB
    if (trackDurationMs > 60_000 && size < 600_000) {
      return true;
    }
  }

  return false;
}

async function runSinglePlugin(
  plugin: SourcePlugin,
  track: Track,
  quality: Quality,
  signal?: AbortSignal,
): Promise<AudioSource | null> {
  const timeoutMs = 6000;
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort);
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const src =
      plugin.kind === 'http'
        ? await runHttpPlugin(plugin, track, quality, ctrl.signal)
        : await runScriptPlugin(plugin, track, quality, ctrl.signal);

    if (src?.url) {
      // 对插件返回的音频直链进行轻量可用性探活（防御404死链或失效接口）
      const probe = await request(src.url, {
        method: 'GET',
        headers: { ...(src.headers ?? {}), range: 'bytes=0-100' },
        retries: 0,
        timeout: 2500,
        signal: ctrl.signal,
      }).catch(() => null);

      if (probe) {
        if (probe.status >= 400) {
          logger.warn(`插件「${plugin.name}」返回的直链不可用 (HTTP ${probe.status})，跳过该插件`);
          return null;
        }
        const range = probe.headers['content-range'];
        const total = range ? Number(/\/(\d+)$/.exec(range)?.[1]) : Number(probe.headers['content-length']);
        if (Number.isFinite(total) && total > 0) {
          src.size = total;
        }
      }

      // 如果探活发现是试听片段或死链，立即跳过该插件，让阶梯竞速中的后续插件继续跑
      if (isTrialOrInvalidAudio(src, track)) {
        logger.warn(
          `插件「${plugin.name}」返回的音频为试听片段或劣质占位音频 (size: ${src.size ?? '未知'}, duration: ${src.duration ?? '未知'})，跳过该插件`,
        );
        return null;
      }

      return src;
    }
    return null;
  } catch (err) {
    const message = (err as Error).message.slice(0, 200);
    logger.debug(`插件「${plugin.name}」未命中或跳过：${message}`);
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * 调度：阶梯竞速（Staggered Race）
 * 多个插件启用时，按优先级依次间隔 300ms 启动下一个插件。
 * 只要某个插件率先给出可用地址并探活通过，立即胜出并中止其他插件请求。
 * 既保证高优先级插件的优先权，又彻底避免某个劣质/重试插件卡死整个播放解析。
 */
export async function resolveViaPlugins(
  track: Track,
  quality: Quality,
  signal?: AbortSignal,
): Promise<AudioSource | null> {
  const enabled = listPlugins()
    .filter((p) => p.enabled)
    .filter((p) => !p.platforms?.length || p.platforms.includes(track.platform))
    .sort((a, b) => a.priority - b.priority);

  if (!enabled.length) return null;
  if (enabled.length === 1) {
    return runSinglePlugin(enabled[0]!, track, quality, signal);
  }

  const masterCtrl = new AbortController();
  const onParentAbort = () => masterCtrl.abort();
  signal?.addEventListener('abort', onParentAbort);

  const STAGGER_MS = 300;

  try {
    return await new Promise<AudioSource | null>((resolve) => {
      let settledCount = 0;
      let isResolved = false;
      const total = enabled.length;

      const finish = (result: AudioSource | null) => {
        if (isResolved) return;
        isResolved = true;
        masterCtrl.abort();
        resolve(result);
      };

      enabled.forEach((plugin, index) => {
        const delay = index * STAGGER_MS;
        const timer = setTimeout(() => {
          if (isResolved || masterCtrl.signal.aborted) return;
          runSinglePlugin(plugin, track, quality, masterCtrl.signal)
            .then((src) => {
              if (src && !isResolved) {
                finish(src);
              }
            })
            .catch(() => {})
            .finally(() => {
              settledCount += 1;
              if (settledCount >= total && !isResolved) {
                finish(null);
              }
            });
        }, delay);

        masterCtrl.signal.addEventListener('abort', () => clearTimeout(timer));
      });
    });
  } finally {
    signal?.removeEventListener('abort', onParentAbort);
  }
}

/** 用一首指定的歌试跑插件，用于「设置」页里的连通性检测 */
export async function testPlugin(
  id: string,
  sample?: { title?: string; artists?: string[]; platform?: PlatformId; id?: string },
  quality: Quality = '320k',
): Promise<{ ok: boolean; message: string; source?: AudioSource; latencyMs: number }> {
  const plugin = getPlugin(id);
  if (!plugin) throw Errors.notFound(`没有 id 为 ${id} 的插件`);

  const effectiveSample = {
    platform: sample?.platform ?? ('netease' as PlatformId),
    id: sample?.id ?? '186016',
    title: sample?.title ?? '晴天',
    artists: sample?.artists ?? ['周杰伦'],
  };

  const track: Track = {
    id: effectiveSample.id,
    platform: effectiveSample.platform,
    title: effectiveSample.title,
    artists: effectiveSample.artists,
    durationMs: 0,
    unavailable: false,
  };

  const t0 = Date.now();
  try {
    const candidateTracks: Track[] = [
      track,
      { id: '186016', platform: 'netease', title: '晴天', artists: ['周杰伦'], durationMs: 269000, unavailable: false },
      { id: '0039MnYb0qxYAx', platform: 'qq', title: '晴天', artists: ['周杰伦'], durationMs: 269000, unavailable: false },
      { id: '158580', platform: 'kuwo', title: '晴天', artists: ['周杰伦'], durationMs: 269000, unavailable: false },
    ];

    let src: AudioSource | null = null;
    for (const cand of candidateTracks) {
      src =
        plugin.kind === 'http'
          ? await runHttpPlugin(plugin, cand, quality)
          : await runScriptPlugin(plugin, cand, quality);
      if (src) break;
    }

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

/** 从在线脚本链接（如 github / cdn / ghproxy 直链）拉取并安装插件 */
export async function importPluginFromUrl(url: string): Promise<SourcePlugin> {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    throw Errors.badRequest('请输入以 http:// 或 https:// 开头的有效音源脚本链接');
  }

  logger.info(`正在从在线链接拉取音源脚本: ${trimmed}`);
  const res = await request(trimmed, { timeout: 20_000, retries: 2 });
  if (res.status >= 400 || !res.text.trim()) {
    throw Errors.badRequest(`下载脚本失败 (HTTP ${res.status})，请检查网络或加速代理链接是否可访问`);
  }

  const script = res.text;
  let name = '在线脚本音源';
  let version: string | undefined;
  let author: string | undefined;
  let description: string | undefined;

  if (isLxScript(script)) {
    const meta = parseLxScriptMeta(script);
    name = meta.name;
    version = meta.version;
    author = meta.author;
    description = meta.description;
  } else {
    const lastSeg = trimmed.split('/').filter(Boolean).pop()?.replace(/\.js$/i, '') || 'custom';
    name = `音源-${lastSeg}`;
  }

  return savePlugin({
    name,
    enabled: true,
    kind: 'script',
    script,
    sourceUrl: trimmed,
    version,
    author,
    description,
    priority: 10,
  });
}

/* ------------------------------------------------------------------ *
 * 示例模板，前端「添加插件」时直接填进表单
 * ------------------------------------------------------------------ */

export const PLUGIN_TEMPLATES: { name: string; description: string; preset: Omit<SourcePlugin, 'id'> }[] = [
  {
    name: '六音音源 (洛雪标准)',
    description: '老牌主流音源，支持网易、QQ、酷我、酷狗多平台音源解析。',
    preset: {
      name: '六音音源',
      enabled: true,
      kind: 'script',
      sourceUrl: 'https://ghproxy.net/raw.githubusercontent.com/pdone/lx-music-source/main/sixyin/latest.js',
      description: '老牌主流音源，音质覆盖全',
      priority: 10,
      script: `// 点击右上角「在线导入」填入上方链接即可自动拉取完整六音脚本。
// 链接：https://ghproxy.net/raw.githubusercontent.com/pdone/lx-music-source/main/sixyin/latest.js`,
    },
  },
  {
    name: 'Huibq 洛雪音源',
    description: '社区活跃维护的洛雪音源，覆盖多平台高音质。',
    preset: {
      name: 'Huibq音源',
      enabled: true,
      kind: 'script',
      sourceUrl: 'https://ghproxy.net/raw.githubusercontent.com/pdone/lx-music-source/main/huibq/latest.js',
      description: '活跃维护，解析稳定',
      priority: 10,
      script: `// 点击右上角「在线导入」填入上方链接即可自动拉取完整 Huibq 脚本。
// 链接：https://ghproxy.net/raw.githubusercontent.com/pdone/lx-music-source/main/huibq/latest.js`,
    },
  },
  {
    name: 'ikun 洛雪音源',
    description: '多平台解析，响应迅速。',
    preset: {
      name: 'ikun音源',
      enabled: true,
      kind: 'script',
      sourceUrl: 'https://ghproxy.net/raw.githubusercontent.com/pdone/lx-music-source/main/ikun/latest.js',
      description: '多平台解析，响应迅速',
      priority: 10,
      script: `// 点击右上角「在线导入」填入上方链接即可自动拉取完整 ikun 脚本。
// 链接：https://ghproxy.net/raw.githubusercontent.com/pdone/lx-music-source/main/ikun/latest.js`,
    },
  },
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
];
