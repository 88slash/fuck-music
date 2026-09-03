import type { Playlist, PlatformId, Track } from '@fm/shared';
import { PLATFORMS } from '@fm/shared';
import { request } from '../core/http.js';
import { Errors } from '../core/errors.js';
import { log } from '../core/logger.js';
import { contextFor, getProvider, parseAnyUrl } from '../providers/index.js';
import type { ResourceRef } from '../providers/types.js';
import { parsePastedText, parsedToTracks, type FieldOrder } from './parse-text.js';

const logger = log.child('import');

/* ------------------------------------------------------------------ *
 * 短链展开
 * ------------------------------------------------------------------ */

/** 各平台的分享短链域名 */
const SHORT_LINK_HOSTS = /^https?:\/\/(?:163cn\.tv|b23\.tv|c6\.y\.qq\.com|t1\.kugou\.com|kuwo\.cn\/newh5app|spotify\.link|music\.apple\.com\/[a-z]{2}\/x)/i;

/**
 * 展开短链。
 * 只跟随重定向读 Location，不下载正文；最多跳 5 次防环。
 */
export async function expandShortLink(url: string): Promise<string> {
  if (!SHORT_LINK_HOSTS.test(url)) return url;

  let current = url;
  for (let i = 0; i < 5; i += 1) {
    const res = await request(current, {
      method: 'GET',
      redirect: 'manual',
      retries: 0,
      timeout: 10_000,
    }).catch(() => null);
    if (!res) break;

    const loc = res.headers['location'];
    if (!loc) {
      // 有些短链是靠页面里的 JS 跳转，从正文里捞一次
      const m = /(?:window\.location(?:\.href)?\s*=\s*|url=)["']?(https?:\/\/[^"'\s>]+)/i.exec(res.text);
      if (m?.[1]) {
        current = m[1];
        continue;
      }
      break;
    }
    current = loc.startsWith('http') ? loc : new URL(loc, current).toString();
    if (!SHORT_LINK_HOSTS.test(current)) break;
  }

  if (current !== url) logger.info(`短链展开：${url} -> ${current}`);
  return current;
}

/* ------------------------------------------------------------------ *
 * 统一导入入口
 * ------------------------------------------------------------------ */

export interface ImportResult {
  playlist: Playlist;
  /** 这次导入是怎么来的，前端拿来给用户一个交代 */
  source: {
    kind: 'url' | 'text' | 'file';
    detail: string;
    ref?: ResourceRef;
  };
  /** 文本导入时没能解析的行 */
  skipped?: string[];
}

/**
 * 输入可以是链接、纯数字 ID、或一大段文本，自己判断走哪条路。
 * 这就是「一键导入」背后的那个「一键」。
 */
export async function importFromInput(
  input: string,
  opts: { platform?: PlatformId; order?: FieldOrder } = {},
): Promise<ImportResult> {
  const trimmed = input.trim();
  if (!trimmed) throw Errors.badRequest('没有可导入的内容');

  // 单行且像链接 -> 走平台接口
  const singleLine = !/\n/.test(trimmed);
  const looksLikeUrl = /^https?:\/\//i.test(trimmed);

  if (singleLine && looksLikeUrl) {
    const expanded = await expandShortLink(trimmed);
    const ref = parseAnyUrl(expanded);
    if (!ref) {
      throw Errors.unsupported(
        '这个链接认不出来',
        '目前支持网易云 / QQ音乐 / 酷我 / 酷狗 / B站 / Spotify / Apple Music / YouTube 的歌单、专辑、歌手、单曲链接。' +
          '也可以直接把歌名粘贴进来。',
      );
    }
    return { playlist: await fetchByRef(ref), source: { kind: 'url', detail: expanded, ref } };
  }

  // 单行纯数字/ID + 指定了平台 -> 当歌单 ID
  if (singleLine && opts.platform && /^[\w-]{1,64}$/.test(trimmed)) {
    const ref: ResourceRef = { platform: opts.platform, type: 'playlist', id: trimmed };
    return { playlist: await fetchByRef(ref), source: { kind: 'url', detail: `${opts.platform}:${trimmed}`, ref } };
  }

  // 其余情况按文本解析
  return importFromText(trimmed, opts.order ?? 'auto');
}

/** 按解析出的资源引用去对应平台取完整曲目 */
export async function fetchByRef(ref: ResourceRef, signal?: AbortSignal): Promise<Playlist> {
  const provider = getProvider(ref.platform);
  const ctx = contextFor(ref.platform, signal);
  const meta = PLATFORMS[ref.platform];

  switch (ref.type) {
    case 'playlist': {
      if (!provider.getPlaylist) {
        throw Errors.unsupported(`${meta.name} 暂不支持歌单导入`, meta.note);
      }
      return provider.getPlaylist(ref.id, ctx);
    }
    case 'album': {
      if (!provider.getAlbum) throw Errors.unsupported(`${meta.name} 暂不支持专辑导入`, meta.note);
      return provider.getAlbum(ref.id, ctx);
    }
    case 'artist': {
      if (!provider.getArtistTracks) {
        throw Errors.unsupported(`${meta.name} 暂不支持按歌手导入`, meta.note);
      }
      return provider.getArtistTracks(ref.id, ctx);
    }
    case 'track': {
      // 单曲也包成一个只有一首的歌单，下游逻辑就不用分叉了
      const tracks = provider.getTracks
        ? await provider.getTracks([ref.id], ctx)
        : ([] as Track[]);
      if (!tracks.length) {
        throw Errors.notFound(
          `取不到这首歌的详情`,
          `${meta.name} 的单曲直接导入需要详情接口，可以改用搜索找到它再加入下载。`,
        );
      }
      const first = tracks[0]!;
      return {
        id: ref.id,
        platform: ref.platform,
        name: `${first.artists.join(' / ')} - ${first.title}`,
        ...(first.cover ? { cover: first.cover } : {}),
        trackCount: tracks.length,
        tracks,
      };
    }
  }
}

/* ------------------------------------------------------------------ *
 * 文本导入
 * ------------------------------------------------------------------ */

export function importFromText(text: string, order: FieldOrder = 'auto'): ImportResult {
  const { items, skipped } = parsePastedText(text, order);
  if (!items.length) {
    throw Errors.badRequest(
      '这段文本里没解析出歌曲',
      '每行放一首歌，形如「周杰伦 - 晴天」。也支持 CSV / TSV，或者从音乐 App 里直接复制的分享文案。',
    );
  }
  const tracks = parsedToTracks(items);
  logger.info(`文本导入 ${tracks.length} 首，跳过 ${skipped.length} 行`);

  return {
    playlist: {
      id: `text-${Date.now()}`,
      platform: 'local',
      name: `粘贴导入 ${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      trackCount: tracks.length,
      description: `从文本解析，共 ${tracks.length} 首`,
      tracks,
    },
    source: { kind: 'text', detail: `${items.length} 行` },
    skipped,
  };
}

/* ------------------------------------------------------------------ *
 * 文件导入
 * ------------------------------------------------------------------ */

/**
 * 从文件内容导入。
 * 按内容特征自动判断格式，不依赖扩展名 —— 用户经常把 m3u 存成 txt。
 */
export function importFromFile(filename: string, content: string): ImportResult {
  const head = content.slice(0, 4096);

  // 本项目自己导出的 JSON
  if (/^\s*[[{]/.test(head)) {
    const parsed = importJson(content, filename);
    if (parsed) return parsed;
  }

  // M3U / M3U8 播放列表
  if (/^\s*#EXTM3U/im.test(head) || /#EXTINF:/i.test(head)) {
    return importM3u(content, filename);
  }

  // 其余交给文本解析器（它自己能认出 CSV / TSV）
  const res = importFromText(content, 'auto');
  return {
    ...res,
    playlist: { ...res.playlist, name: stripExt(filename) || res.playlist.name },
    source: { kind: 'file', detail: filename },
  };
}

function importJson(content: string, filename: string): ImportResult | null {
  try {
    const data = JSON.parse(content) as unknown;

    // 形态一：本项目导出的完整歌单对象
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const obj = data as Partial<Playlist>;
      if (Array.isArray(obj.tracks) && obj.tracks.length) {
        const tracks = obj.tracks.filter((t): t is Track => Boolean(t?.title));
        return {
          playlist: {
            id: obj.id ?? `json-${Date.now()}`,
            platform: obj.platform ?? 'local',
            name: obj.name ?? stripExt(filename),
            ...(obj.cover ? { cover: obj.cover } : {}),
            ...(obj.creator ? { creator: obj.creator } : {}),
            trackCount: tracks.length,
            tracks,
          },
          source: { kind: 'file', detail: filename },
        };
      }
    }

    // 形态二：裸数组，元素里有 title/name 就认
    if (Array.isArray(data)) {
      const tracks: Track[] = [];
      for (const [idx, raw] of data.entries()) {
        if (!raw || typeof raw !== 'object') continue;
        const o = raw as Record<string, unknown>;
        const title = str(o['title'] ?? o['name'] ?? o['song'] ?? o['trackName']);
        if (!title) continue;
        const artistRaw = o['artists'] ?? o['artist'] ?? o['singer'] ?? o['artistName'];
        const artists = Array.isArray(artistRaw)
          ? artistRaw.map((a) => str(a)).filter(Boolean)
          : str(artistRaw)
            ? [str(artistRaw)]
            : [];
        tracks.push({
          id: str(o['id']) || `json-${idx}`,
          platform: (str(o['platform']) as PlatformId) || 'local',
          title,
          artists: artists.length ? artists : ['未知歌手'],
          ...(str(o['album']) ? { album: str(o['album']) } : {}),
          durationMs: Number(o['durationMs'] ?? o['duration'] ?? 0) || 0,
          ...(str(o['cover']) ? { cover: str(o['cover']) } : {}),
          unavailable: false,
        });
      }
      if (tracks.length) {
        return {
          playlist: {
            id: `json-${Date.now()}`,
            platform: 'local',
            name: stripExt(filename),
            trackCount: tracks.length,
            tracks,
          },
          source: { kind: 'file', detail: filename },
        };
      }
    }
  } catch {
    /* 不是合法 JSON，交给下游按文本处理 */
  }
  return null;
}

function importM3u(content: string, filename: string): ImportResult {
  const tracks: Track[] = [];
  let pendingTitle = '';
  let pendingDuration = 0;
  let playlistName = stripExt(filename);

  for (const line of content.split(/\r?\n/)) {
    const l = line.trim();
    if (!l) continue;

    if (/^#PLAYLIST:/i.test(l)) {
      playlistName = l.replace(/^#PLAYLIST:/i, '').trim() || playlistName;
      continue;
    }
    // #EXTINF:265,周杰伦 - 晴天
    const inf = /^#EXTINF:\s*(-?[\d.]+)\s*(?:,(.*))?$/i.exec(l);
    if (inf) {
      pendingDuration = Math.max(0, Math.round(Number(inf[1]) || 0)) * 1000;
      pendingTitle = (inf[2] ?? '').trim();
      continue;
    }
    if (l.startsWith('#')) continue;

    // 非注释行是媒体路径；有 EXTINF 就用它的标题，否则用文件名
    const label = pendingTitle || decodeURIComponent(l.split(/[/\\]/).pop() ?? l).replace(/\.\w{2,5}$/, '');
    const dash = label.split(/\s+-\s+/);
    const artists = dash.length >= 2 ? [dash[0]!.trim()] : [];
    const title = dash.length >= 2 ? dash.slice(1).join(' - ').trim() : label;

    tracks.push({
      id: `m3u-${tracks.length}`,
      platform: 'local',
      title,
      artists: artists.length ? artists : ['未知歌手'],
      durationMs: pendingDuration,
      unavailable: false,
      // 本地文件路径留着，转码功能可以直接拿它当输入
      extra: { localPath: /^(?:https?|file):/.test(l) || l.startsWith('/') ? l : '' },
    });
    pendingTitle = '';
    pendingDuration = 0;
  }

  if (!tracks.length) {
    throw Errors.badRequest('这个 M3U 文件里没有曲目');
  }
  return {
    playlist: {
      id: `m3u-${Date.now()}`,
      platform: 'local',
      name: playlistName,
      trackCount: tracks.length,
      tracks,
    },
    source: { kind: 'file', detail: filename },
  };
}

/* ------------------------------------------------------------------ *
 * 导出
 * ------------------------------------------------------------------ */

export type ExportFormat = 'json' | 'csv' | 'm3u' | 'txt';

export function exportPlaylist(playlist: Playlist, format: ExportFormat): { body: string; contentType: string; ext: string } {
  switch (format) {
    case 'json':
      return {
        body: JSON.stringify(playlist, null, 2),
        contentType: 'application/json; charset=utf-8',
        ext: 'json',
      };

    case 'csv': {
      const rows = [
        ['歌名', '歌手', '专辑', '时长(秒)', '平台', '平台ID', '链接'],
        ...playlist.tracks.map((t) => [
          t.title,
          t.artists.join(' / '),
          t.album ?? '',
          String(Math.round((t.durationMs ?? 0) / 1000)),
          t.platform,
          t.id,
          t.webUrl ?? '',
        ]),
      ];
      // Excel 打开 UTF-8 CSV 需要 BOM，否则中文乱码
      const body = '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
      return { body, contentType: 'text/csv; charset=utf-8', ext: 'csv' };
    }

    case 'm3u': {
      const lines = ['#EXTM3U', `#PLAYLIST:${playlist.name}`];
      for (const t of playlist.tracks) {
        const sec = Math.round((t.durationMs ?? 0) / 1000) || -1;
        lines.push(`#EXTINF:${sec},${t.artists.join(' / ')} - ${t.title}`);
        // 没有本地路径时写平台网页地址，至少还能点开听
        lines.push(String(t.extra?.localPath || t.webUrl || `${t.artists.join(' / ')} - ${t.title}`));
      }
      return { body: lines.join('\n'), contentType: 'audio/x-mpegurl; charset=utf-8', ext: 'm3u' };
    }

    case 'txt':
      return {
        body: playlist.tracks.map((t) => `${t.artists.join(' / ')} - ${t.title}`).join('\n'),
        contentType: 'text/plain; charset=utf-8',
        ext: 'txt',
      };
  }
}

function csvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function stripExt(name: string): string {
  return name.replace(/\.[^.]{1,8}$/, '').trim();
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
}
