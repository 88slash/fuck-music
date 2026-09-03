import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PlatformId, SearchType } from '@fm/shared';
import { BUILTIN_PROFILES, PLATFORMS, PLATFORM_ORDER } from '@fm/shared';
import { handler, parse } from './helpers.js';
import { Errors } from '../core/errors.js';
import { contextFor, getProvider, parseAnyUrl } from '../providers/index.js';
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

  /** 歌词，前端点开单曲详情时按需拉 */
  app.get(
    '/api/lyrics',
    handler(async (req) => {
      const q = parse(
        z.object({ platform: z.enum(platformIds), id: z.string().min(1), title: z.string().optional() }),
        req.query,
      );
      const provider = getProvider(q.platform);
      if (!provider.getLyrics) {
        throw Errors.unsupported(`${PLATFORMS[q.platform].name} 没有歌词接口`);
      }
      const lrc = await provider.getLyrics(
        {
          id: q.id,
          platform: q.platform,
          title: q.title ?? '',
          artists: [],
          durationMs: 0,
        },
        contextFor(q.platform),
      );
      return { lyrics: lrc };
    }),
  );
}
