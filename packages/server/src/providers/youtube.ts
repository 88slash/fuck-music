import type { AudioSource, Playlist, Quality, SearchQuery, SearchResult, Track } from '@fm/shared';
import { PLATFORMS } from '@fm/shared';
import { AppError } from '../core/errors.js';
import { run, which } from '../core/exec.js';
import { getSettings } from '../core/settings.js';
import { log } from '../core/logger.js';
import type { FetchContext, MusicProvider, ResourceRef } from './types.js';
import { emptyResult } from './types.js';

const logger = log.child('youtube');

/**
 * YouTube / YouTube Music 适配器，完全建立在 yt-dlp 之上。
 *
 * 不自己实现 YouTube 的接口逆向 —— yt-dlp 有活跃的社区在跟进接口变化，
 * 复刻一份只会得到一个很快就坏掉的实现。没装 yt-dlp 时这个平台直接报错并给出安装指引。
 */

let resolved: { path: string | null; at: number } | null = null;

async function ytdlp(): Promise<string> {
  const configured = getSettings().ytDlpPath?.trim();
  // 缓存 1 分钟，避免每次搜索都去 which 一遍
  if (resolved && Date.now() - resolved.at < 60_000 && !configured) {
    if (resolved.path) return resolved.path;
  }

  const found = configured ? await which(configured) : ((await which('yt-dlp')) ?? (await which('youtube-dl')));
  resolved = { path: found, at: Date.now() };

  if (!found) {
    throw new AppError('YTDLP_MISSING', '没找到 yt-dlp', {
      status: 400,
      hint:
        'YouTube 平台依赖 yt-dlp。macOS 装法：brew install yt-dlp；' +
        '也可以 pipx install yt-dlp。装好后在「设置」里留空即可自动探测，或手动填绝对路径。',
    });
  }
  return found;
}

export async function ytDlpAvailable(): Promise<boolean> {
  try {
    await ytdlp();
    return true;
  } catch {
    return false;
  }
}

/** yt-dlp --flat-playlist -J 的条目 */
interface YtEntry {
  id?: string;
  title?: string;
  url?: string;
  duration?: number;
  uploader?: string;
  channel?: string;
  artist?: string;
  track?: string;
  album?: string;
  thumbnails?: { url?: string; width?: number }[];
  thumbnail?: string;
  webpage_url?: string;
}

function bestThumb(e: YtEntry): string | undefined {
  if (e.thumbnail) return e.thumbnail;
  const list = (e.thumbnails ?? []).filter((t) => t.url);
  if (!list.length) return undefined;
  return list.sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url;
}

function normEntry(e: YtEntry): Track | null {
  const id = e.id;
  const title = e.track ?? e.title;
  if (!id || !title) return null;
  const artist = e.artist ?? e.uploader ?? e.channel ?? 'YouTube';
  return {
    id,
    platform: 'youtube',
    title,
    // YouTube Music 的 artist 字段可能是 "A, B" 或 "A & B"
    artists: artist.split(/,|&|、|\sfeat\.?\s/i).map((s) => s.trim()).filter(Boolean),
    ...(e.album ? { album: e.album } : {}),
    durationMs: Math.round((e.duration ?? 0) * 1000),
    ...(bestThumb(e) ? { cover: bestThumb(e)! } : {}),
    webUrl: e.webpage_url ?? `https://www.youtube.com/watch?v=${id}`,
    unavailable: false,
  };
}

/** 把 yt-dlp 的输出解析成条目数组，兼容 -J 和 --print-json 两种形态 */
function parseEntries(stdout: string): YtEntry[] {
  const text = stdout.trim();
  if (!text) return [];
  // -J 输出单个 JSON；--print-json 是逐行 JSON
  const out: YtEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    try {
      const obj = JSON.parse(s) as YtEntry & { entries?: YtEntry[] };
      if (Array.isArray(obj.entries)) out.push(...obj.entries.filter(Boolean));
      else out.push(obj);
    } catch {
      /* 跳过解析不了的行 */
    }
  }
  return out;
}

function proxyArgs(): string[] {
  const proxy = getSettings().proxy?.trim();
  return proxy ? ['--proxy', proxy] : [];
}

