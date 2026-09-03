import type { PlatformId, PlatformMeta } from './types.js';

/**
 * 平台能力表。
 *
 * audioSupport 是实测结论，不是宣传口径。第三方平台的私有接口随时会变，
 * 所以这里只对「验证过能拿到」的标 builtin，需要登录态的标 cookie，
 * 剩下的老老实实标 plugin —— 交给音源插件或跨平台匹配去解决。
 */
export const PLATFORMS: Record<PlatformId, PlatformMeta> = {
  netease: {
    id: 'netease',
    name: '网易云音乐',
    short: '网易',
    color: '#e60026',
    canSearch: true,
    canImportPlaylist: true,
    canResolveAudio: true,
    audioSupport: 'builtin',
    note: '实测最省事的平台：搜索、歌单、歌词、音频都能直接拿，非会员歌曲可下到完整的 320k。会员专属歌曲需要填自己的 Cookie。',
    searchTypes: ['track', 'album', 'artist', 'playlist'],
  },
  qq: {
    id: 'qq',
    name: 'QQ 音乐',
    short: 'QQ',
    color: '#31c27c',
    canSearch: true,
    canImportPlaylist: true,
    canResolveAudio: true,
    audioSupport: 'cookie',
    note: '搜索、歌单、歌词免登录可用。音频必须填 QQ 音乐 Cookie，否则拿不到播放地址。',
    searchTypes: ['track', 'album', 'artist', 'playlist'],
  },
  kuwo: {
    id: 'kuwo',
    name: '酷我音乐',
    short: '酷我',
    color: '#f5a623',
    canSearch: true,
    canImportPlaylist: true,
    canResolveAudio: true,
    audioSupport: 'cookie',
    note: '搜索、歌单、歌词免登录可用，收录量很大。音频免登录只给十几秒试听，要拿完整版得填酷我 Cookie。',
    searchTypes: ['track', 'album', 'artist', 'playlist'],
  },
  kugou: {
    id: 'kugou',
    name: '酷狗音乐',
    short: '酷狗',
    color: '#2aa9f0',
    canSearch: true,
    canImportPlaylist: true,
    canResolveAudio: false,
    audioSupport: 'plugin',
    note: '搜索和歌单元数据可用。音频接口带签名校验，需要配置音源插件，或让它跨平台匹配到网易云 / 酷我。',
    searchTypes: ['track', 'album', 'playlist'],
  },
  migu: {
    id: 'migu',
    name: '咪咕音乐',
    short: '咪咕',
    color: '#ff5c38',
    canSearch: true,
    canImportPlaylist: false,
    canResolveAudio: false,
    audioSupport: 'plugin',
    note: '仅搜索元数据。音频需要音源插件或跨平台匹配。',
    searchTypes: ['track'],
  },
  bilibili: {
    id: 'bilibili',
    name: '哔哩哔哩',
    short: 'B站',
    color: '#fb7299',
    canSearch: true,
    canImportPlaylist: true,
    canResolveAudio: true,
    audioSupport: 'builtin',
    note: '搜索音乐区视频并抽取完整音轨，免登录就能下。适合翻唱、现场、以及各平台都下架的歌。填 Cookie 后可取更高码率。',
    searchTypes: ['track'],
  },
  spotify: {
    id: 'spotify',
    name: 'Spotify',
    short: 'SP',
    color: '#1db954',
    canSearch: true,
    canImportPlaylist: true,
    canResolveAudio: false,
    audioSupport: 'none',
    note: '走官方 Web API，只取元数据（需要自己申请 Client ID / Secret）。音频靠跨平台匹配到国内平台。',
    searchTypes: ['track', 'album', 'artist', 'playlist'],
  },
  applemusic: {
    id: 'applemusic',
    name: 'Apple Music',
    short: 'AM',
    color: '#fa2d48',
    canSearch: true,
    canImportPlaylist: true,
    canResolveAudio: false,
    audioSupport: 'none',
    note: '走公开的 iTunes Search API 取元数据，歌单从公开分享页解析。音频靠跨平台匹配。',
    searchTypes: ['track', 'album', 'artist'],
  },
  youtube: {
    id: 'youtube',
    name: 'YouTube Music',
    short: 'YT',
    color: '#ff0033',
    canSearch: true,
    canImportPlaylist: true,
    canResolveAudio: true,
    audioSupport: 'plugin',
    note: '依赖系统里的 yt-dlp。装了就能搜索和下载，没装则该平台不可用。',
    searchTypes: ['track', 'playlist'],
  },
  local: {
    id: 'local',
    name: '本地 / 手工导入',
    short: '本地',
    color: '#8b8b8b',
    canSearch: false,
    canImportPlaylist: true,
    canResolveAudio: false,
    audioSupport: 'none',
    note: '粘贴「歌手 - 歌名」文本或导入 CSV / M3U，再靠跨平台匹配去找音源。',
    searchTypes: [],
  },
};

/** UI 上按此顺序展示平台切换器 */
export const PLATFORM_ORDER: PlatformId[] = [
  'netease',
  'qq',
  'kuwo',
  'kugou',
  'migu',
  'bilibili',
  'youtube',
  'spotify',
  'applemusic',
];

export const SEARCH_TYPE_LABEL: Record<SearchTypeKey, string> = {
  track: '单曲',
  album: '专辑',
  artist: '歌手',
  playlist: '歌单',
};

type SearchTypeKey = 'track' | 'album' | 'artist' | 'playlist';

export const AUDIO_SUPPORT_LABEL: Record<PlatformMeta['audioSupport'], string> = {
  builtin: '可直接下载',
  cookie: '需填 Cookie',
  plugin: '需音源插件',
  none: '仅元数据',
};
