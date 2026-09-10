import type {
  Album,
  Artist,
  AudioSource,
  Playlist,
  Quality,
  SearchQuery,
  SearchResult,
  Track,
} from '@fm/shared';
import { PLATFORMS } from '@fm/shared';
import { getJson, request, probeUrl, DESKTOP_UA } from '../core/http.js';
import { Errors } from '../core/errors.js';
import { log } from '../core/logger.js';
import type { FetchContext, MusicProvider, ResourceRef } from './types.js';
import { emptyResult } from './types.js';

const logger = log.child('kuwo');

const HEADERS = {
  referer: 'https://www.kuwo.cn/',
  'user-agent': DESKTOP_UA,
};

/* ------------------------------------------------------------------ *
 * 单引号 JSON 解析
 *
 * search.kuwo.cn/r.s 返回的是 {'KEY':'value'} 这种非标准 JSON。
 * 不能简单地把 ' 全换成 "，因为英文歌名里有撇号（Don't Stop Me Now）。
 * 这里用状态机扫一遍：只有当引号后面紧跟 , : } ] 或字符串结束时才当作定界符。
 * ------------------------------------------------------------------ */

export function parseSingleQuotedJson<T>(input: string): T {
  const src = input.trim();
  let out = '';
  let i = 0;
  let inStr = false;

  while (i < src.length) {
    const ch = src[i]!;

    if (!inStr) {
      if (ch === "'") {
        inStr = true;
        out += '"';
      } else {
        out += ch;
      }
      i += 1;
      continue;
    }

    // 字符串内部
    if (ch === "'") {
      // 往后跳过空白，看下一个有意义的字符决定这是不是结束引号
      let j = i + 1;
      while (j < src.length && /\s/.test(src[j]!)) j += 1;
      const next = src[j];
      if (next === undefined || next === ',' || next === ':' || next === '}' || next === ']') {
        inStr = false;
        out += '"';
        i += 1;
        continue;
      }
      // 是内容里的撇号，原样保留（JSON 里单引号无需转义）
      out += "'";
      i += 1;
      continue;
    }

    if (ch === '"') {
      out += '\\"';
    } else if (ch === '\\') {
      out += '\\\\';
    } else if (ch === '\n') {
      out += '\\n';
    } else if (ch === '\r') {
      out += '\\r';
    } else if (ch === '\t') {
      out += '\\t';
    } else if (ch.charCodeAt(0) < 0x20) {
      out += `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
    } else {
      out += ch;
    }
    i += 1;
  }

  try {
    return JSON.parse(out) as T;
  } catch (err) {
    throw Errors.upstream('酷我返回的数据解析失败', out.slice(0, 160), err);
  }
}

/* ------------------------------------------------------------------ *
 * 原始形状
 * ------------------------------------------------------------------ */

interface KwAbsItem {
  NAME?: string;
  ARTIST?: string;
  ALBUM?: string;
  ALBUMID?: string;
  ARTISTID?: string;
  ALBUMNUM?: string;
  MUSICNUM?: string;
  /** 秒 */
  DURATION?: string;
  MUSICRID?: string;
  DC_TARGETID?: string;
  /** 形如 MP3128|MP3H|OGG192|... */
  FORMATS?: string;
  /** 形如 level:p,bitrate:320,format:mp3,size:8.03Mb;... */
  MINFO?: string;
  web_albumpic_short?: string;
  web_artistpic_short?: string;
  PAY?: string;
}

/** 专辑 / 歌单结果用的是小写字段 */
interface KwLowerItem {
  id?: string;
  name?: string;
  artist?: string;
  artistid?: string;
  albumid?: string;
  pic?: string;
  hts_pic?: string;
  musiccnt?: string;
  songnum?: string;
  nickname?: string;
  intro?: string;
  pub?: string;
  DC_TARGETID?: string;
}

/** 专辑封面是 "300/s4s47/67/2873018311.jpg" 这种相对路径 */
function albumPic(pic: string | undefined): string | undefined {
  if (!pic) return undefined;
  if (/^https?:/.test(pic)) return pic.replace(/^http:/, 'https:');
  return `https://img2.kuwo.cn/star/albumcover/${pic.replace(/^\//, '')}`;
}

/** 酷我把 &nbsp; 之类的实体直接写进了字段值 */
function unescapeKw(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 酷我封面是相对路径，要拼 CDN 前缀 */
function coverUrl(short: string | undefined): string | undefined {
  if (!short) return undefined;
  if (/^https?:/.test(short)) return short.replace(/^http:/, 'https:');
  return `https://img2.kuwo.cn/star/albumcover/${short.replace(/^\//, '')}`;
}

function ridOf(item: KwAbsItem): string {
  const fromMusicRid = item.MUSICRID?.replace(/^MUSIC_/, '');
  return fromMusicRid || item.DC_TARGETID || '';
}

/** 从 FORMATS 判断这首歌最高能到什么档位 */
function bestQualityFromFormats(formats: string | undefined): Quality {
  if (!formats) return '128k';
  const f = formats.toUpperCase();
  if (f.includes('AL') || f.includes('FLAC')) return 'flac';
  if (f.includes('MP3H') || f.includes('MP3192')) return '320k';
  return '128k';
}

function normItem(item: KwAbsItem): Track | null {
  const rid = ridOf(item);
  if (!rid || !item.NAME) return null;
  const artists = (item.ARTIST ?? '')
    .split(/&|、|,|\//)
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    id: rid,
    platform: 'kuwo',
    title: stripEm(item.NAME),
    artists: artists.length ? artists.map(stripEm) : ['未知歌手'],
    ...(item.ALBUM ? { album: stripEm(item.ALBUM) } : {}),
    durationMs: Number(item.DURATION ?? 0) * 1000,
    ...(coverUrl(item.web_albumpic_short) ? { cover: coverUrl(item.web_albumpic_short)! } : {}),
    webUrl: `https://www.kuwo.cn/play_detail/${rid}`,
    vip: item.PAY === '1',
    unavailable: false,
    extra: {
      ...(item.ALBUMID ? { albumId: item.ALBUMID } : {}),
      ...(item.ARTISTID ? { artistId: item.ARTISTID } : {}),
      maxQuality: bestQualityFromFormats(item.FORMATS),
    },
  };
}

/** 搜索结果里的关键词高亮标签 */
function stripEm(s: string): string {
  return s.replace(/<\/?em>/g, '').trim();
}

/** 请求的档位 -> 酷我 br 参数的降级链 */
const BR_CHAIN: Record<Quality, string[]> = {
  hires: ['2000kflac', '320kmp3', '128kmp3'],
  flac: ['2000kflac', '320kmp3', '128kmp3'],
  '320k': ['320kmp3', '128kmp3'],
  '192k': ['192kmp3', '320kmp3', '128kmp3'],
  '128k': ['128kmp3'],
};

function qualityFromBr(br: string, bitrate?: number): Quality {
  if (br.includes('flac')) return 'flac';
  if (bitrate && bitrate >= 320) return '320k';
  if (bitrate && bitrate >= 192) return '192k';
  if (br.startsWith('320')) return '320k';
  if (br.startsWith('192')) return '192k';
  return '128k';
}

/* ------------------------------------------------------------------ *
 * Provider
 * ------------------------------------------------------------------ */

export const kuwoProvider: MusicProvider = {
  meta: PLATFORMS.kuwo,

  async search(query: SearchQuery, ctx: FetchContext): Promise<SearchResult> {
    const out = emptyResult(query);
    const pn = query.page - 1;

    // 同一个 r.s 入口靠 ft 区分类型，但每种类型的容器名和字段名都不一样：
    //   music    -> abslist，字段全大写（NAME / ARTIST）
    //   album    -> albumlist，字段全小写（name / artist / albumid）
    //   artist   -> abslist，大写字段
    //   playlist -> abslist，小写字段（name / DC_TARGETID / hts_pic）
    const ft =
      query.type === 'track'
        ? 'music'
        : query.type === 'album'
          ? 'album'
          : query.type === 'artist'
            ? 'artist'
            : 'playlist';

    const res = await request('https://search.kuwo.cn/r.s', {
      query: {
        all: query.keyword,
        ft,
        itemset: 'web_2013',
        client: 'kt',
        pn,
        rn: query.pageSize,
        rformat: 'json',
        encoding: 'utf8',
        vipver: 'MUSIC_9.0.5.0_W1',
      },
      headers: HEADERS,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });

    const data = parseSingleQuotedJson<{
      TOTAL?: string;
      HIT?: string;
      abslist?: (KwAbsItem & KwLowerItem)[];
      albumlist?: KwLowerItem[];
    }>(res.text);

    const abslist = data.abslist ?? [];
    const total = Number(data.TOTAL ?? data.HIT ?? 0) || abslist.length;

    switch (query.type) {
      case 'track':
        out.tracks = abslist.map(normItem).filter((t): t is Track => Boolean(t));
        break;

      case 'album':
        out.albums = (data.albumlist ?? [])
          .filter((a) => a.name)
          .map<Album>((a) => ({
            id: a.albumid ?? a.id ?? '',
            platform: 'kuwo',
            name: unescapeKw(a.name!),
            artists: a.artist ? [unescapeKw(a.artist)] : ['未知歌手'],
            ...(albumPic(a.pic) ? { cover: albumPic(a.pic)! } : {}),
            ...(a.musiccnt ? { trackCount: Number(a.musiccnt) } : {}),
            ...(a.pub ? { publishDate: a.pub } : {}),
            webUrl: `https://www.kuwo.cn/album_detail/${a.albumid ?? ''}`,
          }));
        break;

      case 'artist':
        out.artists = abslist
          .filter((a) => a.NAME || a.ARTIST)
          .map<Artist>((a) => ({
            id: a.ARTISTID ?? ridOf(a),
            platform: 'kuwo',
            name: unescapeKw(stripEm(a.ARTIST ?? a.NAME ?? '')),
            ...(a.ALBUMNUM ? { albumCount: Number(a.ALBUMNUM) } : {}),
            ...(a.MUSICNUM ? { trackCount: Number(a.MUSICNUM) } : {}),
            webUrl: `https://www.kuwo.cn/singer_detail/${a.ARTISTID ?? ''}`,
          }));
        break;

      case 'playlist':
        out.playlists = abslist
          .filter((p) => p.name && p.DC_TARGETID)
          .map((p) => ({
            id: p.DC_TARGETID!,
            platform: 'kuwo' as const,
            name: unescapeKw(p.name!),
            ...(p.hts_pic ? { cover: p.hts_pic.replace(/^http:/, 'https:') } : {}),
            ...(p.nickname ? { creator: unescapeKw(p.nickname) } : {}),
            ...(p.songnum ? { trackCount: Number(p.songnum) } : {}),
            ...(p.intro ? { description: unescapeKw(p.intro).slice(0, 300) } : {}),
            webUrl: `https://www.kuwo.cn/playlist_detail/${p.DC_TARGETID}`,
          }));
        break;
    }

    out.total = total;
    out.hasMore = pn * query.pageSize + query.pageSize < total;
    return out;
  },

  async getPlaylist(id: string, ctx: FetchContext): Promise<Playlist> {
    const res = await getJson<{
      result?: string;
      title?: string;
      pic?: string;
      info?: string;
      uname?: string;
      total?: number;
      musiclist?: {
        id?: string | number;
        name?: string;
        artist?: string;
        album?: string;
        duration?: string | number;
        pic?: string;
        isstar?: number;
      }[];
    }>('https://nplserver.kuwo.cn/pl.svc', {
      query: {
        op: 'getlistinfo',
        pid: id,
        pn: 0,
        rn: 1000,
        encode: 'utf8',
        keyset: 'pl2012',
        vipver: 'MUSIC_9.0.5.0_W1',
        newver: 1,
      },
      headers: HEADERS,
      timeout: 25_000,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });

    const list = res.musiclist ?? [];
    if (!list.length) {
      throw Errors.notFound(
        `酷我歌单 ${id} 没有取到歌曲`,
        '确认歌单是公开的，并且用的是 playlist_detail 后面那串数字。',
      );
    }

    return {
      id,
      platform: 'kuwo',
      name: res.title || `酷我歌单 ${id}`,
      ...(res.pic ? { cover: res.pic.replace(/^http:/, 'https:') } : {}),
      ...(res.uname ? { creator: res.uname } : {}),
      trackCount: res.total ?? list.length,
      ...(res.info ? { description: res.info } : {}),
      webUrl: `https://www.kuwo.cn/playlist_detail/${id}`,
      tracks: list
        .filter((m) => m.id && m.name)
        .map<Track>((m) => ({
          id: String(m.id),
          platform: 'kuwo',
          title: m.name!,
          artists: (m.artist ?? '')
            .split(/&|、|,|\//)
            .map((s) => s.trim())
            .filter(Boolean) || ['未知歌手'],
          ...(m.album ? { album: m.album } : {}),
          durationMs: Number(m.duration ?? 0) * 1000,
          ...(m.pic ? { cover: m.pic.replace(/^http:/, 'https:') } : {}),
          webUrl: `https://www.kuwo.cn/play_detail/${m.id}`,
          vip: m.isstar === 1,
          unavailable: false,
        })),
    };
  },

  async resolveAudio(track: Track, quality: Quality, ctx: FetchContext): Promise<AudioSource | null> {
    // 移动端签名接口，能直接给出可下载直链
    for (const br of BR_CHAIN[quality]) {
      try {
        const res = await getJson<{
          code?: number;
          data?: { url?: string; bitrate?: number; format?: string; duration?: number };
        }>('https://mobi.kuwo.cn/mobi.s', {
          query: {
            f: 'web',
            source: 'kwplayer_ar_4.9.2.5_qq.apk',
            type: 'convert_url_with_sign',
            br,
            rid: track.id,
          },
          headers: { ...HEADERS, 'user-agent': DESKTOP_UA },
          retries: 0,
          timeout: 12_000,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });

        const url = res.data?.url;
        // 识别酷我返回的试听片段：
        // 1. bitrate === 1 是酷我标志性的试听码率
        // 2. 原曲时长超 45 秒，但接口返回的 duration 明显不足（如只有十几秒试听）
        const isTrial =
          res.data?.bitrate === 1 ||
          (Boolean(res.data?.duration) &&
            res.data!.duration! > 0 &&
            (track.durationMs ?? 0) > 45_000 &&
            res.data!.duration! < 30);

        if (url && !isTrial) {
          return {
            url: url.replace(/^http:/, 'https:'),
            quality: qualityFromBr(br, res.data?.bitrate),
            format: res.data?.format?.toLowerCase() || (br.includes('flac') ? 'flac' : 'mp3'),
            duration: res.data?.duration,
            headers: HEADERS,
            resolvedBy: `kuwo:mobi(${br})`,
          };
        }
      } catch (err) {
        logger.debug(`${track.title} 档位 ${br} 失败：`, err);
      }
    }

    // 兜底：老的 antiserver 接口，只有 128k
    try {
      const res = await request('https://antiserver.kuwo.cn/anti.s', {
        query: { type: 'convert_url', format: 'mp3', response: 'url', rid: `MUSIC_${track.id}` },
        headers: HEADERS,
        retries: 0,
        timeout: 12_000,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });
      const url = res.text.trim();
      if (/^https?:\/\//.test(url)) {
        // 如果原曲大于 60 秒，探测该文件大小，若不足 300KB 说明是十几秒的试听片段，直接丢弃
        let size: number | undefined;
        if ((track.durationMs ?? 0) > 60_000) {
          const probe = await probeUrl(url, HEADERS).catch(() => null);
          if (probe?.size) {
            size = probe.size;
            if (size < 300_000) {
              logger.debug(`${track.title} antiserver 返回的是试听片段（${size}字节），跳过`);
              return null;
            }
          }
        }
        return {
          url: url.replace(/^http:/, 'https:'),
          quality: '128k',
          format: 'mp3',
          ...(size ? { size } : {}),
          headers: HEADERS,
          resolvedBy: 'kuwo:anti',
        };
      }
    } catch (err) {
      logger.debug(`${track.title} antiserver 也失败：`, err);
    }
    return null;
  },

  async getLyrics(track: Track, ctx: FetchContext): Promise<string | null> {
    const res = await getJson<{
      data?: { lrclist?: { time?: string; lineLyric?: string }[] };
    }>('https://m.kuwo.cn/newh5/singles/songinfoandlrc', {
      query: { musicId: track.id, httpsStatus: 1 },
      headers: { ...HEADERS, referer: 'https://m.kuwo.cn/' },
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    }).catch(() => ({}) as { data?: { lrclist?: { time?: string; lineLyric?: string }[] } });

    const lines = res.data?.lrclist ?? [];
    if (!lines.length) return null;
    // 酷我给的是秒数 + 文本，转成标准 LRC 时间戳
    return lines
      .map((l) => {
        const sec = Number(l.time ?? 0);
        const m = Math.floor(sec / 60);
        const s = (sec % 60).toFixed(2).padStart(5, '0');
        return `[${String(m).padStart(2, '0')}:${s}]${l.lineLyric ?? ''}`;
      })
      .join('\n');
  },

  parseUrl(url: string): ResourceRef | null {
    if (!/kuwo\.cn/.test(url)) return null;
    let m = /playlist_detail\/(\d+)/.exec(url) ?? /[?&]pid=(\d+)/.exec(url);
    if (m?.[1]) return { platform: 'kuwo', type: 'playlist', id: m[1] };
    m = /album_detail\/(\d+)/.exec(url);
    if (m?.[1]) return { platform: 'kuwo', type: 'album', id: m[1] };
    m = /singer_detail\/(\d+)/.exec(url);
    if (m?.[1]) return { platform: 'kuwo', type: 'artist', id: m[1] };
    m = /play_detail\/(\d+)/.exec(url) ?? /[?&]rid=(?:MUSIC_)?(\d+)/.exec(url);
    if (m?.[1]) return { platform: 'kuwo', type: 'track', id: m[1] };
    return null;
  },
};
