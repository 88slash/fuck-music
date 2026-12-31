/**
 * 全项目共享的数据契约。
 * 前后端都直接引用这里的类型，避免两边各写一套导致漂移。
 */

/** 支持的音乐平台标识 */
export type PlatformId =
  | 'netease' // 网易云音乐
  | 'qq' // QQ 音乐
  | 'kugou' // 酷狗音乐
  | 'kuwo' // 酷我音乐
  | 'migu' // 咪咕音乐
  | 'bilibili' // 哔哩哔哩（音频区 / 视频音轨）
  | 'spotify' // Spotify（仅元数据）
  | 'applemusic' // Apple Music（仅元数据）
  | 'youtube' // YouTube / YouTube Music
  | 'local'; // 本地文件 / 手工导入

export interface PlatformMeta {
  id: PlatformId;
  /** 展示名 */
  name: string;
  /** 极简 UI 上的短标签，1-2 个字 */
  short: string;
  /** 主色，用于玻璃卡片的高光 */
  color: string;
  /** 是否支持关键词搜索 */
  canSearch: boolean;
  /** 是否支持歌单导入 */
  canImportPlaylist: boolean;
  /**
   * 是否能由内置逻辑直接解析出可下载音频。
   * false 表示只能拿到元数据，需要靠「音源插件」或跨平台匹配来补音频。
   */
  canResolveAudio: boolean;
  /**
   * 音源可得性，UI 用它给用户一个准确预期，避免「点了下载才发现拿不到」：
   *   builtin - 内置逻辑能直接拿到（通常是平台公开的试听/标准音质）
   *   cookie  - 必须填该平台的登录 Cookie，拿到的是你账号本来就有权限的音质
   *   plugin  - 内置拿不到，要靠音源插件或跨平台匹配
   *   none    - 平台只提供元数据，音频必须跨平台匹配
   */
  audioSupport: 'builtin' | 'cookie' | 'plugin' | 'none';
  /** 对该平台能力的一句话说明，直接显示在 UI 上 */
  note?: string;
  /** 该平台支持的搜索类型 */
  searchTypes: SearchType[];
}

export type SearchType = 'track' | 'album' | 'artist' | 'playlist';

/** 统一后的歌曲结构 */
export interface Track {
  /** 平台内唯一 ID */
  id: string;
  platform: PlatformId;
  title: string;
  artists: string[];
  album?: string;
  /** 时长，毫秒 */
  durationMs?: number;
  /** 封面图 URL */
  cover?: string;
  /** 该平台上的网页地址 */
  webUrl?: string;
  /** 是否需要 VIP / 付费才能完整收听 */
  vip?: boolean;
  /** 平台标记为无版权 / 不可播放 */
  unavailable?: boolean;
  /** 平台原始 mid / hash 等二级标识，音源插件可能需要 */
  extra?: Record<string, string | number | boolean | null>;
}

export interface Album {
  id: string;
  platform: PlatformId;
  name: string;
  artists: string[];
  cover?: string;
  trackCount?: number;
  publishDate?: string;
  webUrl?: string;
}

export interface Artist {
  id: string;
  platform: PlatformId;
  name: string;
  avatar?: string;
  albumCount?: number;
  trackCount?: number;
  webUrl?: string;
}

export interface PlaylistSummary {
  id: string;
  platform: PlatformId;
  name: string;
  cover?: string;
  creator?: string;
  trackCount?: number;
  description?: string;
  webUrl?: string;
}

export interface Playlist extends PlaylistSummary {
  tracks: Track[];
}

/** 搜索请求 */
export interface SearchQuery {
  keyword: string;
  platform: PlatformId;
  type: SearchType;
  page: number;
  pageSize: number;
}

export interface SearchResult {
  platform: PlatformId;
  type: SearchType;
  keyword: string;
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  tracks?: Track[];
  albums?: Album[];
  artists?: Artist[];
  playlists?: PlaylistSummary[];
}

/* ------------------------------------------------------------------ *
 * 音源解析
 * ------------------------------------------------------------------ */

/** 音质档位，从低到高 */
export type Quality = '128k' | '192k' | '320k' | 'flac' | 'hires';

export const QUALITY_ORDER: Quality[] = ['128k', '192k', '320k', 'flac', 'hires'];

export interface AudioSource {
  url: string;
  quality: Quality;
  /** 容器/编码格式，如 mp3 / flac / m4a */
  format: string;
  /** 字节大小，若平台提供 */
  size?: number;
  /** 音频时长（秒），若平台提供 */
  duration?: number;
  /** 请求该 URL 时需要附带的请求头（部分音源要求 Referer / UA） */
  headers?: Record<string, string>;
  /** 解析来源：内置 provider 还是某个插件 */
  resolvedBy: string;
  /** 若音源来自其它平台的匹配结果，这里说明匹配到了什么 */
  matchedFrom?: {
    platform: PlatformId;
    trackId: string;
    title: string;
    artists: string[];
    /** 0-1 的匹配置信度 */
    score: number;
  };
}

