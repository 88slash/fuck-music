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
import { getJson, guessExtension, request, DESKTOP_UA } from '../core/http.js';
import { Errors } from '../core/errors.js';
import { log } from '../core/logger.js';
import { eapi, eapiCookieHeader, weapi } from './crypto/netease.js';
import type { FetchContext, LyricsData, MusicProvider, ResourceRef } from './types.js';
import { emptyResult } from './types.js';

const logger = log.child('netease');

const WEB = 'https://music.163.com';
const HEADERS = {
  referer: 'https://music.163.com/',
  origin: 'https://music.163.com',
  'user-agent': DESKTOP_UA,
};

/* ------------------------------------------------------------------ *
 * 原始响应的形状（只声明用得到的字段）
 * ------------------------------------------------------------------ */

interface NeArtist {
  id: number;
  name: string;
  picUrl?: string;
  img1v1Url?: string;
  albumSize?: number;
  musicSize?: number;
}
interface NeAlbum {
  id: number;
  name: string;
  picUrl?: string;
  size?: number;
  publishTime?: number;
  artist?: NeArtist;
  artists?: NeArtist[];
}
interface NePrivilege {
  st?: number;
  pl?: number;
  dl?: number;
  fee?: number;
  maxbr?: number;
  playMaxbr?: number;
  downloadMaxbr?: number;
}
interface NeSong {
  id: number;
  name: string;
  dt?: number;
  duration?: number;
  fee?: number;
  ar?: NeArtist[];
  artists?: NeArtist[];
  al?: NeAlbum;
  album?: NeAlbum;
  privilege?: NePrivilege;
  st?: number;
  noCopyrightRcmd?: unknown;
}

/** 网易云音质档位 */
const LEVEL_BY_QUALITY: Record<Quality, string> = {
  '128k': 'standard',
  '192k': 'higher',
  '320k': 'exhigh',
  flac: 'lossless',
  hires: 'hires',
};

const SEARCH_TYPE_CODE = { track: 1, album: 10, artist: 100, playlist: 1000 } as const;

/* ------------------------------------------------------------------ *
 * 归一化
 * ------------------------------------------------------------------ */

function normArtists(s: NeSong): string[] {
  const list = s.ar ?? s.artists ?? [];
  const names = list.map((a) => a.name).filter(Boolean);
  return names.length ? names : ['未知歌手'];
}

function normSong(s: NeSong): Track {
  const al = s.al ?? s.album;
  const priv = s.privilege;
  // st < 0 是下架/无版权；pl === 0 表示当前身份完全不能播
  const unavailable = (priv?.st ?? s.st ?? 0) < 0 || priv?.pl === 0;
  const fee = s.fee ?? priv?.fee ?? 0;

  return {
    id: String(s.id),
    platform: 'netease',
    title: s.name,
    artists: normArtists(s),
    ...(al?.name ? { album: al.name } : {}),
    durationMs: s.dt ?? s.duration ?? 0,
    ...(al?.picUrl ? { cover: al.picUrl.replace(/^http:/, 'https:') } : {}),
    webUrl: `${WEB}/song?id=${s.id}`,
    vip: fee === 1 || fee === 4,
    unavailable,
    extra: {
      ...(al?.id ? { albumId: String(al.id) } : {}),
      ...(priv?.maxbr ? { maxbr: priv.maxbr } : {}),
      ...(priv?.downloadMaxbr ? { downloadMaxbr: priv.downloadMaxbr } : {}),
    },
  };
}

function normAlbum(a: NeAlbum): Album {
  const artists = (a.artists ?? (a.artist ? [a.artist] : [])).map((x) => x.name).filter(Boolean);
  return {
    id: String(a.id),
    platform: 'netease',
    name: a.name,
    artists: artists.length ? artists : ['未知歌手'],
    ...(a.picUrl ? { cover: a.picUrl.replace(/^http:/, 'https:') } : {}),
    ...(a.size ? { trackCount: a.size } : {}),
    ...(a.publishTime ? { publishDate: new Date(a.publishTime).toISOString().slice(0, 10) } : {}),
    webUrl: `${WEB}/album?id=${a.id}`,
  };
}

