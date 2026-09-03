import type { Album, Artist, Playlist, SearchQuery, SearchResult, Track } from '@fm/shared';
import { PLATFORMS } from '@fm/shared';
import { getJson } from '../core/http.js';
import { AppError, Errors } from '../core/errors.js';
import { getSettings } from '../core/settings.js';
import { log } from '../core/logger.js';
import type { FetchContext, MusicProvider, ResourceRef } from './types.js';
import { emptyResult } from './types.js';

const logger = log.child('spotify');

/**
 * Spotify 适配器，走官方 Web API 的 Client Credentials 流程。
 *
 * 需要使用者自己去 developer.spotify.com 建一个应用拿 Client ID / Secret。
 * 这个流程只能读公开数据（公开歌单、专辑、搜索），拿不到音频文件 ——
 * Spotify 的音频是加密的，本项目不碰它。歌单导入后靠跨平台匹配去国内平台找音源。
 */

const API = 'https://api.spotify.com/v1';

/* ------------------------------------------------------------------ *
 * Token
 * ------------------------------------------------------------------ */

let token: { value: string; expiresAt: number } | null = null;

async function getToken(): Promise<string> {
  if (token && token.expiresAt > Date.now() + 30_000) return token.value;

  const { spotifyClientId: id, spotifyClientSecret: secret } = getSettings().credentials;
  if (!id || !secret) {
    throw new AppError('SPOTIFY_NO_CREDENTIALS', 'Spotify 需要 Client ID 和 Client Secret', {
      status: 400,
      hint:
        '去 developer.spotify.com/dashboard 新建一个应用（免费），把 Client ID 和 Client Secret 填到「设置 - 平台凭据」里。' +
        'Spotify 没有公开的免凭据接口，这一步没法跳过。',
    });
  }

  const res = await getJson<{ access_token?: string; expires_in?: number; error_description?: string }>(
    'https://accounts.spotify.com/api/token',
    {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      form: { grant_type: 'client_credentials' },
      retries: 1,
    },
  );

  if (!res.access_token) {
    throw Errors.needAuth(
      `Spotify 取 token 失败${res.error_description ? `：${res.error_description}` : ''}`,
      '检查 Client ID / Secret 是否填对；在国内还需要在设置里配置代理。',
    );
  }
  token = { value: res.access_token, expiresAt: Date.now() + (res.expires_in ?? 3600) * 1000 };
  logger.debug('拿到 Spotify token');
  return token.value;
}

export function clearSpotifyToken(): void {
  token = null;
}

async function api<T>(path: string, query?: Record<string, string | number | undefined>, ctx?: FetchContext): Promise<T> {
  const t = await getToken();
  return getJson<T>(`${API}${path}`, {
    headers: { authorization: `Bearer ${t}` },
    ...(query ? { query } : {}),
    timeout: 20_000,
    ...(ctx?.signal ? { signal: ctx.signal } : {}),
  });
}

/* ------------------------------------------------------------------ *
 * 原始形状
 * ------------------------------------------------------------------ */

interface SpImage {
  url: string;
  width?: number;
  height?: number;
}
interface SpArtist {
  id: string;
  name: string;
  images?: SpImage[];
  external_urls?: { spotify?: string };
  followers?: { total?: number };
}
interface SpAlbum {
  id: string;
  name: string;
  images?: SpImage[];
  artists?: SpArtist[];
  release_date?: string;
  total_tracks?: number;
  external_urls?: { spotify?: string };
}
interface SpTrack {
  id: string | null;
  name: string;
  artists?: SpArtist[];
  album?: SpAlbum;
  duration_ms?: number;
  external_urls?: { spotify?: string };
  is_playable?: boolean;
  is_local?: boolean;
  explicit?: boolean;
}

function bestImage(images: SpImage[] | undefined): string | undefined {
  if (!images?.length) return undefined;
  // Spotify 按尺寸降序返回，取第二档就够清晰且省流量
  return (images[1] ?? images[0])!.url;
}

