import { writeFileSync, unlinkSync } from 'node:fs';
import type { PlatformId, Quality, TaskItem, Track } from '@fm/shared';
import { formatBytes, trackLabel } from '@fm/shared';
import { getSettings } from '../core/settings.js';
import { guessExtension } from '../core/http.js';
import { AppError } from '../core/errors.js';
import { log } from '../core/logger.js';
import { contextFor, tryGetProvider } from '../providers/index.js';
import { resolveWithDowngrade } from '../features/resolve.js';
import {
  createBatch,
  createTask,
  downloadQueue,
  newBatchId,
  newTaskId,
  updateProgress,
  updateTask,
  getBatch,
} from '../tasks/manager.js';
import { emitLog } from '../tasks/bus.js';
import { cleanupPartFile, downloadBuffer, downloadFile } from './downloader.js';
import { resolveOutputPath, sidecarPath } from './naming.js';
import { writeTags } from './tagger.js';
import { verifyDownloadedAudio } from '../audio/verify.js';

const logger = log.child('download');

export interface EnqueueOptions {
  /** 批次显示名，通常是歌单名 */
  name?: string;
  /** 歌单名，决定是否建子目录 */
  playlistName?: string;
  /** 覆盖设置里的首选音质 */
  quality?: Quality;
  /** 允许跨平台匹配，默认跟随设置 */
  crossPlatform?: boolean;
  /** 下载完自动转码用的预设，传 null 表示这次不转 */
  autoConvertProfileId?: string | null;
}

export interface EnqueueResult {
  batchId: string;
  taskIds: string[];
  total: number;
}

/** 下载完成后的回调，由转码模块注入，避免 download 直接依赖 convert */
type PostDownloadHook = (args: { taskId: string; filePath: string; track: Track; profileId: string }) => void;

let postDownloadHook: PostDownloadHook | null = null;

export function setPostDownloadHook(hook: PostDownloadHook): void {
  postDownloadHook = hook;
}

/* ------------------------------------------------------------------ *
 * 入队
 * ------------------------------------------------------------------ */

export function enqueueDownloads(tracks: Track[], opts: EnqueueOptions = {}): EnqueueResult {
  if (!tracks.length) {
    throw new AppError('EMPTY_SELECTION', '没有选中任何歌曲', { status: 400 });
  }

  const settings = getSettings();
  const batchId = newBatchId();
  const quality = opts.quality ?? settings.preferredQuality;
  const autoConvert =
    opts.autoConvertProfileId === undefined ? settings.autoConvertProfileId : opts.autoConvertProfileId;

  createBatch({
    id: batchId,
    kind: 'download',
    name: opts.name ?? `下载 ${tracks.length} 首`,
    total: tracks.length,
  });

  const taskIds: string[] = [];

  tracks.forEach((track, i) => {
    const id = newTaskId('download', batchId);
    taskIds.push(id);

    createTask({
      id,
      kind: 'download',
      label: trackLabel(track),
      batchId,
      track,
    });

    void downloadQueue
      .add({
        id,
        run: (signal) =>
          runDownload({
            taskId: id,
            batchId,
            track,
            index: i + 1,
            quality,
            ...(opts.playlistName ? { playlistName: opts.playlistName } : {}),
            ...(opts.crossPlatform !== undefined ? { crossPlatform: opts.crossPlatform } : {}),
            ...(autoConvert ? { autoConvertProfileId: autoConvert } : {}),
            signal,
          }),
      })
      .catch(() => {
        // 失败状态已经在 runDownload 里写好了，这里只吞掉 rejection
      });
  });

  logger.info(`入队 ${tracks.length} 首（批次 ${batchId}，音质 ${quality}）`);
  return { batchId, taskIds, total: tracks.length };
}

/* ------------------------------------------------------------------ *
 * 单首执行
 * ------------------------------------------------------------------ */

interface RunArgs {
  taskId: string;
  batchId: string;
  track: Track;
  index: number;
  quality: Quality;
  playlistName?: string;
  crossPlatform?: boolean;
  autoConvertProfileId?: string;
  signal: AbortSignal;
}