export const youtubeProvider: MusicProvider = {
  meta: PLATFORMS.youtube,

  async search(query: SearchQuery, ctx: FetchContext): Promise<SearchResult> {
    const out = emptyResult(query);
    if (query.type !== 'track') return out;

    const bin = await ytdlp();
    // ytsearch 不支持翻页，用 page*pageSize 多取一些再切片
    const want = query.page * query.pageSize;
    const res = await run(bin, {
      args: [
        `ytsearch${Math.min(want, 100)}:${query.keyword}`,
        '--flat-playlist',
        '-J',
        '--no-warnings',
        '--ignore-errors',
        ...proxyArgs(),
      ],
      timeout: 60_000,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });

    const entries = parseEntries(res.stdout);
    const all = entries.map(normEntry).filter((t): t is Track => Boolean(t));
    out.tracks = all.slice((query.page - 1) * query.pageSize, want);
    out.total = all.length;
    out.hasMore = all.length >= want;
    return out;
  },

  async getPlaylist(id: string, ctx: FetchContext): Promise<Playlist> {
    const bin = await ytdlp();
    const url = id.startsWith('http') ? id : `https://www.youtube.com/playlist?list=${id}`;
    const res = await run(bin, {
      args: [url, '--flat-playlist', '-J', '--no-warnings', '--ignore-errors', ...proxyArgs()],
      timeout: 120_000,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });

    let head: { title?: string; uploader?: string; thumbnails?: { url?: string; width?: number }[] } = {};
    try {
      head = JSON.parse(res.stdout.trim().split(/\r?\n/)[0] ?? '{}') as typeof head;
    } catch {
      /* 头部信息拿不到不影响曲目 */
    }

    const tracks = parseEntries(res.stdout).map(normEntry).filter((t): t is Track => Boolean(t));
    if (!tracks.length) {
      throw new AppError('YT_EMPTY', `这个 YouTube 歌单没取到曲目`, {
        status: 404,
        hint: res.stderr.slice(-300) || '确认歌单是公开的（不是「不公开列出」以外的私有状态）。',
      });
    }
    logger.info(`YouTube 歌单取到 ${tracks.length} 首`);

    return {
      id,
      platform: 'youtube',
      name: head.title ?? `YouTube 歌单`,
      ...(head.thumbnails?.[0]?.url ? { cover: head.thumbnails[0].url } : {}),
      ...(head.uploader ? { creator: head.uploader } : {}),
      trackCount: tracks.length,
      webUrl: url,
      tracks,
    };
  },

  async resolveAudio(track: Track, quality: Quality, ctx: FetchContext): Promise<AudioSource | null> {
    const bin = await ytdlp();
    // 按目标码率挑格式，避免下一个 256k opus 再降到 128k 白费流量
    const targetKbps = quality === '128k' ? 128 : quality === '192k' ? 192 : 320;
    const format = `bestaudio[abr<=${targetKbps + 40}]/bestaudio/best`;

    const res = await run(bin, {
      args: [
        `https://www.youtube.com/watch?v=${track.id}`,
        '-f',
        format,
        '--print',
        '%(urls)s|||%(abr)s|||%(ext)s|||%(filesize_approx)s',
        '--no-warnings',
        '--no-playlist',
        ...proxyArgs(),
      ],
      timeout: 60_000,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });

    const line = res.stdout.split(/\r?\n/).find((l) => l.includes('|||'));
    if (!line) {
      logger.debug(`${track.id} 解析失败：${res.stderr.slice(-200)}`);
      return null;
    }
    const [url, abr, ext, size] = line.split('|||');
    if (!url || !/^https?:/.test(url)) return null;

    const kbps = Number(abr) || 0;
    return {
      url: url.trim(),
      quality: kbps >= 256 ? '320k' : kbps >= 160 ? '192k' : '128k',
      format: (ext ?? 'webm').trim(),
      ...(Number(size) > 0 ? { size: Number(size) } : {}),
      resolvedBy: 'youtube:yt-dlp',
    };
  },

  parseUrl(url: string): ResourceRef | null {
    if (!/youtube\.com|youtu\.be|music\.youtube\.com/.test(url)) return null;
    let m = /[?&]list=([\w-]+)/.exec(url);
    if (m?.[1]) return { platform: 'youtube', type: 'playlist', id: m[1] };
    m = /[?&]v=([\w-]+)/.exec(url) ?? /youtu\.be\/([\w-]+)/.exec(url);
    if (m?.[1]) return { platform: 'youtube', type: 'track', id: m[1] };
    return null;
  },
};