function normTrack(t: SpTrack): Track | null {
  if (!t.name) return null;
  return {
    // 本地文件类型的条目没有 id，用名字兜底，跨平台匹配照样能用
    id: t.id ?? `local:${t.name}`,
    platform: 'spotify',
    title: t.name,
    artists: (t.artists ?? []).map((a) => a.name).filter(Boolean),
    ...(t.album?.name ? { album: t.album.name } : {}),
    durationMs: t.duration_ms ?? 0,
    ...(bestImage(t.album?.images) ? { cover: bestImage(t.album?.images)! } : {}),
    ...(t.external_urls?.spotify ? { webUrl: t.external_urls.spotify } : {}),
    unavailable: t.is_playable === false,
    extra: { ...(t.explicit ? { explicit: true } : {}), ...(t.is_local ? { isLocal: true } : {}) },
  };
}

const SEARCH_TYPE: Record<string, string> = {
  track: 'track',
  album: 'album',
  artist: 'artist',
  playlist: 'playlist',
};

export const spotifyProvider: MusicProvider = {
  meta: PLATFORMS.spotify,

  async search(query: SearchQuery, ctx: FetchContext): Promise<SearchResult> {
    const out = emptyResult(query);
    const type = SEARCH_TYPE[query.type];
    if (!type) return out;

    const res = await api<{
      tracks?: { items?: SpTrack[]; total?: number };
      albums?: { items?: SpAlbum[]; total?: number };
      artists?: { items?: SpArtist[]; total?: number };
      playlists?: {
        items?: ({
          id: string;
          name: string;
          images?: SpImage[];
          owner?: { display_name?: string };
          tracks?: { total?: number };
          description?: string;
          external_urls?: { spotify?: string };
        } | null)[];
        total?: number;
      };
    }>(
      '/search',
      {
        q: query.keyword,
        type,
        limit: Math.min(50, query.pageSize),
        offset: (query.page - 1) * query.pageSize,
        market: 'US',
      },
      ctx,
    );

    switch (query.type) {
      case 'track':
        out.tracks = (res.tracks?.items ?? []).map(normTrack).filter((t): t is Track => Boolean(t));
        out.total = res.tracks?.total ?? out.tracks.length;
        break;
      case 'album':
        out.albums = (res.albums?.items ?? []).map<Album>((a) => ({
          id: a.id,
          platform: 'spotify',
          name: a.name,
          artists: (a.artists ?? []).map((x) => x.name),
          ...(bestImage(a.images) ? { cover: bestImage(a.images)! } : {}),
          ...(a.total_tracks !== undefined ? { trackCount: a.total_tracks } : {}),
          ...(a.release_date ? { publishDate: a.release_date } : {}),
          ...(a.external_urls?.spotify ? { webUrl: a.external_urls.spotify } : {}),
        }));
        out.total = res.albums?.total ?? out.albums.length;
        break;
      case 'artist':
        out.artists = (res.artists?.items ?? []).map<Artist>((a) => ({
          id: a.id,
          platform: 'spotify',
          name: a.name,
          ...(bestImage(a.images) ? { avatar: bestImage(a.images)! } : {}),
          ...(a.external_urls?.spotify ? { webUrl: a.external_urls.spotify } : {}),
        }));
        out.total = res.artists?.total ?? out.artists.length;
        break;
      case 'playlist':
        out.playlists = (res.playlists?.items ?? [])
          .filter((p): p is NonNullable<typeof p> => Boolean(p))
          .map((p) => ({
            id: p.id,
            platform: 'spotify' as const,
            name: p.name,
            ...(bestImage(p.images) ? { cover: bestImage(p.images)! } : {}),
            ...(p.owner?.display_name ? { creator: p.owner.display_name } : {}),
            ...(p.tracks?.total !== undefined ? { trackCount: p.tracks.total } : {}),
            ...(p.description ? { description: stripTags(p.description) } : {}),
            ...(p.external_urls?.spotify ? { webUrl: p.external_urls.spotify } : {}),
          }));
        out.total = res.playlists?.total ?? out.playlists.length;
        break;
    }
    out.hasMore = (query.page - 1) * query.pageSize + query.pageSize < out.total;
    return out;
  },

  async getPlaylist(id: string, ctx: FetchContext): Promise<Playlist> {
    const head = await api<{
      id: string;
      name: string;
      images?: SpImage[];
      owner?: { display_name?: string };
      description?: string;
      tracks?: { total?: number };
      external_urls?: { spotify?: string };
    }>(`/playlists/${encodeURIComponent(id)}`, { fields: 'id,name,images,owner,description,tracks(total),external_urls', market: 'US' }, ctx);

    // 每页上限 100，翻页把全部曲目取回来
    const tracks: Track[] = [];
    let offset = 0;
    for (;;) {
      const page = await api<{ items?: { track?: SpTrack | null }[]; next?: string | null }>(
        `/playlists/${encodeURIComponent(id)}/tracks`,
        { limit: 100, offset, market: 'US', fields: 'next,items(track(id,name,duration_ms,is_playable,is_local,explicit,external_urls,artists(name),album(name,images)))' },
        ctx,
      );
      const items = page.items ?? [];
      for (const it of items) {
        if (!it.track) continue;
        const t = normTrack(it.track);
        if (t) tracks.push(t);
      }
      if (!page.next || items.length === 0) break;
      offset += 100;
      if (offset > 10_000) break; // 兜底，别在超大歌单上转太久
    }

    return {
      id: head.id,
      platform: 'spotify',
      name: head.name,
      ...(bestImage(head.images) ? { cover: bestImage(head.images)! } : {}),
      ...(head.owner?.display_name ? { creator: head.owner.display_name } : {}),
      trackCount: head.tracks?.total ?? tracks.length,
      ...(head.description ? { description: stripTags(head.description) } : {}),
      ...(head.external_urls?.spotify ? { webUrl: head.external_urls.spotify } : {}),
      tracks,
    };
  },

  async getAlbum(id: string, ctx: FetchContext): Promise<Playlist> {
    const album = await api<SpAlbum & { tracks?: { items?: SpTrack[] } }>(`/albums/${encodeURIComponent(id)}`, { market: 'US' }, ctx);
    const tracks = (album.tracks?.items ?? [])
      .map((t) => normTrack({ ...t, album }))
      .filter((t): t is Track => Boolean(t));
    return {
      id: album.id,
      platform: 'spotify',
      name: album.name,
      ...(bestImage(album.images) ? { cover: bestImage(album.images)! } : {}),
      creator: (album.artists ?? []).map((a) => a.name).join(' / '),
      trackCount: tracks.length,
      ...(album.external_urls?.spotify ? { webUrl: album.external_urls.spotify } : {}),
      tracks,
    };
  },

  async getArtistTracks(id: string, ctx: FetchContext): Promise<Playlist> {
    const [artist, top] = await Promise.all([
      api<SpArtist>(`/artists/${encodeURIComponent(id)}`, undefined, ctx),
      api<{ tracks?: SpTrack[] }>(`/artists/${encodeURIComponent(id)}/top-tracks`, { market: 'US' }, ctx),
    ]);
    const tracks = (top.tracks ?? []).map(normTrack).filter((t): t is Track => Boolean(t));
    return {
      id,
      platform: 'spotify',
      name: `${artist.name} · 热门歌曲`,
      ...(bestImage(artist.images) ? { cover: bestImage(artist.images)! } : {}),
      creator: artist.name,
      trackCount: tracks.length,
      tracks,
    };
  },

  parseUrl(url: string): ResourceRef | null {
    if (!/open\.spotify\.com|spotify:/.test(url)) return null;
    // 支持网页链接和 spotify:playlist:xxx 这种 URI
    const m = /(?:open\.spotify\.com\/(?:intl-\w+\/)?|spotify:)(track|album|artist|playlist)[/:]([\w]+)/.exec(url);
    if (!m?.[1] || !m[2]) return null;
    return { platform: 'spotify', type: m[1] as ResourceRef['type'], id: m[2] };
  },
};

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, '').trim();
}
