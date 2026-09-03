import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Errors } from '../core/errors.js';
import { run, which } from '../core/exec.js';
import { getSettings } from '../core/settings.js';
import { log } from '../core/logger.js';

const logger = log.child('ffmpeg');
const require = createRequire(import.meta.url);

export interface FfmpegInfo {
  path: string;
  version: string;
  /** 从 ffmpeg -version 的 configuration 里读出来的编码器支持情况 */
  encoders: { mp3: boolean; aac: boolean; flac: boolean; vorbis: boolean; opus: boolean };
  source: 'settings' | 'system' | 'bundled';
}

let cached: FfmpegInfo | null = null;
let probing: Promise<FfmpegInfo> | null = null;

/**
 * 找一个能用的 ffmpeg，按这个顺序：
 *   1. 用户在设置里指定的路径
 *   2. 系统 PATH 里的 ffmpeg（通常功能最全，也是用户自己升级的那个）
 *   3. ffmpeg-static 随包附带的二进制（保证 clone 下来就能跑）
 */
export async function getFfmpeg(): Promise<FfmpegInfo> {
  if (cached) return cached;
  if (probing) return probing;

  probing = (async () => {
    const candidates: { path: string; source: FfmpegInfo['source'] }[] = [];

    const configured = getSettings().ffmpegPath?.trim();
    if (configured) candidates.push({ path: configured, source: 'settings' });

    const system = await which('ffmpeg');
    if (system) candidates.push({ path: system, source: 'system' });

    const bundled = resolveBundled();
    if (bundled) candidates.push({ path: bundled, source: 'bundled' });

    for (const cand of candidates) {
      const info = await probe(cand.path, cand.source);
      if (info) {
        cached = info;
        logger.info(`使用 ffmpeg：${info.path}（${info.version}，来源 ${info.source}）`);
        return info;
      }
    }
    throw Errors.ffmpegMissing();
  })();

  try {
    return await probing;
  } finally {
    probing = null;
  }
}

/** 设置里改了 ffmpeg 路径后调一次 */
export function resetFfmpegCache(): void {
  cached = null;
}

function resolveBundled(): string | null {
  try {
    // ffmpeg-static 的默认导出就是二进制的绝对路径
    const mod = require('ffmpeg-static') as string | { default?: string };
    const p = typeof mod === 'string' ? mod : mod.default;
    return p && existsSync(p) ? p : null;
  } catch {
    return null;
  }
}

async function probe(path: string, source: FfmpegInfo['source']): Promise<FfmpegInfo | null> {
  try {
    const res = await run(path, { args: ['-hide_banner', '-version'], timeout: 10_000 });
    if (res.code !== 0) return null;
    const version = /ffmpeg version (\S+)/.exec(res.stdout)?.[1] ?? '未知版本';
    const conf = res.stdout;
    return {
      path,
      version,
      source,
      encoders: {
        // libmp3lame 是 MP3 编码的前提，车载预设全靠它
        mp3: conf.includes('--enable-libmp3lame'),
        aac: true, // ffmpeg 自带 aac 编码器，无需外部库
        flac: true,
        vorbis: conf.includes('--enable-libvorbis'),
        opus: conf.includes('--enable-libopus'),
      },
    };
  } catch (err) {
    logger.debug(`探测 ${path} 失败：`, err);
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * ffprobe
 * ------------------------------------------------------------------ */

export interface AudioInfo {
  durationMs: number;
  bitrateKbps: number;
  sampleRate: number;
  channels: number;
  codec: string;
  format: string;
  sizeBytes: number;
  tags: Record<string, string>;
}

let ffprobePath: string | null | undefined;

async function getFfprobe(): Promise<string | null> {
  if (ffprobePath !== undefined) return ffprobePath;

  const system = await which('ffprobe');
  if (system) {
    ffprobePath = system;
    return system;
  }
  try {
    const mod = require('ffprobe-static') as { path?: string } | string;
    const p = typeof mod === 'string' ? mod : mod.path;
    ffprobePath = p && existsSync(p) ? p : null;
  } catch {
    ffprobePath = null;
  }
  return ffprobePath;
}

/** 读一个音频文件的规格。用于转码前判断是否需要重采样、以及展示源文件信息 */
export async function probeAudio(file: string): Promise<AudioInfo | null> {
  const bin = await getFfprobe();
  if (!bin) return null;

  const res = await run(bin, {
    args: [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      '-select_streams',
      'a:0',
      file,
    ],
    timeout: 30_000,
  }).catch(() => null);

  if (!res || res.code !== 0) return null;

  try {
    const data = JSON.parse(res.stdout) as {
      streams?: {
        codec_name?: string;
        sample_rate?: string;
        channels?: number;
        bit_rate?: string;
        duration?: string;
      }[];
      format?: {
        format_name?: string;
        duration?: string;
        bit_rate?: string;
        size?: string;
        tags?: Record<string, string>;
      };
    };
    const s = data.streams?.[0];
    const f = data.format;
    if (!s && !f) return null;

    const durationSec = Number(f?.duration ?? s?.duration ?? 0);
    const bitrate = Number(s?.bit_rate ?? f?.bit_rate ?? 0);

    return {
      durationMs: Math.round(durationSec * 1000),
      bitrateKbps: Math.round(bitrate / 1000),
      sampleRate: Number(s?.sample_rate ?? 0),
      channels: s?.channels ?? 0,
      codec: s?.codec_name ?? '',
      format: f?.format_name ?? '',
      sizeBytes: Number(f?.size ?? 0),
      tags: normalizeTags(f?.tags ?? {}),
    };
  } catch {
    return null;
  }
}

/** ffprobe 返回的标签键大小写不统一，统一成小写 */
function normalizeTags(tags: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(tags)) out[k.toLowerCase()] = v;
  return out;
}

/** ffmpeg 进度行：解析 "time=00:01:23.45" 拿到已处理时长 */
export function parseTimeFromProgress(line: string): number | null {
  const m = /time=(\d+):(\d{2}):(\d{2})\.(\d{1,3})/.exec(line);
  if (!m) return null;
  const [, h, mi, s, frac] = m;
  return (
    Number(h) * 3_600_000 +
    Number(mi) * 60_000 +
    Number(s) * 1000 +
    Number((frac ?? '0').padEnd(3, '0'))
  );
}
