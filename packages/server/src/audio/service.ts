import { readdirSync, statSync, existsSync, type Dirent } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import type { Track } from '@fm/shared';
import { artistsToString, formatBytes } from '@fm/shared';
import { AppError, Errors } from '../core/errors.js';
import { getSettings } from '../core/settings.js';
import { expandHome } from '../core/paths.js';
import { log } from '../core/logger.js';
import {
  convertQueue,
  createBatch,
  createTask,
  getBatch,
  newBatchId,
  newTaskId,
  updateProgress,
  updateTask,
} from '../tasks/manager.js';
import { emitLog } from '../tasks/bus.js';
import { setPostDownloadHook } from '../download/service.js';
import { getProfile } from './profiles.js';
import { convertFile } from './transcode.js';
import { probeAudio } from './ffmpeg.js';

const logger = log.child('convert');

/** 认得出的音频扩展名。ape/wma 靠 ffmpeg 解码，能不能转取决于这份 ffmpeg 的编译选项 */
export const AUDIO_EXTENSIONS = [
  'mp3', 'flac', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'wma', 'ape', 'alac', 'aiff', 'aif', 'm4b', 'webm', 'mp4', 'm4s',
];

/* ------------------------------------------------------------------ *
 * 入队
 * ------------------------------------------------------------------ */

export interface ConvertEnqueueOptions {
  profileId: string;
  /** 输出目录，默认走设置里的 convertDir */
  outDir?: string;
  /** 批次名 */
  name?: string;
  onExisting?: 'skip' | 'overwrite' | 'rename';
  /** 转完删掉源文件。默认 false —— 删原件这种事必须用户明确要求 */
  deleteSource?: boolean;
}

export function enqueueConversions(
  files: string[],
  opts: ConvertEnqueueOptions,
): { batchId: string; taskIds: string[]; total: number } {
  const profile = getProfile(opts.profileId);

  // 先把不存在的和不认识的挑出去，别让用户在任务列表里看一排失败
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const f of files) {
    const p = expandHome(f);
    if (existsSync(p) && statSync(p).isFile()) valid.push(p);
    else invalid.push(f);
  }
  if (invalid.length) {
    emitLog('warn', `跳过 ${invalid.length} 个找不到的文件：${invalid.slice(0, 3).join('、')}${invalid.length > 3 ? ' …' : ''}`);
  }
  if (!valid.length) {
    throw new AppError('NO_VALID_INPUT', '没有可转换的文件', {
      status: 400,
      hint: '确认文件路径存在。可以先用「转换 - 扫描目录」把文件列出来再选。',
    });
  }

  const settings = getSettings();
  const outDir = opts.outDir ? expandHome(opts.outDir) : settings.convertDir;
  const batchId = newBatchId();

  createBatch({
    id: batchId,
    kind: 'convert',
    name: opts.name ?? `${profile.name} · ${valid.length} 个文件`,
    total: valid.length,
  });

  const taskIds: string[] = [];

  valid.forEach((file) => {
    const id = newTaskId('convert', batchId);
    taskIds.push(id);

    createTask({
      id,
      kind: 'convert',
      label: basename(file),
      batchId,
      inputPath: file,
      profileId: profile.id,
    });

    void convertQueue
      .add({
        id,
        run: (signal) =>
          runConvert({
            taskId: id,
            batchId,
            input: file,
            outDir,
            profileId: profile.id,
            onExisting: opts.onExisting ?? settings.onExisting,
            deleteSource: opts.deleteSource ?? false,
            signal,
          }),
      })
      .catch(() => {
        /* 状态已写入任务，这里只吞 rejection */
      });
  });

  logger.info(`入队 ${valid.length} 个转码任务（预设 ${profile.name}）`);
  return { batchId, taskIds, total: valid.length };
}

/* ------------------------------------------------------------------ *
 * 单个执行
 * ------------------------------------------------------------------ */

interface RunConvertArgs {
  taskId: string;
  batchId: string;
  input: string;
  outDir: string;
  profileId: string;
  onExisting: 'skip' | 'overwrite' | 'rename';
  deleteSource: boolean;
  signal: AbortSignal;
}

async function runConvert(args: RunConvertArgs): Promise<void> {
  const { taskId, input, signal } = args;

  if (getBatch(args.batchId)?.canceled || signal.aborted) {
    updateTask(taskId, { status: 'canceled', message: '批次已取消', finishedAt: Date.now() });
    return;
  }

  const profile = getProfile(args.profileId);
  updateTask(taskId, { status: 'running', startedAt: Date.now(), message: `转 ${profile.name}` });

  try {
    const res = await convertFile({
      input,
      outDir: args.outDir,
      profile,
      onExisting: args.onExisting,
      signal,
      onProgress: (percent, note) => updateProgress(taskId, { progress: percent }) ?? note,
    });

    if (res.skipped) {
      updateTask(taskId, {
        status: 'skipped',
        progress: 100,
        message: '输出文件已存在，按设置跳过',
        outputPath: res.output,
        finishedAt: Date.now(),
      });
      return;
    }

    if (args.deleteSource) {
      try {
        const { unlinkSync } = await import('node:fs');
        unlinkSync(input);
      } catch (err) {
        logger.warn(`删除源文件失败：${input}`, err);
      }
    }

    const fromNote = res.from
      ? `${res.from.codec} ${res.from.bitrateKbps || '?'}kbps → `
      : '';
    const ratio = res.inputBytes > 0 ? Math.round((res.outputBytes / res.inputBytes) * 100) : 0;

    updateTask(taskId, {
      status: 'done',
      progress: 100,
      message: `${fromNote}${profile.format.toUpperCase()} · ${formatBytes(res.outputBytes)}${ratio ? `（源文件的 ${ratio}%）` : ''}`,
      outputPath: res.output,
      totalBytes: res.outputBytes,
      finishedAt: Date.now(),
    });
  } catch (err) {
    if (signal.aborted) {
      updateTask(taskId, { status: 'canceled', message: '已取消', finishedAt: Date.now() });
      return;
    }
    const message = err instanceof AppError ? err.message : (err as Error).message;
    const hint = err instanceof AppError ? err.hint : undefined;
    logger.warn(`${basename(input)} 转码失败：${message}${hint ? ` — ${hint}` : ''}`);
    emitLog('warn', `${basename(input)}：${message}`);
    updateTask(taskId, {
      status: 'failed',
      error: message,
      ...(hint ? { message: hint } : {}),
      finishedAt: Date.now(),
    });
  }
}