function normArtist(a: NeArtist): Artist {
  const pic = a.picUrl ?? a.img1v1Url;
  return {
    id: String(a.id),
    platform: 'netease',
    name: a.name,
    ...(pic ? { avatar: pic.replace(/^http:/, 'https:') } : {}),
    ...(a.albumSize !== undefined ? { albumCount: a.albumSize } : {}),
    ...(a.musicSize !== undefined ? { trackCount: a.musicSize } : {}),
    webUrl: `${WEB}/artist?id=${a.id}`,
  };
}

interface NePlaylistRaw {
  id: number;
  name: string;
  coverImgUrl?: string;
  description?: string;
  trackCount?: number;
  creator?: { nickname?: string };
  tracks?: NeSong[];
  trackIds?: { id: number }[];
}

function normPlaylistSummary(p: NePlaylistRaw): PlaylistSummary {
  return {
    id: String(p.id),
    platform: 'netease',
    name: p.name,
    ...(p.coverImgUrl ? { cover: p.coverImgUrl.replace(/^http:/, 'https:') } : {}),
    ...(p.creator?.nickname ? { creator: p.creator.nickname } : {}),
    ...(p.trackCount !== undefined ? { trackCount: p.trackCount } : {}),
    ...(p.description ? { description: p.description } : {}),
    webUrl: `${WEB}/playlist?id=${p.id}`,
  };
}

/* ------------------------------------------------------------------ *
 * Provider
 * ------------------------------------------------------------------ */

