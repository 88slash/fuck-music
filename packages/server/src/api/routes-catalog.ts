import { existsSync, readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PlatformId, SearchType } from '@fm/shared';
import { BUILTIN_PROFILES, PLATFORMS, PLATFORM_ORDER } from '@fm/shared';
import { handler, parse } from './helpers.js';
import { Errors } from '../core/errors.js';
import { contextFor, getProvider, tryGetProvider, parseAnyUrl } from '../providers/index.js';
import type { LyricsData } from '../providers/types.js';
import { getFfmpeg } from '../audio/ffmpeg.js';
import { ytDlpAvailable } from '../providers/youtube.js';
import { getSettings } from '../core/settings.js';
import { listProfiles } from '../audio/profiles.js';
import { expandShortLink } from '../features/import.js';

const platformIds = Object.keys(PLATFORMS) as [PlatformId, ...PlatformId[]];

const searchSchema = z.object({
  keyword: z.string().trim().min(1, '搜索词不能为空').max(200),
  platform: z.enum(platformIds),
  type: z.enum(['track', 'album', 'artist', 'playlist']).default('track'),
  page: z.coerce.number().int().min(1).max(200).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
});

/** 平台能力、搜索、环境自检 */
export function registerCatalogRoutes(app: FastifyInstance): void {
  /**
   * 环境自检。前端启动时拉一次，用来告诉用户「什么能用、什么要先配」。
   * 比让用户点了下载才发现缺 ffmpeg 要友好。
   */
  app.get(
    '/api/health',
    handler(async () => {
      const settings = getSettings();

      const ffmpeg = await getFfmpeg()
        .then((f) => ({
          available: true,
          path: f.path,
          version: f.version,
          source: f.source,
          encoders: f.encoders,
        }))
        .catch((err: unknown) => ({
          available: false,
          error: (err as Error).message,
        }));

      return {
        ok: true,
        ffmpeg,
        ytDlp: { available: await ytDlpAvailable() },
        spotify: {
          configured: Boolean(settings.credentials.spotifyClientId && settings.credentials.spotifyClientSecret),
        },
        cookies: Object.fromEntries(
          platformIds.map((id) => [id, Boolean(settings.cookies[id]?.trim())]),
        ),
        dirs: { download: settings.downloadDir, convert: settings.convertDir },
        proxy: settings.proxy ?? null,
      };
    }),
  );

  /** 平台列表与能力表，前端的平台切换器直接渲染这个 */
  app.get(
    '/api/platforms',
    handler(() => ({
      order: PLATFORM_ORDER,
      platforms: PLATFORM_ORDER.map((id) => PLATFORMS[id]),
      builtinProfiles: BUILTIN_PROFILES.map((p) => p.id),
      profiles: listProfiles(),
    })),
  );

  /** 搜索 */
  app.get(
    '/api/search',
    handler(async (req) => {
      const q = parse(searchSchema, req.query);
      const meta = PLATFORMS[q.platform];

      if (!meta.canSearch) {
        throw Errors.unsupported(`${meta.name} 不支持搜索`, meta.note);
      }
      if (!meta.searchTypes.includes(q.type as SearchType)) {
        throw Errors.unsupported(
          `${meta.name} 不支持按「${q.type}」搜索`,
          `它支持：${meta.searchTypes.join(' / ')}`,
        );
      }

      const provider = getProvider(q.platform);
      if (!provider.search) throw Errors.unsupported(`${meta.name} 还没接搜索`);

      return provider.search(
        {
          keyword: q.keyword,
          platform: q.platform,
          type: q.type as SearchType,
          page: q.page,
          pageSize: q.pageSize,
        },
        contextFor(q.platform),
      );
    }),
  );

  /**
   * 只识别链接、不真正拉取内容。
   * 前端在用户粘贴的瞬间调它，立刻回显「认出来了：网易云歌单」，
   * 省掉一次「点了导入才知道链接不支持」的往返。
   */
  app.post(
    '/api/identify',
    handler(async (req) => {
      const { input } = parse(z.object({ input: z.string().trim().min(1) }), req.body);

      if (!/^https?:\/\//i.test(input)) {
        return { recognized: false as const, reason: '不是链接，会按文本解析' };
      }
      const expanded = await expandShortLink(input);
      const ref = parseAnyUrl(expanded);
      if (!ref) {
        return { recognized: false as const, expanded, reason: '这个链接的格式还不支持' };
      }
      return {
        recognized: true as const,
        expanded,
        ref,
        platform: PLATFORMS[ref.platform],
        typeLabel: { playlist: '歌单', album: '专辑', artist: '歌手', track: '单曲' }[ref.type],
      };
    }),
  );

  /** 歌词，前端点开单曲详情或进入播放器时按需拉 */
  app.get(
    '/api/lyrics',
    handler(async (req) => {
      const q = parse(
        z.object({
          platform: z.enum(platformIds),
          id: z.string().min(1),
          title: z.string().optional(),
          artist: z.string().optional(),
          localPath: z.string().optional(),
        }),
        req.query,
      );

      // 1. 本地文件：优先检查同级同名 .lrc 文件
      if (q.localPath) {
        const lrcPath = q.localPath.replace(/\.[^.]+$/, '.lrc');
        if (existsSync(lrcPath)) {
          try {
            const lrc = readFileSync(lrcPath, 'utf8');
            const transPath = q.localPath.replace(/\.[^.]+$/, '.trans.lrc');
            let tlyrics: string | null = null;
            if (existsSync(transPath)) {
              tlyrics = readFileSync(transPath, 'utf8');
            }
            if (lrc.trim()) return { lyrics: lrc, tlyrics };
          } catch {
            /* 忽略读取错误 */
          }
        }
      }

      // 2. 当前平台自带歌词
      const provider = tryGetProvider(q.platform);
      let lrcPayload: string | LyricsData | null = null;
      if (provider?.getLyrics) {
        try {
          lrcPayload = await provider.getLyrics(
            {
              id: q.id,
              platform: q.platform,
              title: q.title ?? '',
              artists: q.artist ? [q.artist] : [],
              durationMs: 0,
            },
            contextFor(q.platform),
          );
        } catch {
          /* 忽略异常，降级到跨平台匹配 */
        }
      }

      let lyrics: string | null = null;
      let tlyrics: string | null = null;
      let rlyrics: string | null = null;

      if (typeof lrcPayload === 'string') {
        lyrics = lrcPayload;
      } else if (lrcPayload) {
        lyrics = lrcPayload.lyrics ?? null;
        tlyrics = lrcPayload.tlyrics ?? null;
        rlyrics = lrcPayload.rlyrics ?? null;
      }

      // 若当前平台已获取原歌词，但缺少翻译/音译，且有歌曲标题时，尝试通过跨平台检索（优先网易云）补齐翻译
      if (lyrics?.trim()) {
        if (!tlyrics?.trim() && q.title) {
          const queryStr = `${q.title} ${q.artist ?? ''}`.trim();
          for (const candidatePlatform of ['netease', 'qq'] as const) {
            if (candidatePlatform === q.platform) continue;
            const candidateProvider = tryGetProvider(candidatePlatform);
            if (!candidateProvider?.search || !candidateProvider.getLyrics) continue;
            try {
              const searchRes = await candidateProvider.search(
                { keyword: queryStr, platform: candidatePlatform, type: 'track', page: 1, pageSize: 3 },
                contextFor(candidatePlatform),
              );
              if (searchRes.tracks && searchRes.tracks.length > 0) {
                const matchedTrack = searchRes.tracks[0]!;
                const matchedLrcPayload = await candidateProvider.getLyrics(matchedTrack, contextFor(candidatePlatform));
                if (matchedLrcPayload && typeof matchedLrcPayload !== 'string') {
                  if (matchedLrcPayload.tlyrics?.trim()) {
                    tlyrics = matchedLrcPayload.tlyrics.trim();
                  }
                  if (!rlyrics?.trim() && matchedLrcPayload.rlyrics?.trim()) {
                    rlyrics = matchedLrcPayload.rlyrics.trim();
                  }
                  if (tlyrics) break;
                }
              }
            } catch {
              /* 忽略跨平台补齐异常 */
            }
          }
        }
        return { lyrics, tlyrics, rlyrics };
      }

      // 3. 跨平台兜底检索：利用网易云 / QQ 搜索歌名+歌手尝试补齐原歌词及翻译
      if (q.title) {
        const queryStr = `${q.title} ${q.artist ?? ''}`.trim();
        for (const candidatePlatform of ['netease', 'qq'] as const) {
          if (candidatePlatform === q.platform) continue;
          const candidateProvider = tryGetProvider(candidatePlatform);
          if (!candidateProvider?.search || !candidateProvider.getLyrics) continue;
          try {
            const searchRes = await candidateProvider.search(
              { keyword: queryStr, platform: candidatePlatform, type: 'track', page: 1, pageSize: 3 },
              contextFor(candidatePlatform),
            );
            if (searchRes.tracks && searchRes.tracks.length > 0) {
              const matchedTrack = searchRes.tracks[0]!;
              const matchedLrcPayload = await candidateProvider.getLyrics(matchedTrack, contextFor(candidatePlatform));
              if (typeof matchedLrcPayload === 'string') {
                if (matchedLrcPayload.trim()) return { lyrics: matchedLrcPayload, tlyrics: null, rlyrics: null };
              } else if (matchedLrcPayload?.lyrics?.trim()) {
                return {
                  lyrics: matchedLrcPayload.lyrics,
                  tlyrics: matchedLrcPayload.tlyrics ?? null,
                  rlyrics: matchedLrcPayload.rlyrics ?? null,
                };
              }
            }
          } catch {
            /* 尝试下一候选平台 */
          }
        }
      }

      return { lyrics: null, tlyrics: null, rlyrics: null };
    }),
  );
}
