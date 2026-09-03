import { existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import type { AudioInfo } from './ffmpeg.js';
import type { ConvertProfile } from '@fm/shared';
import { sanitizeFilename } from '@fm/shared';
import { AppError, Errors } from '../core/errors.js';
import { run } from '../core/exec.js';
import { log } from '../core/logger.js';
import { getFfmpeg, parseTimeFromProgress, probeAudio } from './ffmpeg.js';

const logger = log.child('transcode');

/* ------------------------------------------------------------------ *
 * 参数构建
 * ------------------------------------------------------------------ */

/** 各目标格式对应的编码器与容器 */
const CODEC: Record<ConvertProfile['format'], { codec: string; container?: string; needsLib?: keyof AudioInfo | string }> = {
  mp3: { codec: 'libmp3lame' },
  aac: { codec: 'aac', container: 'adts' },
  m4a: { codec: 'aac', container: 'ipod' },
  flac: { codec: 'flac' },
  wav: { codec: 'pcm_s16le' },
  ogg: { codec: 'libvorbis' },
  opus: { codec: 'libopus' },
};

export interface BuildArgsInput {
  input: string;
  output: string;
  profile: ConvertProfile;
  /** 源文件规格，用来跳过没必要的重采样 */
  sourceInfo?: AudioInfo | null;
  /** 源文件是否带内嵌封面 */
  hasCoverStream?: boolean;
}

/**
 * 把预设翻译成 ffmpeg 参数。
 *
 * 几个刻意的选择：
 *   - 明确写 -vn 或显式 map 封面流，不依赖 ffmpeg 的默认行为。
 *     默认行为在不同版本间不一致，会导致「同样的预设在别人机器上没封面」。
 *   - mp3 固定写 ID3v2.3 并附带 ID3v1，这是老车机和老 U 盘播放器的最大公约数。
 *   - 采样率只在源文件和目标不一致时才加 -ar，避免无谓的重采样。
 */
export function buildFfmpegArgs(input: BuildArgsInput): string[] {
  const { profile, sourceInfo, hasCoverStream } = input;
  const spec = CODEC[profile.format];
  const args: string[] = ['-hide_banner', '-y', '-i', input.input];

  /* --- 流映射 --- */
  const wantCover = profile.embedCover !== false;
  const canCarryCover = profile.format === 'mp3' || profile.format === 'm4a' || profile.format === 'flac';

  if (wantCover && canCarryCover && hasCoverStream) {
    args.push('-map', '0:a:0', '-map', '0:v:0?', '-c:v', 'copy', '-disposition:v:0', 'attached_pic');
  } else {
    // 没有封面或不要封面时必须显式丢掉视频流，否则 wav/ogg 会直接报错
    args.push('-map', '0:a:0', '-vn');
  }

  // 保留源文件的标签（歌名、歌手、专辑）
  args.push('-map_metadata', '0');

  /* --- 编码器 --- */
  args.push('-c:a', spec.codec);

  if (profile.format === 'mp3') {
    if (profile.vbrQuality !== undefined) {
      // LAME VBR：-q:a 0 最好，9 最差
      args.push('-q:a', String(Math.max(0, Math.min(9, profile.vbrQuality))));
    } else if (profile.bitrateKbps) {
      // CBR 才是老设备最稳的选择，同时关掉 bit reservoir 之外的花活
      args.push('-b:a', `${profile.bitrateKbps}k`);
    }
  } else if (profile.format === 'flac') {
    // 压缩等级 5 是速度与体积的平衡点
    args.push('-compression_level', '5');
  } else if (profile.format === 'wav') {
    // PCM 没有码率概念，跳过
  } else if (profile.format === 'ogg') {
    // libvorbis 用 -q 比 -b 音质更稳
    args.push('-q:a', String(bitrateToVorbisQuality(profile.bitrateKbps ?? 192)));
  } else if (profile.bitrateKbps) {
    args.push('-b:a', `${profile.bitrateKbps}k`);
  }

  /* --- 音量归一化 --- */
  const filters: string[] = [];
  if (profile.normalize === 'loudnorm') {
    // EBU R128 单遍模式。双遍更准但要跑两次，对车载场景单遍够了：
    // 目标 -16 LUFS 是流媒体常用值，真峰值留 1.5dB 余量防削波。
    filters.push('loudnorm=I=-16:TP=-1.5:LRA=11');
  } else if (profile.normalize === 'peak') {
    // 简单峰值归一，比 loudnorm 快，不改变动态范围
    filters.push('dynaudnorm=p=0.9:m=10:s=12');
  }
  if (filters.length) args.push('-af', filters.join(','));

  /* --- 采样率与声道 --- */
  // 必须无条件指定，不能「源文件已经是目标值就跳过」：
  // loudnorm 滤镜内部工作在 192kHz，不显式给 -ar 的话输出会变成 48kHz，
  // 而 48kHz 恰好是很多老车机放不出声的原因。实测踩过这个坑。
  // 采样率相同时 ffmpeg 不会真的重采样，所以总是带上没有代价。
  if (profile.sampleRate) args.push('-ar', String(profile.sampleRate));
  if (profile.channels) args.push('-ac', String(profile.channels));
  void sourceInfo; // 保留参数供将来做更细的判断

  /* --- 容器与标签 --- */
  if (profile.format === 'mp3') {
    args.push('-id3v2_version', profile.id3Version === '4' ? '4' : '3');
    // 顺带写一份 ID3v1，非常老的设备只认它
    args.push('-write_id3v1', '1');
  }
  if (spec.container) args.push('-f', spec.container);

  // 让 m4a 的 moov 在文件头部，边下边播和快速跳转都靠它
  if (profile.format === 'm4a') args.push('-movflags', '+faststart');

  args.push('-map_chapters', '-1');
  args.push(input.output);
  return args;
}

/** 128k -> q3, 192k -> q6, 320k -> q9 的大致对应 */
function bitrateToVorbisQuality(kbps: number): number {
  const table: [number, number][] = [
    [64, 0],
    [96, 2],
    [128, 4],
    [160, 5],
    [192, 6],
    [224, 7],
    [256, 8],
    [320, 9],
  ];
  let best = 6;
  let bestDiff = Infinity;
  for (const [b, q] of table) {
    const d = Math.abs(b - kbps);
    if (d < bestDiff) {
      bestDiff = d;
      best = q;
    }
  }
  return best;
}

/* ------------------------------------------------------------------ *
 * 执行
 * ------------------------------------------------------------------ */

export interface ConvertOptions {
  input: string;
  /** 输出目录 */
  outDir: string;
  profile: ConvertProfile;
  /** 覆盖输出文件名（不含扩展名） */
  stem?: string;
  /** 输出已存在时的行为 */
  onExisting?: 'skip' | 'overwrite' | 'rename';
  onProgress?: (percent: number, note: string) => void;
  signal?: AbortSignal;
}

export interface ConvertResult {
  output: string;
  skipped: boolean;
  inputBytes: number;
  outputBytes: number;
  durationMs: number;
  /** 源文件规格，用于在 UI 上展示「从什么转成了什么」 */
  from?: { codec: string; bitrateKbps: number; sampleRate: number; channels: number };
}

export async function convertFile(opts: ConvertOptions): Promise<ConvertResult> {
  const { input, profile } = opts;

  if (!existsSync(input)) {
    throw Errors.notFound(`找不到输入文件：${input}`);
  }
  const inputBytes = statSync(input).size;

  const ffmpeg = await getFfmpeg();
  assertEncoderAvailable(profile, ffmpeg.encoders);

  const info = await probeAudio(input);
  const hasCoverStream = await detectCoverStream(input);

  /* --- 输出路径 --- */
  mkdirSync(opts.outDir, { recursive: true });
  const baseStem = opts.stem ?? basename(input, extname(input));
  const stem = sanitizeFilename(baseStem, profile.legacyFilenameSafe === true);
  const ext = profile.format === 'aac' ? 'aac' : profile.format;

  let output = join(opts.outDir, `${stem}.${ext}`);

  // 输入输出撞在同一个文件时必须改名，否则 ffmpeg 会把源文件读成空
  if (samePath(output, input)) {
    output = join(opts.outDir, `${stem}.converted.${ext}`);
  }

  if (existsSync(output)) {
    const mode = opts.onExisting ?? 'skip';
    if (mode === 'skip') {
      return {
        output,
        skipped: true,
        inputBytes,
        outputBytes: statSync(output).size,
        durationMs: info?.durationMs ?? 0,
        ...(info ? { from: describeSource(info) } : {}),
      };
    }
    if (mode === 'rename') {
      let n = 2;
      while (existsSync(output) && n < 1000) {
        output = join(opts.outDir, `${stem} (${n}).${ext}`);
        n += 1;
      }
    }
  }

  /* --- 跑 ffmpeg --- */
  // 先写临时文件，成功了再改名，避免中断留下半个文件
  const tmp = `${output}.converting.${ext}`;
  const args = buildFfmpegArgs({
    input,
    output: tmp,
    profile,
    sourceInfo: info,
    hasCoverStream,
  });

  logger.debug(`ffmpeg ${args.join(' ')}`);
  const totalMs = info?.durationMs ?? 0;
  let lastPercent = 0;

  const res = await run(ffmpeg.path, {
    args,
    timeout: 20 * 60 * 1000,
    ...(opts.signal ? { signal: opts.signal } : {}),
    onStderrLine: (line) => {
      const doneMs = parseTimeFromProgress(line);
      if (doneMs !== null && totalMs > 0) {
        const pct = Math.min(99, (doneMs / totalMs) * 100);
        // 只在有明显变化时回调，避免每秒几十次
        if (pct - lastPercent >= 1) {
          lastPercent = pct;
          opts.onProgress?.(pct, '转码中');
        }
      }
    },
  });

  if (opts.signal?.aborted) {
    safeUnlink(tmp);
    throw new AppError('CANCELED', '转码已取消', { status: 499 });
  }

  if (res.code !== 0 || !existsSync(tmp)) {
    safeUnlink(tmp);
    throw new AppError('FFMPEG_FAILED', `转码失败`, {
      status: 500,
      hint: extractFfmpegError(res.stderr),
    });
  }

  const outputBytes = statSync(tmp).size;
  if (outputBytes < 1024) {
    safeUnlink(tmp);
    throw new AppError('FFMPEG_EMPTY', '转码产出的文件几乎是空的', {
      status: 500,
      hint: extractFfmpegError(res.stderr) || '源文件可能已损坏或不是有效音频。',
    });
  }

  if (existsSync(output)) safeUnlink(output);
  const { renameSync } = await import('node:fs');
  renameSync(tmp, output);

  opts.onProgress?.(100, '完成');

  return {
    output,
    skipped: false,
    inputBytes,
    outputBytes,
    durationMs: info?.durationMs ?? 0,
    ...(info ? { from: describeSource(info) } : {}),
  };
}

function describeSource(info: AudioInfo): NonNullable<ConvertResult['from']> {
  return {
    codec: info.codec,
    bitrateKbps: info.bitrateKbps,
    sampleRate: info.sampleRate,
    channels: info.channels,
  };
}

/** 目标格式需要的编码器不在这份 ffmpeg 里时，早点报错并给出可行的替代 */
function assertEncoderAvailable(
  profile: ConvertProfile,
  encoders: Awaited<ReturnType<typeof getFfmpeg>>['encoders'],
): void {
  const need: Partial<Record<ConvertProfile['format'], { ok: boolean; name: string; alt: string }>> = {
    mp3: { ok: encoders.mp3, name: 'libmp3lame', alt: '改用 AAC 256k (m4a) 预设，或安装带 libmp3lame 的 ffmpeg' },
    ogg: { ok: encoders.vorbis, name: 'libvorbis', alt: '改用 MP3 或 AAC 预设' },
    opus: { ok: encoders.opus, name: 'libopus', alt: '改用 AAC 预设' },
  };
  const req = need[profile.format];
  if (req && !req.ok) {
    throw new AppError('ENCODER_MISSING', `当前 ffmpeg 不支持 ${req.name}`, {
      status: 400,
      hint: req.alt,
    });
  }
}

/** 判断源文件里有没有可搬运的封面流 */
async function detectCoverStream(file: string): Promise<boolean> {
  const ffmpeg = await getFfmpeg().catch(() => null);
  if (!ffmpeg) return false;
  // ffmpeg 读文件时会把内嵌封面识别成一路 video: mjpeg/png
  const res = await run(ffmpeg.path, {
    args: ['-hide_banner', '-i', file, '-f', 'null', '-'],
    timeout: 20_000,
  }).catch(() => null);
  if (!res) return false;
  return /Stream #0:\d+.*Video: (mjpeg|png|bmp)/i.test(res.stderr);
}

/** 从 ffmpeg 的一大段 stderr 里挑出真正有用的那一行 */
function extractFfmpegError(stderr: string): string {
  const lines = stderr.split(/\r?\n/).filter((l) => l.trim());
  const meaningful = lines
    .reverse()
    .find(
      (l) =>
        /error|invalid|unable|failed|not supported|no such|denied|unknown encoder/i.test(l) &&
        !/^\s*(?:Last message repeated|frame=|size=)/i.test(l),
    );
  return (meaningful ?? lines[0] ?? '').trim().slice(0, 300);
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => join(dirname(p), basename(p)).toLowerCase();
  return norm(a) === norm(b);
}

function safeUnlink(p: string): void {
  try {
    if (existsSync(p)) unlinkSync(p);
  } catch {
    /* 忽略 */
  }
}