/* ------------------------------------------------------------------ *
 * 转码
 * ------------------------------------------------------------------ */

export type TargetFormat = 'mp3' | 'aac' | 'm4a' | 'flac' | 'wav' | 'ogg' | 'opus';

export interface ConvertProfile {
  id: string;
  name: string;
  description: string;
  format: TargetFormat;
  /** 目标码率，kbps；flac / wav 忽略 */
  bitrateKbps?: number;
  /** 是否使用 VBR（mp3 下用 -q:a 替代 -b:a） */
  vbrQuality?: number;
  /** 采样率 Hz */
  sampleRate?: number;
  /** 声道数 */
  channels?: 1 | 2;
  /** 音量归一化：loudnorm(EBU R128) / replaygain 风格的简单峰值归一 / 关闭 */
  normalize?: 'loudnorm' | 'peak' | 'off';
  /** ID3 标签版本，老设备通常只认 v2.3 */
  id3Version?: '3' | '4';
  /** 文件名与标签是否转成 GBK 友好（去 emoji、全角符号规整） */
  legacyFilenameSafe?: boolean;
  /** 是否写入封面（部分老机不认内嵌封面，会导致读取失败） */
  embedCover?: boolean;
  /** 内置预设不可删除 */
  builtin?: boolean;
}

/* ------------------------------------------------------------------ *
 * 任务系统
 * ------------------------------------------------------------------ */

export type TaskKind = 'download' | 'convert';

export type TaskStatus =
  | 'queued'
  | 'resolving'
  | 'running'
  | 'done'
  | 'failed'
  | 'canceled'
  | 'skipped';

export interface TaskItem {
  id: string;
  kind: TaskKind;
  status: TaskStatus;
  /** 展示标题，通常是 歌手 - 歌名 */
  label: string;
  /** 0-100 */
  progress: number;
  /** 已传输字节 */
  receivedBytes?: number;
  totalBytes?: number;
  /** 瞬时速度，字节/秒 */
  speedBps?: number;
  message?: string;
  error?: string;
  /** 产物绝对路径 */
  outputPath?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  /** 所属批次 */
  batchId?: string;
  /** 下载任务的源信息 */
  track?: Track;
  /** 实际使用的音源描述 */
  usedSource?: Pick<AudioSource, 'quality' | 'format' | 'resolvedBy' | 'matchedFrom'>;
  /** 转码任务的输入 */
  inputPath?: string;
  profileId?: string;
}

export interface Batch {
  id: string;
  kind: TaskKind;
  name: string;
  createdAt: number
  total: number;
  done: number;
  failed: number;
  skipped: number;
  canceled?: boolean;
}

/** SSE 推送的事件 */
export type TaskEvent =
  | { type: 'snapshot'; tasks: TaskItem[]; batches: Batch[] }
  | { type: 'task-update'; task: TaskItem }
  | { type: 'batch-update'; batch: Batch }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; text: string; at: number };

/* ------------------------------------------------------------------ *
 * 音源插件
 * ------------------------------------------------------------------ */

/**
 * 音源插件描述。
 * 项目本身不内置任何破解音源，插件由使用者自行提供并承担合规责任。
 *
 * - kind: 'http'  以 URL 模板 + JSON 路径取值，零代码接入常见的自建 API
 * - kind: 'script' 运行一段用户提供的 JS，在受限沙箱里返回音源，兼容 LX / MusicFree 风格
 */
export interface SourcePlugin {
  id: string;
  name: string;
  enabled: boolean;
  kind: 'http' | 'script';
  /** 插件描述或备注 */
  description?: string;
  /** 插件版本 */
  version?: string;
  /** 插件作者 */
  author?: string;
  /** 在线导入来源地址（用于记录和后续一键更新） */
  sourceUrl?: string;
  /** 支持的平台，留空表示全部 */
  platforms?: PlatformId[];
  /** 优先级，数字越小越先尝试 */
  priority: number;
  /** kind === 'http' 时生效 */
  http?: {
    /** 支持 {platform} {id} {mid} {quality} {keyword} 占位符 */
    urlTemplate: string;
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    /** POST 时的 body 模板，同样支持占位符 */
    bodyTemplate?: string;
    /** 从响应 JSON 中取音频地址的路径，如 "data.url" 或 "0.url" */
    urlPath: string;
    /** 可选：取实际音质的路径 */
    qualityPath?: string;
    /** 平台音质名到本项目 Quality 的映射，如 { "flac": "flac", "hq": "320k" } */
    qualityMap?: Record<string, Quality>;
  };
  /** kind === 'script' 时生效，用户提供的 JS 源码 */
  script?: string;
  /** 最近一次可用性检测结果 */
  health?: {
    ok: boolean;
    checkedAt: number;
    latencyMs?: number;
    message?: string;
  };
}

