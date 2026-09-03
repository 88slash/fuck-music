import { renameSync, existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname } from 'node:path';
import NodeID3 from 'node-id3';
import type { Track } from '@fm/shared';
import { artistsToString } from '@fm/shared';
import { run } from '../core/exec.js';
import { getFfmpeg } from '../audio/ffmpeg.js';
import { log } from '../core/logger.js';

const logger = log.child('tagger');

export interface TagInput {
  track: Track;
  /** 封面图二进制，已经下载好的 */
  cover?: Buffer | null;
  /** LRC 歌词文本 */
  lyrics?: string | null;
  /** 在专辑或歌单里的序号 */
  trackNumber?: number;
  /** ID3 版本，老设备只认 v2.3 */
  id3Version?: '3' | '4';
  /** 是否内嵌封面。部分老车机遇到内嵌大图会读取失败 */
  embedCover?: boolean;
}

/**
 * 写入元数据。
 *
 * mp3 走 node-id3（纯 JS，不用重新编码，写完文件的音频数据一个字节没动）；
 * 其它容器走 ffmpeg -c copy，同样不重编码，只换容器头。
 * 不重编码这点很重要 —— 为了写个标签把音频重压一遍是纯粹的音质损失。
 */
export async function writeTags(filePath: string, input: TagInput): Promise<boolean> {
  const ext = extname(filePath).toLowerCase().replace('.', '');
  try {
    if (ext === 'mp3') return writeId3(filePath, input);
    return await writeViaFfmpeg(filePath, input, ext);
  } catch (err) {
    // 标签写失败不该让整个下载算失败，文件本身是好的
    logger.warn(`写入标签失败（文件仍然可用）：${filePath}`, err);
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * MP3
 * ------------------------------------------------------------------ */

function writeId3(filePath: string, input: TagInput): boolean {
  const { track, cover, lyrics, trackNumber, embedCover = true } = input;

  const tags: NodeID3.Tags = {
    title: track.title,
    artist: artistsToString(track.artists),
    ...(track.album ? { album: track.album } : {}),
    ...(trackNumber ? { trackNumber: String(trackNumber) } : {}),
    // 把来源写进注释，日后想知道这个文件是哪儿来的能查到
    comment: {
      language: 'chi',
      text: `via fuck-music · ${track.platform}${track.id ? `:${track.id}` : ''}`,
    },
  };

  if (embedCover && cover && cover.length > 0) {
    tags.image = {
      mime: sniffImageMime(cover),
      type: { id: 3, name: 'front cover' },
      description: 'cover',
      imageBuffer: cover,
    };
  }

  if (lyrics) {
    // USLT 存整段歌词，绝大多数播放器和车机读的是这个帧
    tags.unsynchronisedLyrics = { language: 'chi', text: lyrics };
  }

  // node-id3 默认写 v2.3，正好是老设备要的版本
  const ok = NodeID3.write(tags, filePath);
  if (ok !== true) {
    logger.warn(`node-id3 写入返回异常：${String(ok)}`);
    return false;
  }
  return true;
}

/** 按魔数判断图片类型，不信任 URL 后缀 */
function sniffImageMime(buf: Buffer): string {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  return 'image/jpeg';
}

/* ------------------------------------------------------------------ *
 * 其它容器（flac / m4a / ogg …）
 * ------------------------------------------------------------------ */

async function writeViaFfmpeg(filePath: string, input: TagInput, ext: string): Promise<boolean> {
  const { track, cover, lyrics, trackNumber, embedCover = true } = input;
  const ffmpeg = await getFfmpeg();
  const tmp = `${filePath}.tag.${ext}`;

  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', filePath];

  // 封面作为第二路输入，attached_pic 处理
  const wantCover = embedCover && cover && cover.length > 0 && (ext === 'flac' || ext === 'm4a' || ext === 'mp4');
  let coverTmp = '';
  if (wantCover) {
    coverTmp = `${filePath}.cover.jpg`;
    writeFileSync(coverTmp, cover!);
    args.push('-i', coverTmp);
    args.push('-map', '0:a', '-map', '1:v', '-disposition:v', 'attached_pic');
  } else {
    args.push('-map', '0:a');
  }

  // -c copy 是关键：只改容器元数据，音频流原样搬过去
  args.push('-c', 'copy');

  const meta: [string, string][] = [
    ['title', track.title],
    ['artist', artistsToString(track.artists)],
    ['comment', `via fuck-music · ${track.platform}:${track.id}`],
  ];
  if (track.album) meta.push(['album', track.album]);
  if (trackNumber) meta.push(['track', String(trackNumber)]);
  if (lyrics) meta.push(['lyrics', lyrics]);

  for (const [k, v] of meta) args.push('-metadata', `${k}=${v}`);
  args.push(tmp);

  const res = await run(ffmpeg.path, { args, timeout: 120_000 });

  if (coverTmp) safeUnlink(coverTmp);

  if (res.code !== 0 || !existsSync(tmp)) {
    logger.warn(`ffmpeg 写标签失败：${res.stderr.slice(-300)}`);
    safeUnlink(tmp);
    return false;
  }

  safeUnlink(filePath);
  renameSync(tmp, filePath);
  return true;
}

function safeUnlink(p: string): void {
  try {
    if (existsSync(p)) unlinkSync(p);
  } catch {
    /* 清理失败不影响主流程 */
  }
}

/* ------------------------------------------------------------------ *
 * 读回标签，用于「转换」页展示本地文件信息
 * ------------------------------------------------------------------ */

export function readId3(filePath: string): { title?: string; artist?: string; album?: string } | null {
  try {
    const tags = NodeID3.read(filePath);
    return {
      ...(tags.title ? { title: tags.title } : {}),
      ...(tags.artist ? { artist: tags.artist } : {}),
      ...(tags.album ? { album: tags.album } : {}),
    };
  } catch {
    return null;
  }
}