export const neteaseProvider: MusicProvider = {
  meta: PLATFORMS.netease,

  async search(query: SearchQuery, ctx: FetchContext): Promise<SearchResult> {
    const offset = (query.page - 1) * query.pageSize;
    const res = await getJson<{
      code?: number;
      result?: {
        songs?: NeSong[];
        songCount?: number;
        albums?: NeAlbum[];
        albumCount?: number;
        artists?: NeArtist[];
        artistCount?: number;
        playlists?: NePlaylistRaw[];
        playlistCount?: number;
      };
    }>(`${WEB}/api/cloudsearch/pc`, {
      method: 'POST',
      headers: { ...HEADERS, ...(ctx.cookie ? { cookie: ctx.cookie } : {}) },
      form: {
        s: query.keyword,
        type: SEARCH_TYPE_CODE[query.type],
        offset,
        limit: query.pageSize,
        total: true,
      },
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });

    const r = res.result ?? {};
    const out = emptyResult(query);

    switch (query.type) {
      case 'track':
        out.tracks = (r.songs ?? []).map(normSong);
        out.total = r.songCount ?? out.tracks.length;
        break;
      case 'album':
        out.albums = (r.albums ?? []).map(normAlbum);
        out.total = r.albumCount ?? out.albums.length;
        break;
      case 'artist':
        out.artists = (r.artists ?? []).map(normArtist);
        out.total = r.artistCount ?? out.artists.length;
        break;
      case 'playlist':
        out.playlists = (r.playlists ?? []).map(normPlaylistSummary);
        out.total = r.playlistCount ?? out.playlists.length;
        break;
    }
    out.hasMore = offset + query.pageSize < out.total;
    return out;
  },

  async getPlaylist(id: string, ctx: FetchContext): Promise<Playlist> {
    const res = await getJson<{ code?: number; playlist?: NePlaylistRaw; msg?: string }>(
      `${WEB}/api/v6/playlist/detail`,
      {
        method: 'POST',
        headers: { ...HEADERS, ...(ctx.cookie ? { cookie: ctx.cookie } : {}) },
        form: { id, n: 100000, s: 8 },
        timeout: 25_000,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      },
    );

    if (res.code === 401 || res.code === 403) {
      throw Errors.needAuth('这个歌单是私密的，需要网易云登录 Cookie 才能读取。');
    }
    const pl = res.playlist;
    if (!pl) {
      throw Errors.notFound(
        `网易云歌单 ${id} 拿不到内容${res.msg ? `（${res.msg}）` : ''}`,
        '确认歌单是公开的；私密歌单需要在设置里填网易云 Cookie。',
      );
    }

    // v6 只在 tracks 里返回前若干首，其余要靠 trackIds 去 song/detail 批量补
    const embedded = pl.tracks ?? [];
    const allIds = (pl.trackIds ?? []).map((t) => String(t.id));
    const have = new Set(embedded.map((t) => String(t.id)));
    const missing = allIds.filter((tid) => !have.has(tid));

    let tracks = embedded.map(normSong);
    if (missing.length) {
      logger.debug(`歌单 ${id} 需要补 ${missing.length} 首详情`);
      const rest = await fetchSongDetails(missing, ctx);
      // 按 trackIds 的原始顺序重排，保住歌单里的排序
      const byId = new Map<string, Track>();
      for (const t of [...tracks, ...rest]) byId.set(t.id, t);
      tracks = allIds.map((tid) => byId.get(tid)).filter((t): t is Track => Boolean(t));
    }

    return { ...normPlaylistSummary(pl), tracks };
  },

  async getAlbum(id: string, ctx: FetchContext): Promise<Playlist> {
    const res = await getJson<{ code?: number; album?: NeAlbum; songs?: NeSong[] }>(
      `${WEB}/api/v1/album/${encodeURIComponent(id)}`,
      {
        method: 'POST',
        headers: { ...HEADERS, ...(ctx.cookie ? { cookie: ctx.cookie } : {}) },
        form: {},
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      },
    );
    if (!res.album) throw Errors.notFound(`网易云专辑 ${id} 不存在`);
    const a = normAlbum(res.album);
    return {
      id: a.id,
      platform: 'netease',
      name: a.name,
      ...(a.cover ? { cover: a.cover } : {}),
      creator: a.artists.join(' / '),
      trackCount: res.songs?.length ?? 0,
      webUrl: a.webUrl,
      tracks: (res.songs ?? []).map(normSong),
    };
  },

  async getArtistTracks(id: string, ctx: FetchContext): Promise<Playlist> {
    const res = await getJson<{ artist?: NeArtist; hotSongs?: NeSong[] }>(
      `${WEB}/api/v1/artist/${encodeURIComponent(id)}`,
      {
        method: 'POST',
        headers: { ...HEADERS, ...(ctx.cookie ? { cookie: ctx.cookie } : {}) },
        form: {},
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      },
    );
    const name = res.artist?.name ?? `歌手 ${id}`;
    const tracks = (res.hotSongs ?? []).map(normSong);
    return {
      id,
      platform: 'netease',
      name: `${name} · 热门歌曲`,
      ...(res.artist?.picUrl ? { cover: res.artist.picUrl } : {}),
      creator: name,
      trackCount: tracks.length,
      webUrl: `${WEB}/artist?id=${id}`,
      tracks,
    };
  },

  getTracks: (ids, ctx) => fetchSongDetails(ids, ctx),

  async resolveAudio(track: Track, quality: Quality, ctx: FetchContext): Promise<AudioSource | null> {
    // 走客户端 eapi 接口。带上使用者自己的 Cookie 时能拿到其账号有权限的音质，
    // 没有 Cookie 时通常只返回试听片段或直接为空。
    const level = LEVEL_BY_QUALITY[quality];
    const apiPath = '/api/song/enhance/player/url/v1';
    const payload = { ids: `[${track.id}]`, level, encodeType: 'flac' };
    const { params } = eapi(apiPath, payload);

    try {
      const res = await getJson<{
        code?: number;
        data?: {
          id: number;
          url: string | null;
          br?: number;
          size?: number;
          type?: string;
          level?: string;
          freeTrialInfo?: unknown;
        }[];
      }>('https://interface3.music.163.com/eapi/song/enhance/player/url/v1', {
        method: 'POST',
        headers: {
          ...HEADERS,
          'user-agent': DESKTOP_UA,
          cookie: eapiCookieHeader(ctx.cookie),
          'content-type': 'application/x-www-form-urlencoded',
        },
        form: { params },
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });

      const item = res.data?.[0];
      if (item?.url) {
        // freeTrialInfo 非空说明这只是试听片段，当作拿不到，交给音源插件
        if (item.freeTrialInfo) {
          logger.debug(`${track.title} 只拿到试听片段，跳过`);
        } else {
          return {
            url: item.url.replace(/^http:/, 'https:'),
            quality: brToQuality(item.br),
            format: item.type?.toLowerCase() || guessExtension(item.url),
            ...(item.size ? { size: item.size } : {}),
            headers: { referer: 'https://music.163.com/', 'user-agent': DESKTOP_UA },
            resolvedBy: 'netease:eapi',
          };
        }
      }
    } catch (err) {
      logger.debug(`eapi 解析失败，回退到公开试听地址：`, err);
    }

    // 兜底：官方对外分享用的 302 地址，只有 128k，且无版权的歌会跳到空文件
    const outer = `${WEB}/song/media/outer/url?id=${track.id}.mp3`;
    const head = await request(outer, {
      method: 'GET',
      headers: { ...HEADERS, range: 'bytes=0-0' },
      redirect: 'follow',
      retries: 0,
      timeout: 12_000,
    }).catch(() => null);

    // 跳到 404 页面或者 tips 页说明没有版权
    if (head && head.status < 400 && !/\/404|music\.163\.com\/tips/.test(head.url)) {
      return {
        url: head.url,
        quality: '128k',
        format: guessExtension(head.url, head.headers['content-type']),
        headers: { referer: 'https://music.163.com/', 'user-agent': DESKTOP_UA },
        resolvedBy: 'netease:outer',
      };
    }
    return null;
  },

  async getLyrics(track: Track, ctx: FetchContext): Promise<LyricsData | null> {
    const { params, encSecKey } = weapi({ id: track.id, lv: -1, tv: -1, kv: -1, rv: -1 });
    const res = await getJson<{
      lrc?: { lyric?: string };
      tlyric?: { lyric?: string };
      romalrc?: { lyric?: string };
    }>(
      `${WEB}/weapi/song/lyric`,
      {
        method: 'POST',
        headers: { ...HEADERS, ...(ctx.cookie ? { cookie: ctx.cookie } : {}) },
        form: { params, encSecKey },
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      },
    ).catch(() => ({}) as { lrc?: { lyric?: string }; tlyric?: { lyric?: string }; romalrc?: { lyric?: string } });

    const lyrics = res.lrc?.lyric?.trim() || null;
    const tlyrics = res.tlyric?.lyric?.trim() || null;
    const rlyrics = res.romalrc?.lyric?.trim() || null;

    if (!lyrics && !tlyrics && !rlyrics) return null;
    return { lyrics, tlyrics, rlyrics };
  },

  async getUserPlaylists(uid: string | undefined, ctx: FetchContext): Promise<PlaylistSummary[]> {
    if (!ctx.cookie) throw Errors.needAuth('读取自己的歌单需要网易云 Cookie。');
    let userId = uid;
    if (!userId) {
      const acc = await getJson<{ profile?: { userId?: number } }>(`${WEB}/api/nuser/account/get`, {
        method: 'POST',
        headers: { ...HEADERS, cookie: ctx.cookie },
        form: {},
      });
      userId = acc.profile?.userId ? String(acc.profile.userId) : undefined;
      if (!userId) throw Errors.needAuth('Cookie 已失效，请重新获取网易云 Cookie。');
    }
    const res = await getJson<{ playlist?: NePlaylistRaw[] }>(`${WEB}/api/user/playlist`, {
      method: 'POST',
      headers: { ...HEADERS, cookie: ctx.cookie },
      form: { uid: userId, limit: 1000, offset: 0, includeVideo: false },
    });
    return (res.playlist ?? []).map(normPlaylistSummary);
  },

  parseUrl(url: string): ResourceRef | null {
    if (!/music\.163\.com|163cn\.tv/.test(url)) return null;
    // 分享链接里 # 后面才是真正的路径，先抹平
    const flat = url.replace('/#/', '/').replace('#/', '');
    const patterns: [RegExp, ResourceRef['type']][] = [
      [/[?&]id=(\d+)/, 'track'],
      [/playlist\/(\d+)/, 'playlist'],
      [/album\/(\d+)/, 'album'],
      [/artist\/(\d+)/, 'artist'],
      [/song\/(\d+)/, 'track'],
      [/discover\/toplist\?id=(\d+)/, 'playlist'],
    ];

    // 先按路径判断类型，比 ?id= 更准
    if (/playlist/.test(flat)) {
      const m = /(?:playlist[/?].*?|[?&])id=(\d+)/.exec(flat) ?? /playlist\/(\d+)/.exec(flat);
      if (m?.[1]) return { platform: 'netease', type: 'playlist', id: m[1] };
    }
    if (/toplist/.test(flat)) {
      const m = /[?&]id=(\d+)/.exec(flat);
      if (m?.[1]) return { platform: 'netease', type: 'playlist', id: m[1] };
    }
    if (/album/.test(flat)) {
      const m = /album\/(\d+)/.exec(flat) ?? /[?&]id=(\d+)/.exec(flat);
      if (m?.[1]) return { platform: 'netease', type: 'album', id: m[1] };
    }
    if (/artist/.test(flat)) {
      const m = /artist\/(\d+)/.exec(flat) ?? /[?&]id=(\d+)/.exec(flat);
      if (m?.[1]) return { platform: 'netease', type: 'artist', id: m[1] };
    }
    for (const [re, type] of patterns) {
      const m = re.exec(flat);
      if (m?.[1]) return { platform: 'netease', type, id: m[1] };
    }
    return null;
  },
};

