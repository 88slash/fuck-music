import type { SearchQuery, SearchResult, Track } from '@fm/shared';
import { PLATFORMS } from '@fm/shared';
import { getJson, request } from '../core/http.js';
import type { FetchContext, MusicProvider, ResourceRef } from './types.js';
import { emptyResult } from './types.js';

/**
 * 咪咕适配器。
 *
 * 搜索接口公开可用，能拿到完整元数据。但播放地址接口带设备签名，
 * 所以这里只提供元数据 —— 下载时靠跨平台匹配或音源插件。
 * 咪咕的好处是收录了不少其它平台下架的老歌，作为搜索源很有价值。
 */

const HEADERS = {
  'user-agent': 'okhttp/3.12.1',
  channel: '0146921',
  referer: 'https://m.music.migu.cn/',
};

interface MgRateFormat {
  formatType?: string;
  fileType?: string;
  size?: string;
}

interface MgSong {
  id?: string;
  copyrightId?: string;
  contentId?: string;
  name?: string;
  singers?: { id?: string; name?: string }[];
  albums?: { id?: string; name?: string }[];
  imgItems?: { imgSizeType?: string; img?: string }[];
  lyricUrl?: string;
  rateFormats?: MgRateFormat[];
  vipType?: string;
}

/**
 * 咪咕搜索结果里没有时长字段。
 * 用 LQ 档（64kbps mp3）的文件大小反推秒数，误差在几秒内，
 * 足够给跨平台匹配当参考。
 */
function estimateDurationMs(formats: MgRateFormat[] | undefined): number {
  if (!formats?.length) return 0;
  const guesses: { bytes: number; kbps: number }[] = [];
  for (const f of formats) {
    const bytes = Number(f.size ?? 0);
    if (!bytes) continue;
    const kbps =
      f.formatType === 'LQ' ? 64 : f.formatType === 'PQ' ? 128 : f.formatType === 'HQ' ? 320 : 0;
    if (kbps) guesses.push({ bytes, kbps });
  }
  if (!guesses.length) return 0;
  // 用最低码位那档算，相对误差最小
  const g = guesses.sort((a, b) => a.kbps - b.kbps)[0]!;
  return Math.round((g.bytes * 8) / (g.kbps * 1000)) * 1000;
}

function pickCover(items: MgSong['imgItems']): string | undefined {
  if (!items?.length) return undefined;
  // imgSizeType 03 是最大图
  const sorted = [...items].sort((a, b) => (b.imgSizeType ?? '').localeCompare(a.imgSizeType ?? ''));
  return sorted[0]?.img;
}

function normSong(s: MgSong): Track | null {
  const id = s.copyrightId ?? s.id;
  if (!id || !s.name) return null;
  return {
    id,
    platform: 'migu',
    title: s.name,
    artists: (s.singers ?? []).map((x) => x.name ?? '').filter(Boolean),
    ...(s.albums?.[0]?.name ? { album: s.albums[0]!.name! } : {}),
    durationMs: estimateDurationMs(s.rateFormats),
    ...(pickCover(s.imgItems) ? { cover: pickCover(s.imgItems)! } : {}),
    webUrl: `https://music.migu.cn/v3/music/song/${s.copyrightId ?? id}`,
    vip: Boolean(s.rateFormats?.some((f) => Array.isArray((f as { showTag?: string[] }).showTag))),
    unavailable: false,
    extra: {
      ...(s.contentId ? { contentId: s.contentId } : {}),
      ...(s.id ? { songId: s.id } : {}),
      ...(s.lyricUrl ? { lyricUrl: s.lyricUrl } : {}),
    },
  };
}

export const miguProvider: MusicProvider = {
  meta: PLATFORMS.migu,

  async search(query: SearchQuery, ctx: FetchContext): Promise<SearchResult> {
    const out = emptyResult(query);
    if (query.type !== 'track') return out;

    const res = await getJson<{
      code?: string;
      info?: string;
      songResultData?: { totalCount?: string; result?: MgSong[] };
    }>('https://pd.musicapp.migu.cn/MIGUM2.0/v1.0/content/search_all.do', {
      query: {
        ua: 'Android_migu',
        version: '5.0.1',
        text: query.keyword,
        pageNo: query.page,
        pageSize: query.pageSize,
        searchSwitch: JSON.stringify({ song: 1 }),
      },
      headers: HEADERS,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });

    const all = (res.songResultData?.result ?? []).map(normSong).filter((t): t is Track => Boolean(t));
    // 咪咕会忽略 pageSize，固定返回一页（约 20 条），这里自己截断
    out.tracks = all.slice(0, query.pageSize);
    out.total = Number(res.songResultData?.totalCount ?? all.length) || all.length;
    out.hasMore = (query.page - 1) * query.pageSize + out.tracks.length < out.total;
    return out;
  },

  async getLyrics(track: Track, ctx: FetchContext): Promise<string | null> {
    const url = track.extra?.lyricUrl;
    if (typeof url !== 'string' || !url) return null;
    const res = await request(url, {
      headers: HEADERS,
      retries: 0,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    }).catch(() => null);
    const text = res?.text.trim();
    return text && text.includes('[') ? text : null;
  },

  parseUrl(url: string): ResourceRef | null {
    if (!/music\.migu\.cn/.test(url)) return null;
    const m = /\/song\/(\w+)/.exec(url) ?? /[?&]copyrightId=(\w+)/.exec(url);
    if (m?.[1]) return { platform: 'migu', type: 'track', id: m[1] };
    return null;
  },
};
