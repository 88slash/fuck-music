import type {
  Album,
  Artist,
  AudioSource,
  Playlist,
  PlaylistSummary,
  Quality,
  SearchQuery,
  SearchResult,
  Track,
} from '@fm/shared';
import { PLATFORMS } from '@fm/shared';
import { getJson, probeUrl, DESKTOP_UA } from '../core/http.js';
import { Errors } from '../core/errors.js';
import { log } from '../core/logger.js';
import type { FetchContext, LyricsData, MusicProvider, ResourceRef } from './types.js';
import { emptyResult } from './types.js';

const logger = log.child('qq');

const SOSO = 'https://c.y.qq.com/soso/fcgi-bin';
const HEADERS = {
  referer: 'https://y.qq.com/',
  origin: 'https://y.qq.com',
  'user-agent': DESKTOP_UA,
};

/* ------------------------------------------------------------------ *
 * 原始响应形状
 * ------------------------------------------------------------------ */

interface QqSinger {
  id: number;
  mid: string;
  name: string;
}
interface QqSong {
  songid: number;
  songmid: string;
  songname: string;
  albumid?: number;
  albummid?: string;
  albumname?: string;
  /** 秒 */
  interval?: number;
  singer?: QqSinger[];
  size128?: number;
  size320?: number;
  sizeflac?: number;
  sizeogg?: number;
  sizeape?: number;
  strMediaMid?: string;
  media_mid?: string;
  pay?: { payplay?: number; paydownload?: number; payalbum?: number };
  /** 0 表示不可在线播放 */
  stream?: number;
  switch?: number;
}

interface QqDesktopSong {
  id: number;
  mid: string;
  name?: string;
  title?: string;
  interval?: number;
  album?: { id?: number; mid?: string; name?: string; title?: string };
  singer?: { id?: number; mid?: string; name?: string; title?: string }[];
  file?: {
    media_mid?: string;
    size_128mp3?: number;
    size_320mp3?: number;
    size_flac?: number;
    size_192ogg?: number;
  };
  pay?: { pay_play?: number; pay_month?: number; pay_down?: number };
  action?: { switch?: number; alert?: number };
}

/** 封面 CDN，180/300/500 三档，取 500 */
function albumCover(albummid: string | undefined): string | undefined {
  if (!albummid) return undefined;
  return `https://y.qq.com/music/photo_new/T002R500x500M000${albummid}.jpg`;
}

function normDesktopSong(s: QqDesktopSong): Track {
  const singers = (s.singer ?? []).map((x) => x.name || x.title).filter((x): x is string => Boolean(x));
  const vip = s.pay?.pay_play === 1 || s.pay?.pay_month === 1;
  const albumMid = s.album?.mid;
  const albumName = s.album?.name || s.album?.title;
  return {
    id: s.mid,
    platform: 'qq',
    title: s.name || s.title || '未知歌曲',
    artists: singers.length ? singers : ['未知歌手'],
    ...(albumName ? { album: albumName } : {}),
    durationMs: (s.interval ?? 0) * 1000,
    ...(albumCover(albumMid) ? { cover: albumCover(albumMid)! } : {}),
    webUrl: `https://y.qq.com/n/ryqq/songDetail/${s.mid}`,
    vip,
    unavailable: false,
    extra: {
      songid: s.id,
      mediaMid: s.file?.media_mid ?? s.mid,
      ...(albumMid ? { albumMid } : {}),
      size128: s.file?.size_128mp3 ?? 0,
      size320: s.file?.size_320mp3 ?? 0,
      sizeflac: s.file?.size_flac ?? 0,
      sizeogg: s.file?.size_192ogg ?? 0,
    },
  };
}

function normSong(s: QqSong): Track {
  const singers = (s.singer ?? []).map((x) => x.name).filter(Boolean);
  // payplay=1 且没有 timefree 说明要会员；stream=0 是完全不可播
  const vip = s.pay?.payplay === 1;
  return {
    id: s.songmid,
    platform: 'qq',
    title: s.songname,
    artists: singers.length ? singers : ['未知歌手'],
    ...(s.albumname ? { album: s.albumname } : {}),
    durationMs: (s.interval ?? 0) * 1000,
    ...(albumCover(s.albummid) ? { cover: albumCover(s.albummid)! } : {}),
    webUrl: `https://y.qq.com/n/ryqq/songDetail/${s.songmid}`,
    vip,
    unavailable: s.stream === 0,
    extra: {
      songid: s.songid,
      mediaMid: s.strMediaMid ?? s.media_mid ?? s.songmid,
      ...(s.albummid ? { albumMid: s.albummid } : {}),
      size128: s.size128 ?? 0,
      size320: s.size320 ?? 0,
      sizeflac: s.sizeflac ?? 0,
      sizeogg: s.sizeogg ?? 0,
    },
  };
}