/* ------------------------------------------------------------------ *
 * 下载完成后自动接转码
 * ------------------------------------------------------------------ */

/** 在服务启动时调一次，把下载和转码接起来 */
export function wireAutoConvert(): void {
  setPostDownloadHook(({ filePath, track, profileId }) => {
    try {
      enqueueConversions([filePath], {
        profileId,
        name: `自动转码 · ${artistsToString(track.artists)} - ${track.title}`,
      });
    } catch (err) {
      logger.warn('自动转码入队失败：', err);
    }
  });
}

/* ------------------------------------------------------------------ *
 * 目录扫描
 * ------------------------------------------------------------------ */

export interface ScannedFile {
  path: string;
  name: string;
  ext: string;
  sizeBytes: number;
  modifiedAt: number;
  /** 探测出的规格，扫描时可选，量大时跳过以免太慢 */
  info?: {
    durationMs: number;
    bitrateKbps: number;
    sampleRate: number;
    channels: number;
    codec: string;
    title?: string;
    artist?: string;
  };
}

export interface ScanOptions {
  dir: string;
  /** 递归深度，0 表示只看当前目录 */
  depth?: number;
  /** 是否用 ffprobe 读每个文件的规格。文件多的时候会明显变慢 */
  probe?: boolean;
  /** 最多返回多少个 */
  limit?: number;
}

/**
 * 扫描目录里的音频文件。
 *
 * 这是「批量转格式」的入口：用户指一个目录，勾选文件，选预设，开转。
 * 默认不做 ffprobe —— 一个目录几百首歌的话，每个都探测要等很久。
 */
export function scanAudioFiles(opts: ScanOptions): { dir: string; files: ScannedFile[]; truncated: boolean } {
  const root = expandHome(opts.dir);
  if (!existsSync(root)) {
    throw Errors.notFound(`目录不存在：${root}`, '检查路径是否写对，支持用 ~ 表示主目录。');
  }
  if (!statSync(root).isDirectory()) {
    throw Errors.badRequest(`${root} 不是目录`);
  }

  const limit = opts.limit ?? 2000;
  const maxDepth = opts.depth ?? 2;
  const out: ScannedFile[] = [];
  let truncated = false;

  const walk = (dir: string, depth: number): void => {
    if (out.length >= limit) {
      truncated = true;
      return;
    }
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true, encoding: 'utf8' });
    } catch (err) {
      logger.debug(`读不了目录 ${dir}：`, err);
      return;
    }

    for (const entry of entries) {
      if (out.length >= limit) {
        truncated = true;
        return;
      }
      // 跳过隐藏目录和常见的无关目录
      if (entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);

      if (entry.isDirectory()) {
        if (depth < maxDepth) walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;

      const ext = extname(entry.name).slice(1).toLowerCase();
      if (!AUDIO_EXTENSIONS.includes(ext)) continue;
      // 下载中途的临时文件不该出现在候选里
      if (/\.(part|converting|tag)\.[a-z0-9]+$/i.test(entry.name)) continue;

      try {
        const st = statSync(full);
        out.push({
          path: full,
          name: entry.name,
          ext,
          sizeBytes: st.size,
          modifiedAt: st.mtimeMs,
        });
      } catch {
        /* 权限问题跳过 */
      }
    }
  };

  walk(root, 0);
  out.sort((a, b) => b.modifiedAt - a.modifiedAt);
  return { dir: root, files: out, truncated };
}

/** 对已扫描出的文件按需补规格信息，前端只对当前可见的那一屏调用 */
export async function probeFiles(paths: string[]): Promise<Record<string, ScannedFile['info']>> {
  const out: Record<string, ScannedFile['info']> = {};
  // 并发探测，但别把 ffprobe 进程数放太开
  const CONCURRENCY = 4;
  const queue = [...paths];

  const worker = async (): Promise<void> => {
    for (;;) {
      const p = queue.shift();
      if (!p) return;
      const file = expandHome(p);
      const info = await probeAudio(file).catch(() => null);
      if (info) {
        out[p] = {
          durationMs: info.durationMs,
          bitrateKbps: info.bitrateKbps,
          sampleRate: info.sampleRate,
          channels: info.channels,
          codec: info.codec,
          ...(info.tags['title'] ? { title: info.tags['title'] } : {}),
          ...(info.tags['artist'] ? { artist: info.tags['artist'] } : {}),
        };
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  return out;
}

/** 把已完成的下载任务产物收集起来，供「转换」页一键选中 */
export function tracksToPaths(tracks: (Track & { outputPath?: string })[]): string[] {
  return tracks
    .map((t) => t.outputPath)
    .filter((p): p is string => Boolean(p) && existsSync(resolve(p!)));
}
