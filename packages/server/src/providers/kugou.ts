import type {
  Album,
  AudioSource,
  Playlist,
  Quality,
  SearchQuery,
  SearchResult,
  Track,
} from '@fm/shared';
import { PLATFORMS } from '@fm/shared';
import { getJson, request, parseLooseJson, DESKTOP_UA, MOBILE_UA } from '../core/http.js';
import { Errors } from '../core/errors.js';
import { log } from '../core/logger.js';
import type { FetchContext, MusicProvider, ResourceRef } from './types.js';
import { emptyResult } from './types.js';

const logger = log.child('kugou');

const HEADERS = {
  referer: 'https://www.kugou.com/',
  'user-agent': DESKTOP_UA,
};

/* ------------------------------------------------------------------ *
 * 原始形状
 * ------------------------------------------------------------------ */

interface KgSong {
  ID?: string;
  FileHash?: string;
  FileSize?: number;
  Bitrate?: number;
  ExtName?: string;
  HQFileHash?: string;
  HQFileSize?: number;
  HQBitrate?: number;
  SQFileHash?: string;
  SQFileSize?: number;
  SQBitrate?: number;
  SQExtName?: string;
  ResFileHash?: string;
  ResFileSize?: number;
  SongName?: string;
  SingerName?: string;
  AlbumName?: string;
  AlbumID?: string;
  Duration?: number;
  Image?: string;
  AlbumImage?: string;
  MixSongID?: string | number;
  Audioid?: number;
  Singers?: { name: string; id: number }[];
  PayType?: number;
  Privilege?: number;
}

function coverOf(s: KgSong): string | undefined {
  const raw = s.Image ?? s.AlbumImage;
  if (!raw) return undefined;
  // 酷狗封面 URL 带 {size} 占位符
  return raw.replace('{size}', '480').replace(/^http:/, 'https:');
}

function stripEm(s: string): string {
  return s.replace(/<\/?em>/g, '').trim();
}