async function runDownload(args: RunArgs): Promise<void> {
  const { taskId, track, signal } = args;
  const settings = getSettings();

  // 批次可能在排队期间被整体取消了
  if (getBatch(args.batchId)?.canceled || signal.aborted) {
    updateTask(taskId, { status: 'canceled', message: '批次已取消', finishedAt: Date.now() });
    return;
  }

  updateTask(taskId, { status: 'resolving', startedAt: Date.now(), message: '正在找音源' });

  try {
    /* --- 1. 解析音源 --- */
    /**
     * 「解析 → 下载 → 校验」是一个整体，必须放在同一个循环里。
     *
     * 原因：有的平台会返回一个 HTTP 200、能播、但只有十几秒的试听片段。
     * 这种失败只有下载完才看得出来。如果解析和校验分开，
     * 第一个途径给了试听片段就等于整首歌失败了，而实际上后面的途径
     * （跨平台匹配到网易云、或者音源插件）往往能拿到完整版。
     * 所以校验不通过时，把这个来源加入排除名单，重新解析下一个途径。
     */
    const excludeResolvers: string[] = [];
    const excludePlatforms: PlatformId[] = [];
    const attemptNotes: string[] = [];
    let out: ReturnType<typeof resolveOutputPath> | null = null;
    let source: Awaited<ReturnType<typeof resolveWithDowngrade>>['source'] = null;
    let bytes = 0;
    let extras: { cover: Buffer | null; lyrics: string | null } = { cover: null, lyrics: null };
    let succeeded = false;

    // 轮数取「候选平台数 + 2」，够把所有途径走一遍，又不会无限转
    const maxRounds = Math.min(5, settings.matchPlatforms.length + 2);

    for (let round = 1; round <= maxRounds && !succeeded; round += 1) {
      if (signal.aborted) throw new Error('已取消');

      /* --- 解析 --- */
      const resolved = await resolveWithDowngrade(track, args.quality, {
        ...(args.crossPlatform !== undefined ? { crossPlatform: args.crossPlatform } : {}),
        ...(excludeResolvers.length ? { excludeResolvers } : {}),
        ...(excludePlatforms.length ? { excludePlatforms } : {}),
        signal,
      });

      if (!resolved.source) {
        attemptNotes.push(...resolved.trail);
        break;
      }
      source = resolved.source;

      /* --- 算路径 --- */
      const ext = normalizeExt(source.format, source.url);
      out = resolveOutputPath(
        {
          track,
          quality: source.quality,
          ext,
          index: args.index,
          ...(args.playlistName ? { playlistName: args.playlistName } : {}),
        },
        settings,
      );

      if (out.skip) {
        updateTask(taskId, {
          status: 'skipped',
          progress: 100,
          message: '文件已存在，按设置跳过',
          outputPath: out.path,
          finishedAt: Date.now(),
        });
        return;
      }

      updateTask(taskId, {
        status: 'running',
        message: `${source.quality} ${source.format}${source.matchedFrom ? ` · 来自 ${source.matchedFrom.platform}` : ''}${round > 1 ? `（第 ${round} 个音源）` : ''}`,
        usedSource: {
          quality: source.quality,
          format: source.format,
          resolvedBy: source.resolvedBy,
          ...(source.matchedFrom ? { matchedFrom: source.matchedFrom } : {}),
        },
      });

      /* --- 下载，网络失败按设置重试 --- */
      let lastErr: unknown = null;
      const attempts = settings.retries + 1;

      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        try {
          const res = await downloadFile({
            url: source.url,
            dest: out.path,
            ...(source.headers ? { headers: source.headers } : {}),
            ...(source.size ? { expectedSize: source.size } : {}),
            signal,
            onProgress: (p) => {
              updateProgress(taskId, {
                // 总大小未知时给个缓慢爬升的假进度，比卡在 0 好
                progress: p.percent >= 0 ? p.percent * 0.92 : Math.min(85, p.receivedBytes / 60_000),
                receivedBytes: p.receivedBytes,
                ...(p.totalBytes ? { totalBytes: p.totalBytes } : {}),
                speedBps: p.speedBps,
              });
            },
          });
          bytes = res.bytes;
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (signal.aborted) throw err;
          if (attempt < attempts) {
            updateTask(taskId, { message: `第 ${attempt} 次下载失败，重试中` });
            await new Promise((r) => setTimeout(r, 800 * attempt));
          }
        }
      }

      if (lastErr) {
        // 这个地址本身有问题（过期签名之类），换下一个来源
        attemptNotes.push(`${source.resolvedBy}：${(lastErr as Error).message}`);
        excludeResolvers.push(source.resolvedBy);
        if (source.matchedFrom) excludePlatforms.push(source.matchedFrom.platform);
        else excludePlatforms.push(track.platform);
        continue;
      }

      /* --- 完整性校验 --- */
      if (settings.verifyIntegrity) {
        updateProgress(taskId, { progress: 93 });
        const check = await verifyDownloadedAudio(
          out.path,
          track.durationMs || source.sourceTrack.durationMs,
        );
        if (!check.ok) {
          // 残缺文件留在磁盘上比没有更糟：用户会以为下好了
          try {
            unlinkSync(out.path);
          } catch {
            /* 删不掉就算了 */
          }
          attemptNotes.push(`${source.resolvedBy}：${check.reason ?? '校验不通过'}`);
          excludeResolvers.push(source.resolvedBy);
          // 这个平台在当前登录状态下只给试听，本首歌就别再问它了
          excludePlatforms.push(source.matchedFrom?.platform ?? track.platform);
          updateTask(taskId, {
            message: check.isPreview ? '拿到的是试听片段，换个音源再试' : '文件校验不通过，换个音源再试',
          });
          continue;
        }
      }

      succeeded = true;
    }

    if (!succeeded || !source || !out) {
      const detail = attemptNotes.slice(-3).join('；');
      updateTask(taskId, {
        status: 'failed',
        error: attemptNotes.some((n) => n.includes('试听'))
          ? '所有音源给的都是试听片段'
          : '没有可用音源',
        message:
          detail ||
          '所有解析途径都没拿到完整音频。填平台 Cookie、配置音源插件，或在设置里增加匹配平台都能改善。',
        finishedAt: Date.now(),
      });
      return;
    }

    /* --- 封面与歌词 --- */
    updateProgress(taskId, { progress: 96 });
    extras = await fetchExtras(track, source.sourceTrack, signal);

    if (settings.saveCoverFile && extras.cover) {
      try {
        writeFileSync(sidecarPath(out.path, 'jpg'), extras.cover);
      } catch (err) {
        logger.debug('封面文件写入失败：', err);
      }
    }
    if (settings.saveLyrics && extras.lyrics) {
      try {
        writeFileSync(sidecarPath(out.path, 'lrc'), extras.lyrics, 'utf8');
      } catch (err) {
        logger.debug('歌词文件写入失败：', err);
      }
    }

    /* --- 写标签 --- */
    updateProgress(taskId, { progress: 98 });
    let tagged = false;
    if (settings.writeTags) {
      tagged = await writeTags(out.path, {
        track: { ...track, ...(track.cover ? {} : { cover: source.sourceTrack.cover }) },
        cover: extras.cover,
        lyrics: extras.lyrics,
        trackNumber: args.index,
        embedCover: true,
      });
    }

    /* --- 收尾 --- */
    const summary = [
      `${source.quality} ${source.format}`,
      formatBytes(bytes),
      source.matchedFrom ? `匹配自 ${source.matchedFrom.platform}` : '',
      attemptNotes.length ? `换了 ${attemptNotes.length + 1} 个音源` : '',
      out.renamed ? '已重命名避免覆盖' : '',
      settings.writeTags && !tagged ? '标签未写入' : '',
    ]
      .filter(Boolean)
      .join(' · ');

    updateTask(taskId, {
      status: 'done',
      progress: 100,
      message: summary,
      outputPath: out.path,
      totalBytes: bytes,
      receivedBytes: bytes,
      finishedAt: Date.now(),
    });

    /* --- 自动转码 --- */
    if (args.autoConvertProfileId && postDownloadHook) {
      postDownloadHook({
        taskId,
        filePath: out.path,
        track,
        profileId: args.autoConvertProfileId,
      });
    }
  } catch (err) {
    cleanupPartFile(resolveSafePath(args, settings));

    if (signal.aborted) {
      updateTask(taskId, { status: 'canceled', message: '已取消', finishedAt: Date.now() });
      return;
    }

    const message = err instanceof AppError ? err.message : (err as Error).message;
    const hint = err instanceof AppError ? err.hint : undefined;
    logger.warn(`${trackLabel(track)} 下载失败：${message}`);
    emitLog('warn', `${trackLabel(track)}：${message}`);

    updateTask(taskId, {
      status: 'failed',
      error: message,
      ...(hint ? { message: hint } : {}),
      finishedAt: Date.now(),
    });
  }
}