/* ------------------------------------------------------------------ *
 * 音质候选链
 *
 * QQ 的下载地址由「前缀 + mediaMid + songmid + 扩展名」拼出来，
 * 每个前缀对应一个固定档位。请求的档位拿不到就往下降，
 * 所以这里给每个 Quality 配一条降级链。
 * ------------------------------------------------------------------ */

interface Candidate {
  prefix: string;
  ext: string;
  quality: Quality;
  /** 判断该档位是否存在的 size 字段 */
  sizeKey: 'size128' | 'size320' | 'sizeflac' | 'sizeogg';
}

const C_FLAC: Candidate = { prefix: 'F000', ext: 'flac', quality: 'flac', sizeKey: 'sizeflac' };
const C_320: Candidate = { prefix: 'M800', ext: 'mp3', quality: '320k', sizeKey: 'size320' };
const C_OGG: Candidate = { prefix: 'O600', ext: 'ogg', quality: '192k', sizeKey: 'sizeogg' };
const C_128: Candidate = { prefix: 'M500', ext: 'mp3', quality: '128k', sizeKey: 'size128' };

const CHAIN: Record<Quality, Candidate[]> = {
  hires: [C_FLAC, C_320, C_OGG, C_128],
  flac: [C_FLAC, C_320, C_OGG, C_128],
  '320k': [C_320, C_OGG, C_128],
  '192k': [C_OGG, C_320, C_128],
  '128k': [C_128],
};

/* ------------------------------------------------------------------ *
 * Provider
 * ------------------------------------------------------------------ */

