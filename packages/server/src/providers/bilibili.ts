import type { AudioSource, Playlist, Quality, SearchQuery, SearchResult, Track } from '@fm/shared';
import { PLATFORMS } from '@fm/shared';
import { getJson, DESKTOP_UA } from '../core/http.js';
import { Errors } from '../core/errors.js';
import { log } from '../core/logger.js';
import { getBuvidCookie, signWbi } from './crypto/bilibili-wbi.js';
import type { FetchContext, MusicProvider, ResourceRef } from './types.js';
import { emptyResult } from './types.js';

const logger = log.child('bilibili');

const HEADERS = {
  referer: 'https://www.bilibili.com/',
  origin: 'https://www.bilibili.com',
  'user-agent': DESKTOP_UA,
};

async function baseHeaders(ctx: FetchContext): Promise<Record<string, string>> {
  const buvid = await getBuvidCookie();
  const cookie = [ctx.cookie, buvid].filter(Boolean).join('; ');
  return { ...HEADERS, ...(cookie ? { cookie } : {}) };
}

/* ------------------------------------------------------------------ *
 * 原始形状
 * ------------------------------------------------------------------ */

interface BiliVideo {
  bvid?: string;
  aid?: number;
  cid?: number;
  title?: string;
  author?: string;
  owner?: { name?: string };
  pic?: string;
  duration?: string | number;
  /** 搜索结果里的时长是 "4:33" 字符串 */
  play?: number;
  pubdate?: number;
}

/** "4:33" 或 "1:02:03" -> 毫秒 */
function parseDuration(d: string | number | undefined): number {
  if (typeof d === 'number') return d * 1000;
  if (!d) return 0;
  const parts = d.split(':').map((x) => Number(x) || 0);
  let sec = 0;
  for (const p of parts) sec = sec * 60 + p;
  return sec * 1000;
}

function stripEm(s: string): string {
  return s.replace(/<\/?em[^>]*>/g, '').trim();
}

function normVideo(v: BiliVideo): Track | null {
  if (!v.bvid || !v.title) return null;
  const author = v.owner?.name ?? v.author ?? 'UP 主';
  return {
    id: v.bvid,
    platform: 'bilibili',
    title: stripEm(v.title),
    artists: [author],
    durationMs: parseDuration(v.duration),
    ...(v.pic ? { cover: (v.pic.startsWith('//') ? `https:${v.pic}` : v.pic).replace(/^http:/, 'https:') } : {}),
    webUrl: `https://www.bilibili.com/video/${v.bvid}`,
    unavailable: false,
    extra: { ...(v.cid ? { cid: v.cid } : {}), ...(v.aid ? { aid: v.aid } : {}) },
  };
}

/** fnval=16 时返回 dash，音轨的 id 对应固定码率 */
const AUDIO_QUALITY_BY_ID: Record<number, Quality> = {
  30216: '128k', // 64k
  30232: '128k', // 132k
  30280: '192k', // 192k
  30250: '320k', // Dolby
  30251: 'flac', // Hi-Res
};

