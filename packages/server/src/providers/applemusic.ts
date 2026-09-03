import type { Album, Artist, Playlist, SearchQuery, SearchResult, Track } from '@fm/shared';
import { PLATFORMS } from '@fm/shared';
import { getJson, request, DESKTOP_UA } from '../core/http.js';
import { Errors } from '../core/errors.js';
import { log } from '../core/logger.js';
import type { FetchContext, MusicProvider, ResourceRef } from './types.js';
import { emptyResult } from './types.js';

const logger = log.child('applemusic');

/**
 * Apple Music 适配器。
 *
 * 搜索走公开的 iTunes Search API（不需要任何凭据）。
 * 歌单/专辑走公开分享页里的 serialized-server-data，这是 Apple 自己渲染页面用的数据。
 * 两者都只有元数据 —— Apple 不通过这些接口提供完整音频，
 * 所以下载时必须靠跨平台匹配去国内平台找同一首歌。
 */

const HEADERS = {
  'user-agent': DESKTOP_UA,
  accept: 'text/html,application/json',
};

interface ItunesItem {
  wrapperType?: string;
  kind?: string;
  trackId?: number;
  collectionId?: number;
  artistId?: number;
  trackName?: string;
  collectionName?: string;
  artistName?: string;
  artworkUrl100?: string;
  trackTimeMillis?: number;
  trackViewUrl?: string;
  collectionViewUrl?: string;
  artistViewUrl?: string;
  releaseDate?: string;
  trackCount?: number;
  previewUrl?: string;
}

/** artworkUrl100 里的尺寸段可以直接替换成想要的分辨率 */
function upscaleArtwork(url: string | undefined, size = 500): string | undefined {
  if (!url) return undefined;
  return url.replace(/\/\d+x\d+bb\.jpg$/, `/${size}x${size}bb.jpg`);
}

function normTrack(it: ItunesItem): Track | null {
  if (!it.trackId || !it.trackName) return null;
  return {
    id: String(it.trackId),
    platform: 'applemusic',
    title: it.trackName,
    artists: it.artistName ? [it.artistName] : ['未知歌手'],
    ...(it.collectionName ? { album: it.collectionName } : {}),
    durationMs: it.trackTimeMillis ?? 0,
    ...(upscaleArtwork(it.artworkUrl100) ? { cover: upscaleArtwork(it.artworkUrl100)! } : {}),
    ...(it.trackViewUrl ? { webUrl: it.trackViewUrl } : {}),
    unavailable: false,
    extra: {
      // 30 秒试听片段，Apple 公开提供。只用于试听，不作为下载源。
      ...(it.previewUrl ? { previewUrl: it.previewUrl } : {}),
    },
  };
}

const ENTITY: Record<string, string> = { track: 'song', album: 'album', artist: 'musicArtist' };