/** 出错时也要能算出 .part 路径去清理，这里用最宽松的方式重算一遍 */
function resolveSafePath(args: RunArgs, settings: ReturnType<typeof getSettings>): string {
  try {
    return resolveOutputPath(
      {
        track: args.track,
        quality: args.quality,
        ext: 'mp3',
        index: args.index,
        ...(args.playlistName ? { playlistName: args.playlistName } : {}),
      },
      settings,
    ).path;
  } catch {
    return '';
  }
}

/* ------------------------------------------------------------------ *
 * 封面 / 歌词
 * ------------------------------------------------------------------ */

export async function fetchExtras(
  original: Track,
  sourceTrack: Track,
  signal: AbortSignal,
): Promise<{ cover: Buffer | null; lyrics: string | null }> {
  const settings = getSettings();
  const needLyrics = settings.saveLyrics || settings.writeTags;

  // 封面优先用原始曲目的（Spotify / Apple Music 的图质量通常更好），
  // 没有就退回实际下载来源那首的
  const coverUrl = original.cover ?? sourceTrack.cover;

  const [cover, lyrics] = await Promise.all([
    coverUrl ? downloadBuffer(coverUrl) : Promise.resolve(null),
    needLyrics ? fetchLyrics(original, sourceTrack, signal) : Promise.resolve(null),
  ]);

  return { cover, lyrics };
}