export const bilibiliProvider: MusicProvider = {
  meta: PLATFORMS.bilibili,

  async search(query: SearchQuery, ctx: FetchContext): Promise<SearchResult> {
    const out = emptyResult(query);
    if (query.type !== 'track') return out;

    const signed = await signWbi({
      search_type: 'video',
      keyword: query.keyword,
      page: query.page,
      page_size: query.pageSize,
      order: 'totalrank',
      // 只要「音乐」分区，把游戏实况之类的噪音挡掉
      tids: 3,
    });

    const res = await getJson<{
      code?: number;
      message?: string;
      data?: { numResults?: number; result?: BiliVideo[] };
    }>('https://api.bilibili.com/x/web-interface/wbi/search/type', {
      query: signed,
      headers: await baseHeaders(ctx),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });

    if (res.code === -352 || res.code === -412) {
      throw Errors.upstream(
        'B 站接口触发风控',
        '过一会儿再试；或者在「设置 - 平台 Cookie」里填 B 站 Cookie，风控会宽松很多。',
      );
    }

    out.tracks = (res.data?.result ?? []).map(normVideo).filter((t): t is Track => Boolean(t));
    out.total = res.data?.numResults ?? out.tracks.length;
    out.hasMore = (query.page - 1) * query.pageSize + query.pageSize < out.total;
    return out;
  },

  /** B 站的「歌单」这里理解为收藏夹 */
  async getPlaylist(id: string, ctx: FetchContext): Promise<Playlist> {
    const headers = await baseHeaders(ctx);
    const tracks: Track[] = [];
    let name = `B 站收藏夹 ${id}`;
    let cover: string | undefined;
    let creator: string | undefined;

    for (let pn = 1; pn <= 20; pn += 1) {
      const res = await getJson<{
        code?: number;
        message?: string;
        data?: {
          info?: { title?: string; cover?: string; upper?: { name?: string }; media_count?: number };
          medias?: { bvid?: string; title?: string; cover?: string; duration?: number; upper?: { name?: string }; id?: number }[];
          has_more?: boolean;
        };
      }>('https://api.bilibili.com/x/v3/fav/resource/list', {
        query: { media_id: id, pn, ps: 20, keyword: '', order: 'mtime', type: 0, tid: 0, platform: 'web' },
        headers,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });

      if (res.code === -403 || res.code === 11010) {
        throw Errors.needAuth('这个收藏夹是私密的，需要 B 站 Cookie。');
      }
      const info = res.data?.info;
      if (info?.title) name = info.title;
      if (info?.cover) cover = info.cover.replace(/^http:/, 'https:');
      if (info?.upper?.name) creator = info.upper.name;

      for (const m of res.data?.medias ?? []) {
        if (!m.bvid || !m.title) continue;
        tracks.push({
          id: m.bvid,
          platform: 'bilibili',
          title: m.title,
          artists: [m.upper?.name ?? 'UP 主'],
          durationMs: (m.duration ?? 0) * 1000,
          ...(m.cover ? { cover: m.cover.replace(/^http:/, 'https:') } : {}),
          webUrl: `https://www.bilibili.com/video/${m.bvid}`,
          unavailable: false,
        });
      }
      if (!res.data?.has_more) break;
    }

    if (!tracks.length) throw Errors.notFound(`B 站收藏夹 ${id} 是空的或者读不到`);
    return {
      id,
      platform: 'bilibili',
      name,
      ...(cover ? { cover } : {}),
      ...(creator ? { creator } : {}),
      trackCount: tracks.length,
      tracks,
    };
  },

  async resolveAudio(track: Track, quality: Quality, ctx: FetchContext): Promise<AudioSource | null> {
    const headers = await baseHeaders(ctx);

    // playurl 需要 cid，搜索结果里通常没有，先补一次视频详情
    let cid = Number(track.extra?.cid ?? 0);
    if (!cid) {
      const view = await getJson<{ data?: { cid?: number; pages?: { cid?: number }[] } }>(
        'https://api.bilibili.com/x/web-interface/view',
        { query: { bvid: track.id }, headers, ...(ctx.signal ? { signal: ctx.signal } : {}) },
      ).catch(() => ({}) as { data?: undefined });
      cid = view.data?.cid ?? view.data?.pages?.[0]?.cid ?? 0;
      if (!cid) {
        logger.debug(`${track.id} 取不到 cid`);
        return null;
      }
    }

    const signed = await signWbi({ bvid: track.id, cid, fnval: 16, fnver: 0, fourk: 1 });
    const res = await getJson<{
      code?: number;
      data?: {
        dash?: {
          audio?: { id: number; baseUrl?: string; base_url?: string; bandwidth?: number; mimeType?: string; codecs?: string }[];
          flac?: { audio?: { id: number; baseUrl?: string; base_url?: string; bandwidth?: number } | null };
          dolby?: { audio?: { id: number; base_url?: string; baseUrl?: string; bandwidth?: number }[] };
        };
      };
    }>('https://api.bilibili.com/x/player/wbi/playurl', {
      query: signed,
      headers,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });

    const dash = res.data?.dash;
    if (!dash) {
      logger.debug(`${track.id} 没有 dash 音轨（code=${res.code}）`);
      return null;
    }

    type Cand = { id: number; url: string; bandwidth?: number };
    const cands: Cand[] = [];
    const push = (a: { id: number; baseUrl?: string; base_url?: string; bandwidth?: number } | null | undefined) => {
      const url = a?.baseUrl ?? a?.base_url;
      if (a && url) cands.push({ id: a.id, url, ...(a.bandwidth !== undefined ? { bandwidth: a.bandwidth } : {}) });
    };

    // 无损和 Dolby 只有大会员能取，拿不到就自然落到普通音轨
    if (quality === 'flac' || quality === 'hires') push(dash.flac?.audio);
    if (quality === 'flac' || quality === 'hires' || quality === '320k') dash.dolby?.audio?.forEach(push);
    dash.audio?.forEach(push);

    if (!cands.length) return null;
    // 按带宽降序，取当前身份能拿到的最好一档
    cands.sort((a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0));
    const best = cands[0]!;

    return {
      url: best.url,
      quality: AUDIO_QUALITY_BY_ID[best.id] ?? '128k',
      // dash 音轨是 m4s 容器的 AAC / FLAC，下载后统一交给 ffmpeg 处理
      format: best.id === 30251 ? 'flac' : 'm4a',
      headers: { ...HEADERS, referer: `https://www.bilibili.com/video/${track.id}` },
      resolvedBy: 'bilibili:dash',
    };
  },

  parseUrl(url: string): ResourceRef | null {
    if (!/bilibili\.com|b23\.tv/.test(url)) return null;
    let m = /\/video\/(BV[\w]+)/i.exec(url);
    if (m?.[1]) return { platform: 'bilibili', type: 'track', id: m[1] };
    m = /[?&]bvid=(BV[\w]+)/i.exec(url);
    if (m?.[1]) return { platform: 'bilibili', type: 'track', id: m[1] };
    m = /[?&]fid=(\d+)/.exec(url) ?? /\/favlist\?fid=(\d+)/.exec(url) ?? /[?&]media_id=(\d+)/.exec(url);
    if (m?.[1]) return { platform: 'bilibili', type: 'playlist', id: m[1] };
    return null;
  },
};