export const appleMusicProvider: MusicProvider = {
  meta: PLATFORMS.applemusic,

  async search(query: SearchQuery, ctx: FetchContext): Promise<SearchResult> {
    const out = emptyResult(query);
    const entity = ENTITY[query.type];
    if (!entity) return out;

    const res = await getJson<{ resultCount?: number; results?: ItunesItem[] }>(
      'https://itunes.apple.com/search',
      {
        query: {
          term: query.keyword,
          entity,
          limit: query.pageSize,
          offset: (query.page - 1) * query.pageSize,
          country: 'cn',
          media: 'music',
        },
        headers: HEADERS,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      },
    );

    const results = res.results ?? [];
    if (query.type === 'track') {
      out.tracks = results.map(normTrack).filter((t): t is Track => Boolean(t));
    } else if (query.type === 'album') {
      out.albums = results
        .filter((a) => a.collectionId && a.collectionName)
        .map<Album>((a) => ({
          id: String(a.collectionId),
          platform: 'applemusic',
          name: a.collectionName!,
          artists: a.artistName ? [a.artistName] : ['未知歌手'],
          ...(upscaleArtwork(a.artworkUrl100) ? { cover: upscaleArtwork(a.artworkUrl100)! } : {}),
          ...(a.trackCount !== undefined ? { trackCount: a.trackCount } : {}),
          ...(a.releaseDate ? { publishDate: a.releaseDate.slice(0, 10) } : {}),
          ...(a.collectionViewUrl ? { webUrl: a.collectionViewUrl } : {}),
        }));
    } else {
      out.artists = results
        .filter((a) => a.artistId && a.artistName)
        .map<Artist>((a) => ({
          id: String(a.artistId),
          platform: 'applemusic',
          name: a.artistName!,
          ...(a.artistViewUrl ? { webUrl: a.artistViewUrl } : {}),
        }));
    }
    // iTunes 的 resultCount 是本页条数，不是命中总数。它压根不返回总数，
    // 所以这里用「已翻过的 + 本页」当作 total，翻页靠 hasMore 判断。
    const got = res.resultCount ?? results.length;
    out.total = (query.page - 1) * query.pageSize + got;
    out.hasMore = got >= query.pageSize;
    return out;
  },

  async getAlbum(id: string, ctx: FetchContext): Promise<Playlist> {
    // lookup 带 entity=song 会把专辑本身和它的曲目一起返回
    const res = await getJson<{ results?: ItunesItem[] }>('https://itunes.apple.com/lookup', {
      query: { id, entity: 'song', country: 'cn', limit: 300 },
      headers: HEADERS,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    const results = res.results ?? [];
    const albumInfo = results.find((r) => r.wrapperType === 'collection');
    const tracks = results
      .filter((r) => r.wrapperType === 'track')
      .map(normTrack)
      .filter((t): t is Track => Boolean(t));

    if (!tracks.length) throw Errors.notFound(`Apple Music 专辑 ${id} 没有取到曲目`);
    return {
      id,
      platform: 'applemusic',
      name: albumInfo?.collectionName ?? `专辑 ${id}`,
      ...(upscaleArtwork(albumInfo?.artworkUrl100) ? { cover: upscaleArtwork(albumInfo?.artworkUrl100)! } : {}),
      ...(albumInfo?.artistName ? { creator: albumInfo.artistName } : {}),
      trackCount: tracks.length,
      ...(albumInfo?.collectionViewUrl ? { webUrl: albumInfo.collectionViewUrl } : {}),
      tracks,
    };
  },

  async getArtistTracks(id: string, ctx: FetchContext): Promise<Playlist> {
    const res = await getJson<{ results?: ItunesItem[] }>('https://itunes.apple.com/lookup', {
      query: { id, entity: 'song', country: 'cn', limit: 100 },
      headers: HEADERS,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    const results = res.results ?? [];
    const artistInfo = results.find((r) => r.wrapperType === 'artist');
    const tracks = results
      .filter((r) => r.wrapperType === 'track')
      .map(normTrack)
      .filter((t): t is Track => Boolean(t));
    const name = artistInfo?.artistName ?? `歌手 ${id}`;
    return {
      id,
      platform: 'applemusic',
      name: `${name} · 热门歌曲`,
      creator: name,
      trackCount: tracks.length,
      tracks,
    };
  },

  /**
   * Apple Music 歌单没有公开 JSON 接口。
   * 这里读它的公开分享页，取出 Apple 自己塞在 HTML 里的 serialized-server-data。
   * 只对「任何人都能打开」的公开歌单有效。
   */
  async getPlaylist(id: string, ctx: FetchContext): Promise<Playlist> {
    const pageUrl = id.startsWith('http')
      ? id
      : `https://music.apple.com/cn/playlist/x/${encodeURIComponent(id)}`;

    const res = await request(pageUrl, {
      headers: HEADERS,
      timeout: 20_000,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    if (res.status >= 400) {
      throw Errors.notFound(
        `打不开这个 Apple Music 歌单页（HTTP ${res.status}）`,
        '确认链接是「共享 - 复制链接」得到的公开歌单地址。个人资料库里的歌单没有公开页，无法导入。',
      );
    }

    const parsed = extractApplePlaylist(res.text);
    if (!parsed || !parsed.tracks.length) {
      throw Errors.notFound(
        'Apple Music 页面结构里没找到曲目数据',
        'Apple 的页面结构偶尔会调整。可以先在 Apple Music 里把歌单里的歌名复制出来，用「导入 - 粘贴文本」导进来。',
      );
    }
    logger.info(`从 Apple Music 页面解析出 ${parsed.tracks.length} 首`);
    return {
      id,
      platform: 'applemusic',
      name: parsed.name || `Apple Music 歌单`,
      ...(parsed.cover ? { cover: parsed.cover } : {}),
      ...(parsed.curator ? { creator: parsed.curator } : {}),
      trackCount: parsed.tracks.length,
      webUrl: pageUrl,
      tracks: parsed.tracks,
    };
  },

  parseUrl(url: string): ResourceRef | null {
    if (!/music\.apple\.com/.test(url)) return null;
    let m = /\/playlist\/[^/]+\/(pl\.[\w-]+)/.exec(url);
    if (m?.[1]) return { platform: 'applemusic', type: 'playlist', id: url };
    // 专辑链接带 ?i= 时指向具体单曲
    m = /\/album\/[^/]+\/(\d+)\?i=(\d+)/.exec(url);
    if (m?.[2]) return { platform: 'applemusic', type: 'track', id: m[2] };
    m = /\/album\/[^/]+\/(\d+)/.exec(url);
    if (m?.[1]) return { platform: 'applemusic', type: 'album', id: m[1] };
    m = /\/artist\/[^/]+\/(\d+)/.exec(url);
    if (m?.[1]) return { platform: 'applemusic', type: 'artist', id: m[1] };
    return null;
  },
};

/* ------------------------------------------------------------------ *
 * 页面解析
 * ------------------------------------------------------------------ */

interface AppleParsed {
  name: string;
  cover?: string;
  curator?: string;
  tracks: Track[];
}

/**
 * 从 Apple Music 网页里提取歌单。
 * 优先读 <script id="serialized-server-data">，这是 Apple 前端自己用的数据；
 * 读不到就退回扫 schema.org 的 JSON-LD。
 */
export function extractApplePlaylist(html: string): AppleParsed | null {
  const serialized = /<script[^>]*id="serialized-server-data"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (serialized?.[1]) {
    try {
      const parsed = walkForTracks(JSON.parse(serialized[1]) as unknown);
      if (parsed) return parsed;
    } catch (err) {
      logger.debug('serialized-server-data 解析失败：', err);
    }
  }

  // JSON-LD 兜底：结构简单但通常只有前 100 首
  const ld = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (ld?.[1]) {
    try {
      const data = JSON.parse(ld[1]) as {
        name?: string;
        image?: string;
        author?: { name?: string };
        track?: { name?: string; byArtist?: { name?: string } | { name?: string }[]; duration?: string }[];
      };
      const tracks = (data.track ?? [])
        .map((t, idx): Track | null => {
          if (!t.name) return null;
          const by = Array.isArray(t.byArtist) ? t.byArtist : t.byArtist ? [t.byArtist] : [];
          return {
            id: `ld-${idx}`,
            platform: 'applemusic',
            title: t.name,
            artists: by.map((b) => b.name ?? '').filter(Boolean),
            durationMs: parseIsoDuration(t.duration),
            unavailable: false,
          };
        })
        .filter((t): t is Track => Boolean(t));
      if (tracks.length) {
        return {
          name: data.name ?? '',
          ...(data.image ? { cover: data.image } : {}),
          ...(data.author?.name ? { curator: data.author.name } : {}),
          tracks,
        };
      }
    } catch (err) {
      logger.debug('JSON-LD 解析失败：', err);
    }
  }
  return null;
}

/**
 * Apple 的 serialized 数据层级很深且会变，
 * 所以不写死路径，而是递归找「长得像曲目列表」的节点。
 */
function walkForTracks(root: unknown): AppleParsed | null {
  const tracks: Track[] = [];
  let name = '';
  let cover: string | undefined;
  let curator: string | undefined;
  const seen = new Set<string>();

  const visit = (node: unknown, depth: number): void => {
    if (depth > 14 || node === null || typeof node !== 'object') return;

    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }

    const obj = node as Record<string, unknown>;

    // 歌单头部信息
    if (!name && typeof obj['title'] === 'string' && obj['@type'] !== 'song' && Array.isArray(obj['items'])) {
      name = obj['title'] as string;
    }
    if (!cover) {
      const art = obj['artwork'];
      if (art && typeof art === 'object') {
        const tmpl = (art as Record<string, unknown>)['template'];
        if (typeof tmpl === 'string') {
          cover = tmpl.replace('{w}', '500').replace('{h}', '500').replace('{f}', 'jpg').replace('{c}', 'bb');
        }
      }
    }
    if (!curator && typeof obj['curatorName'] === 'string') curator = obj['curatorName'] as string;

    // 曲目节点：有 title 且有 artistName / subtitleLinks
    const title = obj['title'] ?? obj['name'];
    const artistName = obj['artistName'] ?? obj['subtitle'];
    const kind = obj['@type'] ?? obj['kind'] ?? obj['type'];
    if (
      typeof title === 'string' &&
      title.trim() &&
      (typeof artistName === 'string' || Array.isArray(obj['subtitleLinks'])) &&
      (kind === undefined || String(kind).includes('song') || String(kind).includes('Song') || String(kind).includes('track'))
    ) {
      const artists =
        typeof artistName === 'string' && artistName.trim()
          ? artistName.split(/,|&|、/).map((s) => s.trim()).filter(Boolean)
          : ((obj['subtitleLinks'] as { title?: string }[] | undefined) ?? [])
              .map((l) => l.title ?? '')
              .filter(Boolean);

      const key = `${title}::${artists.join(',')}`;
      if (artists.length && !seen.has(key)) {
        seen.add(key);
        const durationRaw = obj['duration'] ?? obj['durationInMillis'];
        tracks.push({
          id: String(obj['id'] ?? obj['contentId'] ?? `ap-${tracks.length}`),
          platform: 'applemusic',
          title: title.trim(),
          artists,
          ...(typeof obj['tertiaryTitle'] === 'string' ? { album: obj['tertiaryTitle'] } : {}),
          durationMs:
            typeof durationRaw === 'number'
              ? durationRaw > 10_000
                ? durationRaw
                : durationRaw * 1000
              : parseIsoDuration(typeof durationRaw === 'string' ? durationRaw : undefined),
          unavailable: false,
        });
      }
    }

    for (const v of Object.values(obj)) visit(v, depth + 1);
  };

  visit(root, 0);
  return tracks.length ? { name, ...(cover ? { cover } : {}), ...(curator ? { curator } : {}), tracks } : null;
}

/** PT4M33S -> 273000 */
function parseIsoDuration(d: string | undefined): number {
  if (!d) return 0;
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(d);
  if (!m) return 0;
  const h = Number(m[1] ?? 0);
  const min = Number(m[2] ?? 0);
  const s = Number(m[3] ?? 0);
  return Math.round((h * 3600 + min * 60 + s) * 1000);
}