async function fetchLyrics(original: Track, sourceTrack: Track, signal: AbortSignal): Promise<string | null> {
  // 两首都试：原平台可能没有歌词接口，实际来源那首往往有
  for (const t of [original, sourceTrack]) {
    const provider = tryGetProvider(t.platform);
    if (!provider?.getLyrics) continue;
    try {
      const raw = await provider.getLyrics(t, contextFor(t.platform, signal));
      const lrc = typeof raw === 'string' ? raw : raw?.lyrics ?? null;
      if (lrc?.trim()) return lrc;
    } catch {
      /* 歌词拿不到无所谓 */
    }
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * 扩展名
 * ------------------------------------------------------------------ */

/** 把音源报告的格式规整成合理的文件扩展名 */
function normalizeExt(format: string, url: string): string {
  const f = format.toLowerCase().replace(/^\./, '');
  const alias: Record<string, string> = {
    mpeg: 'mp3',
    mpga: 'mp3',
    mp4: 'm4a',
    // B 站 dash 音轨是 m4s 容器，实际是 AAC，改成 m4a 播放器才认
    m4s: 'm4a',
    webm: 'webm',
    ogv: 'ogg',
  };
  const mapped = alias[f] ?? f;
  if (/^[a-z0-9]{2,5}$/.test(mapped)) return mapped;
  return guessExtension(url);
}

/** 供 API 层查询单个任务的实时状态 */
export function describeTask(task: TaskItem): string {
  if (task.status === 'done') return task.message ?? '完成';
  if (task.status === 'failed') return task.error ?? '失败';
  return task.message ?? task.status;
}