/* ------------------------------------------------------------------ *
 * 辅助
 * ------------------------------------------------------------------ */

function brToQuality(br: number | undefined): Quality {
  if (!br) return '128k';
  if (br >= 900_000) return 'flac';
  if (br >= 320_000) return '320k';
  if (br >= 192_000) return '192k';
  return '128k';
}

/** 批量取歌曲详情，每批 500 首，网易云单次上限大概在这个量级 */
async function fetchSongDetails(ids: string[], ctx: FetchContext): Promise<Track[]> {
  const out: Track[] = [];
  const BATCH = 500;
  for (let i = 0; i < ids.length; i += BATCH) {
    const slice = ids.slice(i, i + BATCH);
    const res = await getJson<{ songs?: NeSong[]; privileges?: NePrivilege[] }>(
      `${WEB}/api/v3/song/detail`,
      {
        method: 'POST',
        headers: { ...HEADERS, ...(ctx.cookie ? { cookie: ctx.cookie } : {}) },
        form: {
          c: JSON.stringify(slice.map((id) => ({ id: Number(id) }))),
        },
        timeout: 25_000,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      },
    );
    const songs = res.songs ?? [];
    const privs = res.privileges ?? [];
    songs.forEach((s, idx) => {
      const priv = privs[idx];
      out.push(normSong(priv ? { ...s, privilege: s.privilege ?? priv } : s));
    });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 网易云评论拉取（支持精彩热评分页与最新评论分页，免登直出）
 * ------------------------------------------------------------------ */

interface NeCommentUserRaw {
  userId?: number;
  nickname?: string;
  avatarUrl?: string;
}

interface NeRepliedRaw {
  beRepliedCommentId?: number;
  content?: string | null;
  user?: NeCommentUserRaw;
}

interface NeCommentRaw {
  commentId?: number;
  content?: string;
  time?: number;
  timeStr?: string;
  likedCount?: number;
  user?: NeCommentUserRaw;
  ipLocation?: { location?: string | null };
  beReplied?: NeRepliedRaw[];
}

export interface NormalizedComment {
  id: string;
  userName: string;
  userAvatar: string | null;
  content: string;
  time: number;
  timeStr: string;
  likedCount: number;
  ipLocation: string | null;
  isHot: boolean;
  beReplied: { userName: string; content: string } | null;
}

export interface NeteaseCommentsResult {
  total: number;
  hotComments: NormalizedComment[];
  comments: NormalizedComment[];
  hasMoreHot: boolean;
  hasMoreLatest: boolean;
  nextBeforeTime: number | null;
}

function normalizeNeComment(raw: NeCommentRaw, isHot: boolean): NormalizedComment | null {
  const content = raw.content?.trim();
  if (!content) return null;
  const avatarRaw = raw.user?.avatarUrl?.trim();
  const userAvatar = avatarRaw
    ? `${avatarRaw.replace(/^http:/, 'https:')}${avatarRaw.includes('?') ? '&' : '?'}param=96y96`
    : null;
  const firstReply = raw.beReplied?.find((r) => r.content?.trim());
  const ipLoc = raw.ipLocation?.location?.trim() || null;

  return {
    id: String(raw.commentId ?? `${raw.time ?? 0}_${Math.random().toString(36).slice(2, 7)}`),
    userName: raw.user?.nickname?.trim() || '网易云用户',
    userAvatar,
    content,
    time: raw.time ?? 0,
    timeStr: raw.timeStr?.trim() || '',
    likedCount: raw.likedCount ?? 0,
    ipLocation: ipLoc,
    isHot,
    beReplied: firstReply
      ? {
          userName: firstReply.user?.nickname?.trim() || '网易云用户',
          content: firstReply.content!.trim(),
        }
      : null,
  };
}

export async function fetchNeteaseSongComments(
  songId: string,
  opts: {
    type?: 'all' | 'hot' | 'latest';
    page?: number;
    pageSize?: number;
    beforeTime?: number;
  } = {},
  ctx: FetchContext = {},
): Promise<NeteaseCommentsResult> {
  const type = opts.type ?? 'all';
  const page = Math.max(1, opts.page ?? 1);
  const limit = Math.min(50, Math.max(5, opts.pageSize ?? 20));
  const offset = (page - 1) * limit;
  const headers = { ...HEADERS, ...(ctx.cookie ? { cookie: ctx.cookie } : {}) };

  // 热评翻页专用接口（第 2 页起拿更多精彩热评）
  if (type === 'hot') {
    const qs = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
      ...(opts.beforeTime ? { beforeTime: String(opts.beforeTime) } : {}),
    });
    const res = await getJson<{
      code?: number;
      total?: number;
      hasMore?: boolean;
      hotComments?: NeCommentRaw[];
    }>(`${WEB}/api/v1/resource/hotcomments/R_SO_4_${encodeURIComponent(songId)}?${qs.toString()}`, {
      method: 'POST',
      headers,
      form: {},
      timeout: 15_000,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });

    const hotComments = (res.hotComments ?? [])
      .map((c) => normalizeNeComment(c, true))
      .filter((c): c is NormalizedComment => Boolean(c));

    return {
      total: res.total ?? hotComments.length,
      hotComments,
      comments: [],
      hasMoreHot: Boolean(res.hasMore),
      hasMoreLatest: false,
      nextBeforeTime: hotComments.length ? hotComments[hotComments.length - 1]!.time : null,
    };
  }

  // 综合接口：第 1 页同时返回热评（top 15）+ 最新评论；后续页走最新评论分页
  const qs = new URLSearchParams({
    limit: String(limit),
    offset: String(opts.beforeTime ? 0 : offset),
    ...(opts.beforeTime ? { beforeTime: String(opts.beforeTime) } : {}),
  });
  const res = await getJson<{
    code?: number;
    total?: number;
    more?: boolean;
    moreHot?: boolean;
    hotComments?: NeCommentRaw[];
    comments?: NeCommentRaw[];
  }>(`${WEB}/api/v1/resource/comments/R_SO_4_${encodeURIComponent(songId)}?${qs.toString()}`, {
    method: 'POST',
    headers,
    form: {},
    timeout: 15_000,
    ...(ctx.signal ? { signal: ctx.signal } : {}),
  });

  const hotComments = (res.hotComments ?? [])
    .map((c) => normalizeNeComment(c, true))
    .filter((c): c is NormalizedComment => Boolean(c));
  const comments = (res.comments ?? [])
    .map((c) => normalizeNeComment(c, false))
    .filter((c): c is NormalizedComment => Boolean(c));

  return {
    total: res.total ?? comments.length,
    hotComments,
    comments,
    hasMoreHot: Boolean(res.moreHot),
    hasMoreLatest: Boolean(res.more),
    nextBeforeTime: comments.length ? comments[comments.length - 1]!.time : null,
  };
}