function normSong(s: KgSong): Track | null {
  if (!s.FileHash || !s.SongName) return null;
  // Singers 数组和 SingerName 字符串都可能带搜索高亮标签，两边都要清
  const artists = s.Singers?.length
    ? s.Singers.map((x) => stripEm(x.name)).filter(Boolean)
    : (s.SingerName ?? '')
        .split(/、|,|&|\//)
        .map((x) => stripEm(x))
        .filter(Boolean);

  return {
    id: s.FileHash.toUpperCase(),
    platform: 'kugou',
    title: stripEm(s.SongName),
    artists: artists.length ? artists : ['未知歌手'],
    ...(s.AlbumName ? { album: stripEm(s.AlbumName) } : {}),
    durationMs: (s.Duration ?? 0) * 1000,
    ...(coverOf(s) ? { cover: coverOf(s)! } : {}),
    webUrl: `https://www.kugou.com/song/#hash=${s.FileHash}&album_id=${s.AlbumID ?? ''}`,
    vip: (s.PayType ?? 0) > 0,
    unavailable: false,
    extra: {
      ...(s.AlbumID ? { albumId: s.AlbumID } : {}),
      ...(s.MixSongID ? { mixSongId: String(s.MixSongID) } : {}),
      ...(s.Audioid ? { audioId: s.Audioid } : {}),
      hash128: s.FileHash.toUpperCase(),
      ...(s.HQFileHash ? { hash320: s.HQFileHash.toUpperCase() } : {}),
      ...(s.SQFileHash ? { hashFlac: s.SQFileHash.toUpperCase() } : {}),
      ...(s.ResFileHash ? { hashHires: s.ResFileHash.toUpperCase() } : {}),
      size128: s.FileSize ?? 0,
      size320: s.HQFileSize ?? 0,
      sizeFlac: s.SQFileSize ?? 0,
    },
  };
}

/* ------------------------------------------------------------------ *
 * Provider
 * ------------------------------------------------------------------ */

export const kugouProvider: MusicProvider = {
  meta: PLATFORMS.kugou,

  async search(query: SearchQuery, ctx: FetchContext): Promise<SearchResult> {
    const out = emptyResult(query);

    if (query.type === 'track') {
      const res = await getJson<{
        status?: number;
        data?: { total?: number; lists?: KgSong[] };
      }>('https://songsearch.kugou.com/song_search_v2', {
        query: {
          keyword: query.keyword,
          page: query.page,
          pagesize: query.pageSize,
          userid: 0,
          platform: 'WebFilter',
          tag: 'em',
          filter: 2,
          iscorrection: 1,
          privilege_filter: 0,
        },
        headers: HEADERS,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });
      out.tracks = (res.data?.lists ?? []).map(normSong).filter((t): t is Track => Boolean(t));
      out.total = res.data?.total ?? out.tracks.length;
    } else if (query.type === 'album') {
      const res = await getJson<{
        data?: {
          total?: number;
          info?: {
            albumid?: number;
            albumname?: string;
            singername?: string;
            imgurl?: string;
            songcount?: number;
            publishtime?: string;
          }[];
        };
      }>('https://mobilecdn.kugou.com/api/v3/search/album', {
        query: { version: 9108, iscorrection: 1, highlight: '', plat: 0, keyword: query.keyword, pagesize: query.pageSize, page: query.page, sver: 2, with_res_tag: 0 },
        headers: HEADERS,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      }).catch(() => ({}) as { data?: { total?: number; info?: [] } });

      out.albums = (res.data?.info ?? []).map<Album>((a) => ({
        id: String(a.albumid ?? ''),
        platform: 'kugou',
        name: a.albumname ?? '',
        artists: a.singername ? [a.singername] : ['未知歌手'],
        ...(a.imgurl ? { cover: a.imgurl.replace('{size}', '480').replace(/^http:/, 'https:') } : {}),
        ...(a.songcount !== undefined ? { trackCount: a.songcount } : {}),
        ...(a.publishtime ? { publishDate: a.publishtime.slice(0, 10) } : {}),
      }));
      out.total = res.data?.total ?? out.albums.length;
    } else if (query.type === 'playlist') {
      const res = await getJson<{
        data?: {
          total?: number;
          info?: {
            specialid?: number;
            global_collection_id?: string;
            specialname?: string;
            imgurl?: string;
            songcount?: number;
            nickname?: string;
            intro?: string;
          }[];
        };
      }>('https://mobilecdn.kugou.com/api/v3/search/special', {
        query: { version: 9108, iscorrection: 1, highlight: '', plat: 0, keyword: query.keyword, pagesize: query.pageSize, page: query.page, sver: 2, with_res_tag: 0 },
        headers: HEADERS,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      }).catch(() => ({}) as { data?: { total?: number; info?: [] } });

      out.playlists = (res.data?.info ?? []).map((p) => ({
        id: p.global_collection_id || String(p.specialid ?? ''),
        platform: 'kugou' as const,
        name: p.specialname ?? '',
        ...(p.imgurl ? { cover: p.imgurl.replace('{size}', '480').replace(/^http:/, 'https:') } : {}),
        ...(p.nickname ? { creator: p.nickname } : {}),
        ...(p.songcount !== undefined ? { trackCount: p.songcount } : {}),
        ...(p.intro ? { description: p.intro } : {}),
      }));
      out.total = res.data?.total ?? out.playlists.length;
    }

    out.hasMore = (query.page - 1) * query.pageSize + query.pageSize < out.total;
    return out;
  },

  async getPlaylist(id: string, ctx: FetchContext): Promise<Playlist> {
    // 酷狗歌单有两种 ID：纯数字 specialid，和字母数字混合的 global_collection_id
    const isGlobal = !/^\d+$/.test(id);

    const res = await getJson<{
      status?: number;
      data?: {
        info?: { name?: string; list_create_username?: string; count?: number; intro?: string; img?: string };
        songs?: {
          name?: string;
          hash?: string;
          audio_info?: { duration?: string; filesize?: string };
          albuminfo?: { name?: string; id?: string };
          base?: { album_name?: string; album_id?: string; audio_name?: string; author_name?: string };
          relate_goods?: { hash?: string; size?: number; bitrate?: number }[];
          cover?: string;
        }[];
      };
    }>('https://kmr.service.kugou.com/container/v2/song_playlist/playlist', {
      query: {
        appid: 1001,
        [isGlobal ? 'global_collection_id' : 'specialid']: id,
        page: 1,
        pagesize: 1000,
        area_code: 1,
        srcappid: 2919,
        clientver: 20000,
      },
      headers: { ...HEADERS, 'user-agent': MOBILE_UA },
      timeout: 25_000,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    }).catch((err: unknown) => {
      logger.debug('酷狗歌单接口失败：', err);
      return {} as { data?: undefined };
    });

    const songs = res.data?.songs ?? [];
    if (!songs.length) {
      throw Errors.notFound(
        `酷狗歌单 ${id} 没有取到歌曲`,
        '酷狗的歌单接口对签名校验比较敏感，经常变。可以改用「导入 - 粘贴文本」把歌名贴进来，再让它跨平台匹配音源。',
      );
    }

    const tracks: Track[] = songs
      .map((s): Track | null => {
        const hash = (s.hash ?? s.relate_goods?.[0]?.hash ?? '').toUpperCase();
        const rawTitle = s.base?.audio_name ?? s.name ?? '';
        if (!hash || !rawTitle) return null;
        const author = s.base?.author_name ?? '';
        // 酷狗的 name 常见格式是「歌手 - 歌名」
        const [maybeArtist, title] = splitKugouName(rawTitle);
        const album = s.base?.album_name ?? s.albuminfo?.name;
        return {
          id: hash,
          platform: 'kugou',
          title,
          artists: (author || maybeArtist || '未知歌手').split(/、|,|&|\//).filter(Boolean),
          ...(album ? { album } : {}),
          durationMs: Number(s.audio_info?.duration ?? 0),
          ...(s.cover ? { cover: s.cover.replace('{size}', '480').replace(/^http:/, 'https:') } : {}),
          unavailable: false,
          extra: { hash128: hash },
        };
      })
      .filter((t): t is Track => Boolean(t));

    return {
      id,
      platform: 'kugou',
      name: res.data?.info?.name ?? `酷狗歌单 ${id}`,
      ...(res.data?.info?.img ? { cover: res.data.info.img.replace('{size}', '480') } : {}),
      ...(res.data?.info?.list_create_username ? { creator: res.data.info.list_create_username } : {}),
      trackCount: res.data?.info?.count ?? tracks.length,
      ...(res.data?.info?.intro ? { description: res.data.info.intro } : {}),
      tracks,
    };
  },

  async getAlbum(id: string, ctx: FetchContext): Promise<Playlist> {
    const res = await getJson<{
      data?: { info?: KgSong[]; total?: number };
    }>('https://mobilecdn.kugou.com/api/v3/album/song', {
      query: { version: 9108, albumid: id, plat: 0, pagesize: 300, area_code: 1, page: 1 },
      headers: HEADERS,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    const raw = res.data?.info ?? [];
    const tracks = raw
      .map((s) => {
        // 这个接口的字段名是小写风格，先映射到统一形状
        const anyS = s as unknown as Record<string, unknown>;
        return normSong({
          FileHash: String(anyS['hash'] ?? ''),
          SongName: String(anyS['filename'] ?? ''),
          SingerName: String(anyS['singername'] ?? ''),
          AlbumName: String(anyS['album_name'] ?? ''),
          AlbumID: String(anyS['album_id'] ?? id),
          Duration: Number(anyS['duration'] ?? 0),
          FileSize: Number(anyS['filesize'] ?? 0),
          HQFileHash: String(anyS['320hash'] ?? ''),
          SQFileHash: String(anyS['sqhash'] ?? ''),
        });
      })
      .filter((t): t is Track => Boolean(t))
      .map((t) => {
        const [artist, title] = splitKugouName(t.title);
        return { ...t, title, artists: t.artists[0] ? t.artists : [artist] };
      });

    if (!tracks.length) throw Errors.notFound(`酷狗专辑 ${id} 没有取到歌曲`);
    return {
      id,
      platform: 'kugou',
      name: tracks[0]?.album ?? `酷狗专辑 ${id}`,
      ...(tracks[0]?.cover ? { cover: tracks[0].cover } : {}),
      trackCount: tracks.length,
      tracks,
    };
  },

  /**
   * 酷狗的播放地址接口带服务端签名校验，签名算法会不定期变动，
   * 硬编码进来只会变成需要频繁维护的死代码。
   * 这里做一次尽力尝试，拿不到就明确返回 null，让上层去走音源插件或跨平台匹配。
   */
  async resolveAudio(track: Track, quality: Quality, ctx: FetchContext): Promise<AudioSource | null> {
    const hash =
      quality === 'flac' || quality === 'hires'
        ? String(track.extra?.hashFlac ?? track.extra?.hash320 ?? track.id)
        : quality === '320k'
          ? String(track.extra?.hash320 ?? track.id)
          : String(track.extra?.hash128 ?? track.id);

    try {
      const res = await getJson<{ status?: number; url?: string[]; fileSize?: number; extName?: string; bitRate?: number }>(
        'https://wwwapi.kugou.com/play/songinfo',
        {
          query: { srcappid: 2919, clientver: 20000, clienttime: Date.now(), mid: randomMid(), uuid: randomMid(), dfid: '-', appid: 1014, platid: 4, encode_album_audio_id: track.extra?.mixSongId ?? '', hash },
          headers: { ...HEADERS, cookie: ctx.cookie ?? `kg_mid=${randomMid()}` },
          retries: 0,
          timeout: 12_000,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        },
      );
      const url = res.url?.find((u) => /^https?:/.test(u));
      if (url) {
        // 过滤官方返回的 10 秒试听片段（原曲时长超 1 分钟，但返回文件小于 300KB）
        if (res.fileSize && (track.durationMs ?? 0) > 60_000 && res.fileSize < 300_000) {
          logger.debug(`酷狗内置接口返回的是极小试听切片 (${res.fileSize} 字节)，放弃并交给后续途径`);
          return null;
        }

        return {
          url,
          quality: (res.bitRate ?? 0) >= 320 ? '320k' : '128k',
          format: res.extName?.toLowerCase() || 'mp3',
          ...(res.fileSize ? { size: res.fileSize } : {}),
          headers: HEADERS,
          resolvedBy: 'kugou:songinfo',
        };
      }
    } catch (err) {
      logger.debug(`酷狗音源解析失败（预期行为，需要插件兜底）：`, err);
    }
    return null;
  },

  async getLyrics(track: Track, ctx: FetchContext): Promise<string | null> {
    try {
      const search = await getJson<{ candidates?: { id?: string; accesskey?: string }[] }>(
        'https://lyrics.kugou.com/search',
        {
          query: { ver: 1, man: 'yes', client: 'pc', keyword: track.title, hash: track.id, timelength: track.durationMs ?? 0 },
          headers: HEADERS,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        },
      );
      const c = search.candidates?.[0];
      if (!c?.id || !c.accesskey) return null;
      const res = await getJson<{ content?: string }>('https://lyrics.kugou.com/download', {
        query: { ver: 1, client: 'pc', fmt: 'lrc', charset: 'utf8', id: c.id, accesskey: c.accesskey },
        headers: HEADERS,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });
      if (!res.content) return null;
      return Buffer.from(res.content, 'base64').toString('utf8');
    } catch {
      return null;
    }
  },

  parseUrl(url: string): ResourceRef | null {
    if (!/kugou\.com/.test(url)) return null;
    let m = /special\/single\/(\d+)/.exec(url) ?? /plist\/list\/([\w-]+)/.exec(url);
    if (m?.[1]) return { platform: 'kugou', type: 'playlist', id: m[1] };
    m = /[?&]global_collection_id=([\w-]+)/.exec(url) ?? /[?&]specialid=(\d+)/.exec(url);
    if (m?.[1]) return { platform: 'kugou', type: 'playlist', id: m[1] };
    m = /album\/(?:single\/)?(\d+)/.exec(url) ?? /[?&]album_id=(\d+)/.exec(url);
    if (m?.[1]) return { platform: 'kugou', type: 'album', id: m[1] };
    m = /[?&#]hash=([0-9a-fA-F]{32})/.exec(url);
    if (m?.[1]) return { platform: 'kugou', type: 'track', id: m[1].toUpperCase() };
    return null;
  },
};

/* ------------------------------------------------------------------ *
 * 辅助
 * ------------------------------------------------------------------ */

/** 酷狗很多字段是「歌手 - 歌名」的合并串 */
function splitKugouName(raw: string): [artist: string, title: string] {
  const idx = raw.indexOf(' - ');
  if (idx > 0) return [raw.slice(0, idx).trim(), raw.slice(idx + 3).trim()];
  return ['', raw.trim()];
}

function randomMid(): string {
  let s = '';
  for (let i = 0; i < 32; i += 1) s += '0123456789abcdef'[Math.floor(Math.random() * 16)];
  return s;
}

/** 从公开分享页里抠出内联的 JSON，酷狗某些页面把数据直接印在 HTML 里 */
export async function scrapeInlineJson<T>(pageUrl: string, varName: string): Promise<T | null> {
  const res = await request(pageUrl, { headers: HEADERS, retries: 0, timeout: 15_000 }).catch(() => null);
  if (!res || res.status >= 400) return null;
  const re = new RegExp(`${varName}\\s*=\\s*([\\[{][\\s\\S]*?[\\]}]);`, 'm');
  const m = re.exec(res.text);
  if (!m?.[1]) return null;
  try {
    return parseLooseJson<T>(m[1]);
  } catch {
    return null;
  }
}
