import type { AudioSource, PlatformId, Quality, Track } from '@fm/shared';
import { QUALITY_ORDER, trackLabel } from '@fm/shared';
import { contextFor, tryGetProvider } from '../providers/index.js';
import { getSettings } from '../core/settings.js';
import { log } from '../core/logger.js';
import { probeUrl } from '../core/http.js';
import { findMatch } from './matcher.js';
import { resolveViaPlugins, isTrialOrInvalidAudio } from './plugins.js';

const logger = log.child('resolve');

export interface ResolvedAudio extends AudioSource {
  /** 实际下载的是哪一首。跨平台匹配后它和传入的 track 不是同一首 */
  sourceTrack: Track;
}

/** 解析结果总是带上尝试路径，失败时它就是给用户的解释 */
export interface ResolveOutcome {
  source: ResolvedAudio | null;
  trail: string[];
}

export interface ResolveOptions {
  /** 允许去别的平台找同一首歌，默认开 */
  crossPlatform?: boolean;
  /** 允许使用音源插件，默认开 */
  usePlugins?: boolean;
  /**
   * 跳过这些解析器（按 resolvedBy 前缀匹配）。
   * 下载器发现某个音源给的是试听片段后，会把它加进来再解析一次，
   * 这样才能继续往下一个途径走，而不是直接判这首歌失败。
   */
  excludeResolvers?: string[];
  /** 跨平台匹配时跳过这些平台 */
  excludePlatforms?: PlatformId[];
  signal?: AbortSignal;
}

function isExcluded(resolvedBy: string, exclude: string[] | undefined): boolean {
  if (!exclude?.length) return false;
  return exclude.some((e) => resolvedBy.startsWith(e));
}

/**
 * 校验解析出的音源是否有效。
 * 拦截第三方错误语音占位地址（如 panspace）及短试听片段。
 */
async function isValidAudioSource(src: AudioSource | null, track: Track): Promise<boolean> {
  if (!src?.url) return false;

  if (isTrialOrInvalidAudio(src, track)) {
    return false;
  }

  let size = src.size;
  if (!size && (track.durationMs ?? 0) > 45_000) {
    try {
      const probe = await probeUrl(src.url, src.headers);
      if (probe.size) {
        size = probe.size;
        src.size = size;
      }
    } catch {
      // 探测失败不影响后续
    }
  }

  if (size && isTrialOrInvalidAudio(src, track, { size })) {
    return false;
  }

  return true;
}

/**
 * 音源解析的总入口，四层依次尝试：
 *
 *   1. 本平台内置解析
 *   2. 本平台的音源插件
 *   3. 跨平台匹配到的那首歌，用它所在平台的内置解析
 *   4. 跨平台匹配到的那首歌，用插件
 *
 * 每一步都记进 trail。拿不到音源时把整条路径回给用户，
 * 让「为什么下不了」这件事有个明确答案，而不是一句 failed。
 */