export const qqProvider: MusicProvider = {
  meta: PLATFORMS.qq,

  async search(query: SearchQuery, ctx: FetchContext): Promise<SearchResult> {
    const out = emptyResult(query);

    // 优先尝试现代桌面端搜索接口（musicu.fcg：DoSearchForQQMusicDesktop）
    // 解决旧版 client_search_cp 在云服务器机房 IP 下被 QQ 音乐拦截返回 500 的问题
    const searchTypeMap: Record<SearchQuery['type'], number> = {
      track: 0,
      artist: 1,
      album: 2,
      playlist: 3,
    };

    try {
      type SearchPayload = {
        code?: number;
        data?: {
          meta?: { estimate_sum?: number };
          body?: {
            song?: { list?: QqDesktopSong[] };
            singer?: {
              list?: {
                singerID: number;
                singerMID: string;
                singerName: string;
                singerPic?: string;
                albumNum?: number;
                songNum?: number;
              }[];
            };
            album?: {
              list?: {
                albumID: number;
                albumMID: string;
                albumName: string;
                albumPic?: string;
                publicTime?: string;
                singer_list?: { id?: number; mid?: string; name?: string; title?: string }[];
                singerName?: string;
                song_count?: number;
              }[];
            };
            songlist?: {
              list?: {
                dissid: string | number;
                dissname: string;
                imgurl?: string;
                introduction?: string;
                song_count?: number;
                creator?: { name?: string };
              }[];
            };
          };
        };
      };

      const desktopRes = await getJson<{
        req?: SearchPayload;
        'music.search.SearchCgiService'?: SearchPayload;
      }>('https://u.y.qq.com/cgi-bin/musicu.fcg', {
        method: 'POST',
        headers: {
          ...HEADERS,
          'content-type': 'application/json',
          ...(ctx.cookie ? { cookie: ctx.cookie } : {}),
        },
        json: {
          comm: {
            ct: '26',
            cv: '0',
          },
          req: {
            module: 'music.search.SearchCgiService',
            method: 'DoSearchForQQMusicDesktop',
            param: {
              query: query.keyword,
              search_type: searchTypeMap[query.type],
              page_num: query.page,
              num_per_page: query.pageSize,
            },
          },
        },
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });

      const service = desktopRes.req ?? desktopRes['music.search.SearchCgiService'];
      const body = service?.data?.body;
      const total = service?.data?.meta?.estimate_sum;

      if (query.type === 'track' && body?.song?.list && body.song.list.length > 0) {
        out.tracks = body.song.list.map(normDesktopSong);
        out.total = total ?? out.tracks.length;
        out.hasMore = (query.page - 1) * query.pageSize + query.pageSize < out.total;
        return out;
      }
      if (query.type === 'album' && body?.album?.list && body.album.list.length > 0) {
        out.albums = body.album.list.map<Album>((a) => ({
          id: a.albumMID,
          platform: 'qq',
          name: a.albumName,
          artists:
            a.singer_list?.map((s) => s.name || s.title).filter((x): x is string => Boolean(x)) ??
            (a.singerName ? [a.singerName] : ['未知歌手']),
          ...(albumCover(a.albumMID) ? { cover: albumCover(a.albumMID)! } : {}),
          ...(a.song_count !== undefined ? { trackCount: a.song_count } : {}),
          ...(a.publicTime ? { publishDate: a.publicTime } : {}),
          webUrl: `https://y.qq.com/n/ryqq/albumDetail/${a.albumMID}`,
        }));
        out.total = total ?? out.albums.length;
        out.hasMore = (query.page - 1) * query.pageSize + query.pageSize < out.total;
        return out;
      }
      if (query.type === 'artist' && body?.singer?.list && body.singer.list.length > 0) {
        out.artists = body.singer.list.map<Artist>((s) => ({
          id: s.singerMID,
          platform: 'qq',
          name: s.singerName,
          ...(s.singerPic ? { avatar: s.singerPic.replace(/^http:/, 'https:') } : {}),
          ...(s.albumNum !== undefined ? { albumCount: s.albumNum } : {}),
          ...(s.songNum !== undefined ? { trackCount: s.songNum } : {}),
          webUrl: `https://y.qq.com/n/ryqq/singer/${s.singerMID}`,
        }));
        out.total = total ?? out.artists.length;
        out.hasMore = (query.page - 1) * query.pageSize + query.pageSize < out.total;
        return out;
      }
      if (query.type === 'playlist' && body?.songlist?.list && body.songlist.list.length > 0) {
        out.playlists = body.songlist.list.map((p) => ({
          id: String(p.dissid),
          platform: 'qq' as const,
          name: decodeEntities(p.dissname),
          ...(p.imgurl ? { cover: p.imgurl.replace(/^http:/, 'https:') } : {}),
          ...(p.creator?.name ? { creator: p.creator.name } : {}),
          ...(p.song_count !== undefined ? { trackCount: p.song_count } : {}),
          ...(p.introduction ? { description: decodeEntities(p.introduction) } : {}),
          webUrl: `https://y.qq.com/n/ryqq/playlist/${p.dissid}`,
        }));
        out.total = total ?? out.playlists.length;
        out.hasMore = (query.page - 1) * query.pageSize + query.pageSize < out.total;
        return out;
      }
    } catch (err) {
      logger.warn(`desktop search failed, falling back to legacy api:`, err);
    }

    if (query.type === 'playlist') {
      try {
        const res = await getJson<{
          data?: {
            display_num?: number;
            list?: {
              dissid: string | number;
              dissname: string;
              imgurl?: string;
              introduction?: string;
              song_count?: number;
              creator?: { name?: string };
            }[];
          };
        }>(`${SOSO}/client_music_search_songlist`, {
          query: {
            remoteplace: 'txt.yqq.playlist',
            page_no: query.page - 1,
            num_per_page: query.pageSize,
            query: query.keyword,
            format: 'json',
          },
          headers: HEADERS,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        out.playlists = (res.data?.list ?? []).map((p) => ({
          id: String(p.dissid),
          platform: 'qq' as const,
          name: decodeEntities(p.dissname),
          ...(p.imgurl ? { cover: p.imgurl.replace(/^http:/, 'https:') } : {}),
          ...(p.creator?.name ? { creator: p.creator.name } : {}),
          ...(p.song_count !== undefined ? { trackCount: p.song_count } : {}),
          ...(p.introduction ? { description: decodeEntities(p.introduction) } : {}),
          webUrl: `https://y.qq.com/n/ryqq/playlist/${p.dissid}`,
        }));
        out.total = res.data?.display_num ?? out.playlists.length;
        out.hasMore = (query.page - 1) * query.pageSize + query.pageSize < out.total;
        return out;
      } catch (err) {
        logger.warn(`legacy playlist search failed:`, err);
        return out;
      }
    }

    try {
      const t = query.type === 'track' ? 0 : query.type === 'album' ? 8 : 9;
      const res = await getJson<{
        data?: {
          song?: { list?: QqSong[]; totalnum?: number };
          album?: {
            list?: {
              albumID: number;
              albumMID: string;
              albumName: string;
              albumPic?: string;
              publicTime?: string;
              singer_list?: QqSinger[];
              singerName?: string;
              song_count?: number;
            }[];
            totalnum?: number;
          };
          singer?: {
            list?: {
              singerID: number;
              singerMID: string;
              singerName: string;
              singerPic?: string;
              albumNum?: number;
              songNum?: number;
            }[];
            totalnum?: number;
          };
        };
        // t=8 / t=9 时 totalnum 挂在各自节点上
      }>(`${SOSO}/client_search_cp`, {
        query: {
          p: query.page,
          n: query.pageSize,
          w: query.keyword,
          format: 'json',
          t,
          aggr: 1,
          cr: 1,
          lossless: 0,
          new_json: 0,
        },
        headers: HEADERS,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });

      if (query.type === 'track') {
        out.tracks = (res.data?.song?.list ?? []).map(normSong);
        out.total = res.data?.song?.totalnum ?? out.tracks.length;
      } else if (query.type === 'album') {
        out.albums = (res.data?.album?.list ?? []).map<Album>((a) => ({
          id: a.albumMID,
          platform: 'qq',
          name: a.albumName,
          artists: a.singer_list?.map((s) => s.name) ?? (a.singerName ? [a.singerName] : ['未知歌手']),
          ...(albumCover(a.albumMID) ? { cover: albumCover(a.albumMID)! } : {}),
          ...(a.song_count !== undefined ? { trackCount: a.song_count } : {}),
          ...(a.publicTime ? { publishDate: a.publicTime } : {}),
          webUrl: `https://y.qq.com/n/ryqq/albumDetail/${a.albumMID}`,
        }));
        out.total = res.data?.album?.totalnum ?? out.albums.length;
      } else {
        out.artists = (res.data?.singer?.list ?? []).map<Artist>((s) => ({
          id: s.singerMID,
          platform: 'qq',
          name: s.singerName,
          ...(s.singerPic ? { avatar: s.singerPic.replace(/^http:/, 'https:') } : {}),
          ...(s.albumNum !== undefined ? { albumCount: s.albumNum } : {}),
          ...(s.songNum !== undefined ? { trackCount: s.songNum } : {}),
          webUrl: `https://y.qq.com/n/ryqq/singer/${s.singerMID}`,
        }));
        out.total = res.data?.singer?.totalnum ?? out.artists.length;
      }

      out.hasMore = (query.page - 1) * query.pageSize + query.pageSize < out.total;
    } catch (err) {
      logger.warn(`legacy search_cp failed:`, err);
    }
    return out;
  },

  async getPlaylist(id: string, ctx: FetchContext): Promise<Playlist> {
    const res = await getJson<{
      code?: number;
      cdlist?: {
        disstid: string;
        dissname: string;
        logo?: string;
        desc?: string;
        total_song_num?: number;
        nickname?: string;
        songlist?: QqSong[];
      }[];
    }>('https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg', {
      query: {
        type: 1,
        json: 1,
        utf8: 1,
        onlysong: 0,
        disstid: id,
        format: 'json',
        g_tk: 5381,
        loginUin: 0,
        hostUin: 0,
        platform: 'yqq',
        needNewCode: 0,
      },
      headers: { ...HEADERS, referer: 'https://y.qq.com/n/ryqq/playlist' },
      timeout: 25_000,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });

    const cd = res.cdlist?.[0];
    if (!cd) {
      throw Errors.notFound(
        `QQ 音乐歌单 ${id} 拿不到内容`,
        '确认歌单是公开的，并且用的是完整的 disstid（分享链接里 /playlist/ 后面那串数字）。',
      );
    }
    return {
      id: String(cd.disstid ?? id),
      platform: 'qq',
      name: decodeEntities(cd.dissname),
      ...(cd.logo ? { cover: cd.logo.replace(/^http:/, 'https:') } : {}),
      ...(cd.nickname ? { creator: cd.nickname } : {}),
      trackCount: cd.total_song_num ?? cd.songlist?.length ?? 0,
      ...(cd.desc ? { description: stripHtml(decodeEntities(cd.desc)) } : {}),
      webUrl: `https://y.qq.com/n/ryqq/playlist/${id}`,
      tracks: (cd.songlist ?? []).map(normSong),
    };
  },

  async getAlbum(id: string, ctx: FetchContext): Promise<Playlist> {
    const res = await getJson<{
      code?: number;
      data?: {
        getAlbumInfo?: { Falbum_id?: number; Falbum_name?: string; Fpub_time?: string };
        getSongInfo?: QqSong[];
        getAlbumDesc?: { Falbum_name?: string };
        singername?: string;
      };
    }>('https://c.y.qq.com/v8/fcg-bin/fcg_v8_album_info_cp.fcg', {
      query: { albummid: id, format: 'json', newsong: 1, platform: 'mac', g_tk: 5381 },
      headers: HEADERS,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    const info = res.data;
    const tracks = (info?.getSongInfo ?? []).map(normSong);
    if (!tracks.length) throw Errors.notFound(`QQ 音乐专辑 ${id} 没有取到歌曲`);
    return {
      id,
      platform: 'qq',
      name: info?.getAlbumInfo?.Falbum_name ?? info?.getAlbumDesc?.Falbum_name ?? `专辑 ${id}`,
      ...(albumCover(id) ? { cover: albumCover(id)! } : {}),
      ...(info?.singername ? { creator: info.singername } : {}),
      trackCount: tracks.length,
      webUrl: `https://y.qq.com/n/ryqq/albumDetail/${id}`,
      tracks,
    };
  },

  async getArtistTracks(id: string, ctx: FetchContext): Promise<Playlist> {
    const res = await getJson<{
      data?: { singer_name?: string; singer_mid?: string; list?: { musicData?: QqSong }[]; total_song?: number };
    }>('https://c.y.qq.com/v8/fcg-bin/fcg_v8_singer_track_cp.fcg', {
      query: {
        singermid: id,
        order: 'listen',
        begin: 0,
        num: 100,
        format: 'json',
        platform: 'yqq',
        g_tk: 5381,
        newsong: 1,
      },
      headers: HEADERS,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    const tracks = (res.data?.list ?? [])
      .map((x) => x.musicData)
      .filter((x): x is QqSong => Boolean(x))
      .map(normSong);
    const name = res.data?.singer_name ?? `歌手 ${id}`;
    return {
      id,
      platform: 'qq',
      name: `${name} · 热门歌曲`,
      creator: name,
      trackCount: tracks.length,
      webUrl: `https://y.qq.com/n/ryqq/singer/${id}`,
      tracks,
    };
  },

  async resolveAudio(track: Track, quality: Quality, ctx: FetchContext): Promise<AudioSource | null> {
    const mediaMid = String(track.extra?.mediaMid ?? track.id);
    const uin = ctx.cookie ? (/\buin=o?0*(\d+)/.exec(ctx.cookie)?.[1] ?? '0') : '0';

    // 只尝试 size 字段说明存在的档位，少发无用请求
    const candidates = CHAIN[quality].filter((c) => {
      const size = Number(track.extra?.[c.sizeKey] ?? 0);
      // 搜索结果里没带 size 时不做过滤，直接试
      return track.extra?.[c.sizeKey] === undefined || size > 0;
    });
    if (!candidates.length) return null;

    const filenames = candidates.map((c) => `${c.prefix}${mediaMid}${track.id}.${c.ext}`);

    const res = await getJson<{
      req_0?: {
        data?: {
          sip?: string[];
          midurlinfo?: { songmid: string; filename: string; purl: string }[];
          retcode?: number;
          msg?: string;
        };
      };
    }>('https://u.y.qq.com/cgi-bin/musicu.fcg', {
      method: 'POST',
      headers: {
        ...HEADERS,
        'content-type': 'application/json',
        ...(ctx.cookie ? { cookie: ctx.cookie } : {}),
      },
      json: {
        comm: { uin, format: 'json', ct: 24, cv: 0, authst: '', platform: 'yqq.json' },
        req_0: {
          module: 'vkey.GetVkeyServer',
          method: 'CgiGetVkey',
          param: {
            guid: '1234567890',
            songmid: candidates.map(() => track.id),
            songtype: candidates.map(() => 0),
            uin,
            loginflag: 1,
            platform: '20',
            filename: filenames,
          },
        },
      },
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });

    const data = res.req_0?.data;
    const sip = (data?.sip ?? []).find((s) => s && !s.includes('3g.')) ?? data?.sip?.[0];
    const infos = data?.midurlinfo ?? [];

    if (!sip || infos.every((i) => !i.purl)) {
      // retcode 104009 / purl 全空基本都是没有登录态
      logger.debug(
        `${track.title} 没拿到 vkey（retcode=${data?.retcode ?? '?'}），需要 QQ 音乐 Cookie`,
      );
      return null;
    }

    for (let i = 0; i < candidates.length; i += 1) {
      const cand = candidates[i]!;
      const info = infos.find((x) => x.filename === filenames[i]) ?? infos[i];
      if (!info?.purl) continue;
      const url = sip.replace(/\/$/, '') + '/' + info.purl.replace(/^\//, '');
      const size = Number(track.extra?.[cand.sizeKey] ?? 0);
      return {
        url,
        quality: cand.quality,
        format: cand.ext,
        ...(size > 0 ? { size } : {}),
        headers: { referer: 'https://y.qq.com/', 'user-agent': DESKTOP_UA },
        resolvedBy: 'qq:vkey',
      };
    }
    return null;
  },

  async getLyrics(track: Track, ctx: FetchContext): Promise<LyricsData | null> {
    const res = await getJson<{ lyric?: string; trans?: string; roma?: string; retcode?: number }>(
      'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg',
      {
        query: {
          songmid: track.id,
          format: 'json',
          nobase64: 1,
          g_tk: 5381,
          platform: 'yqq',
          loginUin: 0,
        },
        headers: { ...HEADERS, referer: 'https://y.qq.com/portal/player.html' },
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      },
    ).catch(() => ({}) as { lyric?: string; trans?: string; roma?: string });

    const lrc = res.lyric ? decodeEntities(res.lyric).trim() : null;
    const trans = res.trans ? decodeEntities(res.trans).trim() : null;
    const roma = res.roma ? decodeEntities(res.roma).trim() : null;

    if (!lrc && !trans && !roma) return null;
    return { lyrics: lrc, tlyrics: trans, rlyrics: roma };
  },

  parseUrl(url: string): ResourceRef | null {
    if (!/y\.qq\.com|c6\.y\.qq\.com|i\.y\.qq\.com/.test(url)) return null;
    let m = /playlist\/(\d+)/.exec(url) ?? /[?&]id=(\d+)/.exec(url);
    if (m?.[1] && /playlist|taoge|dissid/.test(url)) {
      return { platform: 'qq', type: 'playlist', id: m[1] };
    }
    m = /[?&]disstid=(\d+)/.exec(url);
    if (m?.[1]) return { platform: 'qq', type: 'playlist', id: m[1] };

    m = /albumDetail\/([\w-]+)/.exec(url) ?? /[?&]albummid=([\w-]+)/.exec(url);
    if (m?.[1]) return { platform: 'qq', type: 'album', id: m[1] };

    m = /singer\/([\w-]+)/.exec(url) ?? /[?&]singermid=([\w-]+)/.exec(url);
    if (m?.[1]) return { platform: 'qq', type: 'artist', id: m[1] };

    m = /songDetail\/([\w-]+)/.exec(url) ?? /[?&]songmid=([\w-]+)/.exec(url);
    if (m?.[1]) return { platform: 'qq', type: 'track', id: m[1] };

    return null;
  },
};

/* ------------------------------------------------------------------ *
 * 辅助
 * ------------------------------------------------------------------ */

/** QQ 的歌单名/简介里经常混着 HTML 实体 */
function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ');
}

function stripHtml(s: string): string {
  return s.replace(/<[^>]+>/g, '').trim();
}

/** 导出给下载器做可用性预检 */
export async function qqUrlAlive(url: string): Promise<boolean> {
  const r = await probeUrl(url, HEADERS).catch(() => null);
  return Boolean(r && r.status < 400 && (r.size ?? 0) > 10_000);
}
