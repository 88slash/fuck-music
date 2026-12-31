import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { PlatformId, SyncPlaylistRecord } from '@fm/shared';
import { PLATFORMS } from '@fm/shared';
import { handler, parse } from './helpers.js';
import { Errors } from '../core/errors.js';
import { getSyncSpaceStatus, pullPushSyncSpace } from '../features/sync.js';

const platformIds = Object.keys(PLATFORMS) as [PlatformId, ...PlatformId[]];

const trackSchema = z.object({
  id: z.string(),
  platform: z.enum(platformIds),
  title: z.string(),
  artists: z.array(z.string()).default([]),
  album: z.string().optional(),
  durationMs: z.number().optional(),
  cover: z.string().optional(),
  webUrl: z.string().optional(),
  vip: z.boolean().optional(),
  unavailable: z.boolean().optional(),
  extra: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});

const syncPlaylistSchema = z.object({
  id: z.string().min(1),
  platform: z.enum(platformIds),
  name: z.string().max(200),
  cover: z.string().optional(),
  creator: z.string().optional(),
  trackCount: z.number().optional(),
  description: z.string().optional(),
  webUrl: z.string().optional(),
  tracks: z.array(trackSchema).default([]),
  localKey: z.string().min(1),
  savedAt: z.number(),
  updatedAt: z.number(),
  sourceKind: z.enum(['url', 'text', 'file', 'manual']).default('manual'),
  sourceDetail: z.string().optional(),
  deletedAt: z.number().optional(),
  rev: z.number().optional(),
});

function readSyncKey(req: FastifyRequest): string {
  const header = req.headers['x-fm-sync-key'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  const q = req.query as Record<string, unknown> | undefined;
  if (q && typeof q.syncKey === 'string' && q.syncKey.trim()) return q.syncKey.trim();
  throw Errors.badRequest('缺少歌单同步码（X-FM-Sync-Key）', '请在设置中填写同步码后再同步。');
}

/** 多端歌单同步路由（与访问门禁完全解耦，按同步码独立隔离空间） */
export function registerSyncRoutes(app: FastifyInstance): void {
  app.get(
    '/api/sync/status',
    handler((req) => {
      const syncKey = readSyncKey(req);
      return getSyncSpaceStatus(syncKey);
    }),
  );

  app.post(
    '/api/sync/pull-push',
    handler((req) => {
      const syncKey = readSyncKey(req);
      const body = parse(
        z.object({
          sinceRev: z.number().int().min(0).default(0),
          playlists: z.array(syncPlaylistSchema).max(500).default([]),
        }),
        req.body ?? {},
      );

      return pullPushSyncSpace(syncKey, {
        sinceRev: body.sinceRev,
        playlists: body.playlists as SyncPlaylistRecord[],
      });
    }),
  );
}