export async function resolveAudio(
  track: Track,
  quality: Quality,
  opts: ResolveOptions = {},
): Promise<ResolveOutcome> {
  const crossPlatform = opts.crossPlatform !== false;
  const usePlugins = opts.usePlugins !== false;
  const trail: string[] = [];

  // 1 & 2. 本平台内置解析 与 音源插件并发竞速（VIP/下架曲目 0ms 同时起跑，非 VIP 给内置 100ms 抢跑权）
  // 谁率先给出有效非试听音频即立刻胜出并中止另一路，首播解析提速 3~6 倍！
  const own = tryGetProvider(track.platform);
  const ownExcluded = opts.excludePlatforms?.includes(track.platform);
  const canTryOwn = Boolean(own?.resolveAudio && !ownExcluded && !track.unavailable);

  if (ownExcluded) {
    trail.push(`${track.platform} 这轮已被排除`);
  } else if (!own?.resolveAudio) {
    trail.push(`${track.platform} 没有内置音源解析`);
  } else if (track.unavailable) {
    trail.push(`${track.platform}：平台标记为无版权或已下架，跳过内置解析`);
  }

  if (canTryOwn || usePlugins) {
    const raceCtrl = new AbortController();
    const onParentAbort = () => raceCtrl.abort(opts.signal?.reason);
    opts.signal?.addEventListener('abort', onParentAbort, { once: true });

    try {
      const winner = await new Promise<ResolvedAudio | null>((resolveWinner) => {
        let settled = false;
        let pending = (canTryOwn ? 1 : 0) + (usePlugins ? 1 : 0);
        let pluginTimer: ReturnType<typeof setTimeout> | null = null;

        const finish = (src: ResolvedAudio | null) => {
          if (settled) return;
          settled = true;
          if (pluginTimer) clearTimeout(pluginTimer);
          raceCtrl.abort();
          resolveWinner(src);
        };

        const doneOne = () => {
          pending -= 1;
          if (pending <= 0 && !settled) finish(null);
        };

        if (canTryOwn) {
          own!.resolveAudio!(track, quality, contextFor(track.platform, raceCtrl.signal))
            .then(async (src) => {
              if (settled) return;
              if (src && !(await isValidAudioSource(src, track))) {
                trail.push(`${src.resolvedBy} 返回的是占位或试听音频，放弃并尝试下一个途径`);
              } else if (src && isExcluded(src.resolvedBy, opts.excludeResolvers)) {
                trail.push(`${src.resolvedBy} 这轮已被排除，换下一个途径`);
              } else if (src) {
                trail.push(`${track.platform} 内置解析成功（${src.quality}/${src.format}）`);
                finish({ ...src, sourceTrack: track });
                return;
              } else {
                trail.push(`${track.platform} 内置解析没给出地址`);
              }
            })
            .catch((err) => {
              if (!settled) trail.push(`${track.platform} 内置解析报错：${short(err)}`);
            })
            .finally(doneOne);
        }

        if (usePlugins) {
          const startPlugin = () => {
            if (settled || raceCtrl.signal.aborted) {
              doneOne();
              return;
            }
            resolveViaPlugins(track, quality, raceCtrl.signal)
              .then(async (src) => {
                if (settled) return;
                if (src && !(await isValidAudioSource(src, track))) {
                  trail.push(`${src.resolvedBy} 返回的是占位或试听音频，放弃并换下一个途径`);
                } else if (src && isExcluded(src.resolvedBy, opts.excludeResolvers)) {
                  trail.push(`${src.resolvedBy} 这轮已被排除`);
                } else if (src) {
                  trail.push(`音源插件命中：${src.resolvedBy}`);
                  finish({ ...src, sourceTrack: track });
                  return;
                } else {
                  trail.push('音源插件没有命中');
                }
              })
              .catch((err) => {
                if (!settled) trail.push(`音源插件报错：${short(err)}`);
              })
              .finally(doneOne);
          };

          // VIP 歌曲或无法内置解析时 0ms 立即起跑，普通歌曲给内置 100ms 抢跑权
          const delayMs = !canTryOwn || track.vip ? 0 : 100;
          if (delayMs === 0) {
            startPlugin();
          } else {
            pluginTimer = setTimeout(startPlugin, delayMs);
          }
        }
      });

      if (winner) {
        return { source: winner, trail };
      }
    } finally {
      opts.signal?.removeEventListener('abort', onParentAbort);
    }
  }

  // 3 & 4. 跨平台
  if (!crossPlatform) {
    trail.push('未开启跨平台匹配，到此为止');
    return { source: null, trail };
  }

  const candidatePlatforms = getSettings().matchPlatforms.filter(
    (p) => !opts.excludePlatforms?.includes(p),
  );
  if (!candidatePlatforms.length) {
    trail.push('可用于匹配的平台都试过了');
    return { source: null, trail };
  }

  const match = await findMatch(track, {
    platforms: candidatePlatforms,
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (!match) {
    trail.push(`在 ${candidatePlatforms.join('、')} 里都没找到足够相似的歌`);
    return { source: null, trail };
  }

  const matchNote = `匹配到 ${match.platform}「${trackLabel(match.track)}」相似度 ${match.score.toFixed(2)}`;
  trail.push(matchNote);
  const matchedFrom = {
    platform: match.platform,
    trackId: match.track.id,
    title: match.track.title,
    artists: match.track.artists,
    score: Number(match.score.toFixed(3)),
  };

  const matched = tryGetProvider(match.platform);
  if (matched?.resolveAudio) {
    try {
      const src = await matched.resolveAudio(
        match.track,
        quality,
        contextFor(match.platform, opts.signal),
      );
      if (src && !(await isValidAudioSource(src, match.track))) {
        trail.push(`${match.platform} 内置返回的是占位或试听音频，放弃`);
      } else if (src && isExcluded(src.resolvedBy, opts.excludeResolvers)) {
        trail.push(`${src.resolvedBy} 这轮已被排除`);
      } else if (src) {
        logger.info(`${trackLabel(track)} → ${matchNote}`);
        trail.push(`${match.platform} 内置解析成功（${src.quality}/${src.format}）`);
        return { source: { ...src, matchedFrom, sourceTrack: match.track }, trail };
      } else {
        trail.push(`${match.platform} 内置解析没给出地址`);
      }
    } catch (err) {
      trail.push(`${match.platform} 内置解析报错：${short(err)}`);
    }
  }

  if (usePlugins) {
    try {
      const src = await resolveViaPlugins(match.track, quality, opts.signal);
      if (src && !(await isValidAudioSource(src, match.track))) {
        trail.push(`匹配后的插件返回的是占位或试听音频，放弃`);
      } else if (src && !isExcluded(src.resolvedBy, opts.excludeResolvers)) {
        trail.push(`匹配后插件命中：${src.resolvedBy}`);
        return { source: { ...src, matchedFrom, sourceTrack: match.track }, trail };
      } else {
        trail.push('匹配后的插件也没命中');
      }
    } catch (err) {
      trail.push(`匹配后的插件报错：${short(err)}`);
    }
  }

  return { source: null, trail };
}

/**
 * 从首选音质往下降级尝试。
 *
 * 用户选了 flac 但这首歌只有 128k 时不该直接失败 —— 给到能给的最好档位，
 * 并在 trail 里说明降级发生了，免得用户以为自己拿到了无损。
 */
export async function resolveWithDowngrade(
  track: Track,
  preferred: Quality,
  opts: ResolveOptions = {},
): Promise<ResolveOutcome> {
  const idx = QUALITY_ORDER.indexOf(preferred);
  // 从首选档位往低走，例如 flac -> 320k -> 192k -> 128k
  const chain = (idx >= 0 ? QUALITY_ORDER.slice(0, idx + 1) : QUALITY_ORDER.slice(0, 3)).reverse();

  const merged: string[] = [];
  for (const q of chain) {
    const { source, trail } = await resolveAudio(track, q, opts);
    if (source) {
      if (q !== preferred) merged.push(`${preferred} 档位拿不到，降级到 ${q}`);
      return { source, trail: [...merged, ...trail] };
    }
    merged.push(`【${q}】${trail.join('；')}`);
  }
  return { source: null, trail: merged };
}

function short(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 120);
}