/* ------------------------------------------------------------------ *
 * 设置
 * ------------------------------------------------------------------ */

export interface AppSettings {
  /** 下载根目录 */
  downloadDir: string;
  /** 转码输出目录 */
  convertDir: string;
  /**
   * 文件名模板，支持 {title} {artist} {album} {index} {platform} {quality} {ext}
   */
  filenameTemplate: string;
  /** 是否按 歌单名/ 建子目录 */
  groupByPlaylist: boolean;
  /** 首选音质 */
  preferredQuality: Quality;
  /** 同时下载数 */
  downloadConcurrency: number;
  /** 同时转码数 */
  convertConcurrency: number;
  /** 下载失败重试次数 */
  retries: number;
  /** 写入 ID3 标签 */
  writeTags: boolean;
  /**
   * 下载后用 ffprobe 校验时长，把「试听片段」挡下来。
   * 多个平台对未登录用户只返回 30 秒片段，关掉这项就会拿到一堆残缺文件。
   */
  verifyIntegrity: boolean;
  /** 下载封面为独立文件 */
  saveCoverFile: boolean;
  /** 下载 .lrc 歌词 */
  saveLyrics: boolean;
  /** 已存在同名文件时的行为 */
  onExisting: 'skip' | 'overwrite' | 'rename';
  /** 下载完成后自动按该预设转码，空表示不转 */
  autoConvertProfileId?: string | null;
  /** 网络代理，如 http://127.0.0.1:7890 */
  proxy?: string | null;
  /** 主题 */
  theme: 'light' | 'dark' | 'system';
  /** 各平台可选的登录 Cookie，用于访问自己账号下的歌单 */
  cookies: Partial<Record<PlatformId, string>>;
  /** 需要自行申请的平台凭据 */
  credentials: {
    /** https://developer.spotify.com/dashboard 创建应用即可拿到 */
    spotifyClientId?: string;
    spotifyClientSecret?: string;
  };
  /** 跨平台匹配：元数据平台的歌找不到音源时，去哪些平台补 */
  matchPlatforms: PlatformId[];
  /** 匹配置信度阈值，低于它就算匹配失败，避免下错歌 */
  matchThreshold: number;
  /** 自定义 ffmpeg 可执行文件路径，留空则自动探测 */
  ffmpegPath?: string | null;
  /** 自定义 yt-dlp 可执行文件路径，留空则从 PATH 找 */
  ytDlpPath?: string | null;
}

/* ------------------------------------------------------------------ *
 * 通用响应包装
 * ------------------------------------------------------------------ */

export interface ApiOk<T> {
  ok: true;
  data: T;
}

export interface ApiErr {
  ok: false;
  error: {
    code: string;
    message: string;
    /** 便于前端提示用户下一步怎么做 */
    hint?: string;
  };
}

export type ApiResponse<T> = ApiOk<T> | ApiErr;

/* ------------------------------------------------------------------ *
 * 多端歌单同步（同步码隔离空间）
 * ------------------------------------------------------------------ */

export interface SyncPlaylistRecord extends Playlist {
  localKey: string;
  savedAt: number;
  updatedAt: number;
  sourceKind: 'url' | 'text' | 'file' | 'manual';
  sourceDetail?: string;
  /** 软删除时间戳：非空表示已删除，用于同步传播删除操作 */
  deletedAt?: number;
  /** 服务端记录该歌单最后一次发生变更时的版本号 */
  rev?: number;
}

export interface SyncPullPushRequest {
  playlists: SyncPlaylistRecord[];
  /** 客户端上次成功同步时的服务端版本号，首次同步传 0 */
  sinceRev?: number;
}

export interface SyncPullPushResponse {
  rev: number;
  serverTime: number;
  playlists: SyncPlaylistRecord[];
  mergedCount: number;
}

/* ------------------------------------------------------------------ *
 * 两步式 GET 断点下载准备结果
 * ------------------------------------------------------------------ */

export interface PreparedDownloadInfo {
  downloadId: string;
  downloadUrl: string;
  filename: string;
  format: string;
  sizeBytes: number;
  quality: Quality;
  resolvedBy: string;
  lyrics?: string | null;
  coverUrl?: string | null;
  expiresAt: number;
}
