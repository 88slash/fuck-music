import { existsSync } from 'node:fs';
import { join, extname, basename, dirname } from 'node:path';
import type { AppSettings, Quality, Track } from '@fm/shared';
import { artistsToString, renderFilename, sanitizeFilename } from '@fm/shared';

export interface NameContext {
  track: Track;
  quality: Quality;
  ext: string;
  /** 在歌单里的序号，从 1 开始 */
  index?: number;
  /** 歌单名，用于建子目录和 {playlist} 占位符 */
  playlistName?: string;
}

export interface ResolvedPath {
  /** 最终写入路径 */
  path: string;
  /** 目录部分 */
  dir: string;
  /** 不含扩展名的文件名 */
  stem: string;
  /** 该文件已存在，且设置要求跳过 */
  skip: boolean;
  /** 因重名而加了后缀 */
  renamed: boolean;
}

/**
 * 按设置里的模板算出落盘路径。
 *
 * 这里有几件必须做对的事，否则 U 盘和车机会出问题：
 *   - 路径分隔符和 Windows 保留字要清掉（很多人把下载目录直接指向 U 盘）
 *   - FAT32 单个文件名上限 255 字节，中文一字 3 字节，所以要按字节而不是字符截断
 *   - legacySafe 模式下去掉 emoji，否则车机屏上是一串方块
 */
export function resolveOutputPath(ctx: NameContext, settings: AppSettings, legacySafe = false): ResolvedPath {
  const { track, quality, ext, index, playlistName } = ctx;

  const stemRaw = renderFilename(settings.filenameTemplate, {
    title: track.title,
    artist: artistsToString(track.artists),
    album: track.album ?? '',
    index: index !== undefined ? String(index).padStart(2, '0') : '',
    platform: track.platform,
    quality,
    playlist: playlistName ?? '',
    ext,
  });

  let stem = sanitizeFilename(stemRaw || `${artistsToString(track.artists)} - ${track.title}`, legacySafe);
  stem = truncateBytes(stem, 200);

  const dir =
    settings.groupByPlaylist && playlistName
      ? join(settings.downloadDir, sanitizeFilename(playlistName, legacySafe))
      : settings.downloadDir;

  let path = join(dir, `${stem}.${ext}`);
  let renamed = false;

  if (existsSync(path)) {
    if (settings.onExisting === 'skip') {
      return { path, dir, stem, skip: true, renamed: false };
    }
    if (settings.onExisting === 'rename') {
      let n = 2;
      while (existsSync(path) && n < 1000) {
        path = join(dir, `${stem} (${n}).${ext}`);
        n += 1;
      }
      renamed = true;
    }
    // overwrite 时保持原路径，下载器会先删再 rename
  }

  return { path, dir, stem: basename(path, extname(path)), skip: false, renamed };
}

/** 按 UTF-8 字节数截断，不切碎多字节字符 */
export function truncateBytes(s: string, maxBytes: number): string {
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s;
  let out = '';
  let bytes = 0;
  for (const ch of s) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (bytes + n > maxBytes) break;
    out += ch;
    bytes += n;
  }
  return out.trim() || 'untitled';
}

/** 封面和歌词的伴随文件路径，与音频同名 */
export function sidecarPath(audioPath: string, ext: string): string {
  return join(dirname(audioPath), `${basename(audioPath, extname(audioPath))}.${ext}`);
}
