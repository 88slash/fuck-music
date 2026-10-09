import type {
  Album,
  Artist,
  AudioSource,
  PlatformId,
  PlatformMeta,
  Playlist,
  PlaylistSummary,
  Quality,
  SearchQuery,
  SearchResult,
  Track,
} from '@fm/shared';

/** 从分享链接里识别出的资源引用 */
export interface ResourceRef {
  platform: PlatformId;
  type: 'track' | 'album' | 'artist' | 'playlist';
  id: string;
  /** 部分平台需要二级 ID（如 B 站的分 P、QQ 的 mid） */
  sub?: string;
}

export interface FetchContext {
  /** 该平台的登录 Cookie，用户在设置里填 */
  cookie?: string;
  signal?: AbortSignal;
}

/**
 * 一个音乐平台的适配器。
 *
 * 设计原则：所有方法都返回本项目的统一结构，平台差异全部消化在实现内部。
 * 不支持的能力直接不实现（用 undefined），上层通过 PLATFORMS 能力表提前拦掉。
 */
export interface LyricsData {
  lyrics: string | null;
  tlyrics?: string | null;
  rlyrics?: string | null;
}

export interface MusicProvider {
  readonly meta: PlatformMeta;

  /** 关键词搜索 */
  search?(query: SearchQuery, ctx: FetchContext): Promise<SearchResult>;

  /** 歌单详情（含全部歌曲） */
  getPlaylist?(id: string, ctx: FetchContext): Promise<Playlist>;

  /** 专辑详情，按歌单形态返回 */
  getAlbum?(id: string, ctx: FetchContext): Promise<Playlist>;

  /** 歌手热门歌曲 */
  getArtistTracks?(id: string, ctx: FetchContext): Promise<Playlist>;

  /** 批量补全歌曲详情，导入时用来把只有名字的条目补成完整 Track */
  getTracks?(ids: string[], ctx: FetchContext): Promise<Track[]>;

  /**
   * 解析可下载的音频地址。
   * 返回 null 表示这个平台/这首歌拿不到，由上层去试音源插件或跨平台匹配。
   */
  resolveAudio?(track: Track, quality: Quality, ctx: FetchContext): Promise<AudioSource | null>;

  /** 取歌词，返回 LRC 文本或包含翻译/音译的数据 */
  getLyrics?(track: Track, ctx: FetchContext): Promise<string | LyricsData | null>;

  /** 从分享链接里认出资源，认不出返回 null */
  parseUrl?(url: string): ResourceRef | null;

  /** 当前用户的歌单列表，需要 Cookie */
  getUserPlaylists?(uid: string | undefined, ctx: FetchContext): Promise<PlaylistSummary[]>;
}

/** 各 provider 内部构造统一结构时的小工具 */
export function emptyResult(query: SearchQuery): SearchResult {
  return {
    platform: query.platform,
    type: query.type,
    keyword: query.keyword,
    page: query.page,
    pageSize: query.pageSize,
    total: 0,
    hasMore: false,
    tracks: [],
    albums: [],
    artists: [],
    playlists: [],
  };
}

export function makeTrack(t: Track): Track {
  return t;
}

export function makeAlbum(a: Album): Album {
  return a;
}

export function makeArtist(a: Artist): Artist {
  return a;
}
