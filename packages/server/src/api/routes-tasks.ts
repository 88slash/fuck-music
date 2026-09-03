import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PlatformId, Quality, Track } from '@fm/shared';
import { PLATFORMS, QUALITY_ORDER } from '@fm/shared';
import { handler, parse } from './helpers.js';
import { Errors } from '../core/errors.js';
import { taskBus } from '../tasks/bus.js';
import * as tasks from '../tasks/manager.js';
import { enqueueDownloads } from '../download/service.js';
import { enqueueConversions, probeFiles, scanAudioFiles } from '../audio/service.js';
import { deleteProfile, describeProfile, listProfiles, saveProfile } from '../audio/profiles.js';
import { resolveAudio } from '../features/resolve.js';
import * as library from '../features/library.js';
import { getSettings } from '../core/settings.js';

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

export function registerTaskRoutes(app: FastifyInstance): void {
  /* ---------------------------------------------------------------- *
   * 下载
   * ---------------------------------------------------------------- */

  /** 直接给一批曲目下载 */
  app.post(
    '/api/download',
    handler((req) => {
      const body = parse(
        z.object({
          tracks: z.array(trackSchema).min(1, '至少选一首歌').max(2000),
          name: z.string().trim().max(200).optional(),
          playlistName: z.string().trim().max(200).optional(),
          quality: z.enum(QUALITY_ORDER as [Quality, ...Quality[]]).optional(),
          crossPlatform: z.boolean().optional(),
          autoConvertProfileId: z.string().nullable().optional(),
        }),
        req.body,
      );

      return enqueueDownloads(body.tracks as Track[], {
        ...(body.name ? { name: body.name } : {}),
        ...(body.playlistName ? { playlistName: body.playlistName } : {}),
        ...(body.quality ? { quality: body.quality } : {}),
        ...(body.crossPlatform !== undefined ? { crossPlatform: body.crossPlatform } : {}),
        ...(body.autoConvertProfileId !== undefined
          ? { autoConvertProfileId: body.autoConvertProfileId }
          : {}),
      });
    }),
  );

  /** 下载整个已保存的歌单，这是「导入后一键下载」的落点 */
  app.post(
    '/api/download/playlist/:key',
    handler((req) => {
      const { key } = parse(z.object({ key: z.string().min(1) }), req.params);
      const body = parse(
        z.object({
          quality: z.enum(QUALITY_ORDER as [Quality, ...Quality[]]).optional(),
          crossPlatform: z.boolean().optional(),
          autoConvertProfileId: z.string().nullable().optional(),
          /** 只下其中一部分，传曲目 key（platform:id） */
          trackKeys: z.array(z.string()).optional(),
          /** 跳过平台已标记为无版权的 */
          skipUnavailable: z.boolean().default(false),
        }),
        req.body ?? {},
      );

      const playlist = library.getPlaylist(key);
      let selected = playlist.tracks;

      if (body.trackKeys?.length) {
        const want = new Set(body.trackKeys);
        selected = selected.filter((t) => want.has(`${t.platform}:${t.id}`));
      }
      if (body.skipUnavailable) {
        selected = selected.filter((t) => !t.unavailable);
      }
      if (!selected.length) {
        throw Errors.badRequest(
          '筛选后没有可下载的歌曲',
          body.skipUnavailable ? '试着关掉「跳过无版权」再来一次。' : undefined,
        );
      }

      return enqueueDownloads(selected, {
        name: `${playlist.name}（${selected.length} 首）`,
        playlistName: playlist.name,
        ...(body.quality ? { quality: body.quality } : {}),
        ...(body.crossPlatform !== undefined ? { crossPlatform: body.crossPlatform } : {}),
        ...(body.autoConvertProfileId !== undefined
          ? { autoConvertProfileId: body.autoConvertProfileId }
          : {}),
      });
    }),
  );

  /**
   * 只试解析、不下载。
   * 用户对某首歌下不下来有疑问时点这个，能看到完整的尝试路径。
   */
  app.post(
    '/api/resolve/preview',
    handler(async (req) => {
      const body = parse(
        z.object({
          track: trackSchema,
          quality: z.enum(QUALITY_ORDER as [Quality, ...Quality[]]).optional(),
          crossPlatform: z.boolean().optional(),
        }),
        req.body,
      );

      const quality = body.quality ?? getSettings().preferredQuality;
      const { source, trail } = await resolveAudio(body.track as Track, quality, {
        ...(body.crossPlatform !== undefined ? { crossPlatform: body.crossPlatform } : {}),
      });

      return {
        found: Boolean(source),
        trail,
        ...(source
          ? {
              source: {
                quality: source.quality,
                format: source.format,
                resolvedBy: source.resolvedBy,
                ...(source.size ? { size: source.size } : {}),
                ...(source.matchedFrom ? { matchedFrom: source.matchedFrom } : {}),
                // 地址本身不回给前端：它带时效签名，回传没有意义还容易被误当成永久链接
                urlHost: safeHost(source.url),
              },
            }
          : {}),
      };
    }),
  );

  /* ---------------------------------------------------------------- *
   * 转码
   * ---------------------------------------------------------------- */

  app.get(
    '/api/convert/profiles',
    handler(() => ({
      profiles: listProfiles().map((p) => ({ ...p, summary: describeProfile(p) })),
    })),
  );

  app.post(
    '/api/convert/profiles',
    handler((req) => {
      const body = parse(
        z.object({
          id: z.string().optional(),
          name: z.string().trim().min(1).max(60),
          description: z.string().trim().max(300).optional(),
          format: z.enum(['mp3', 'aac', 'm4a', 'flac', 'wav', 'ogg', 'opus']),
          bitrateKbps: z.number().int().min(32).max(512).optional(),
          vbrQuality: z.number().int().min(0).max(9).optional(),
          sampleRate: z.number().int().optional(),
          channels: z.union([z.literal(1), z.literal(2)]).optional(),
          normalize: z.enum(['loudnorm', 'peak', 'off']).default('off'),
          id3Version: z.enum(['3', '4']).optional(),
          legacyFilenameSafe: z.boolean().default(false),
          embedCover: z.boolean().default(true),
        }),
        req.body,
      );
      const saved = saveProfile(body);
      return { profile: { ...saved, summary: describeProfile(saved) } };
    }),
  );

  app.delete(
    '/api/convert/profiles/:id',
    handler((req) => {
      const { id } = parse(z.object({ id: z.string().min(1) }), req.params);
      const removed = deleteProfile(id);
      if (!removed) throw Errors.notFound(`预设 ${id} 不存在`);
      return { removed: true };
    }),
  );

  /** 批量转码 */
  app.post(
    '/api/convert',
    handler((req) => {
      const body = parse(
        z.object({
          files: z.array(z.string().min(1)).min(1, '至少选一个文件').max(3000),
          profileId: z.string().min(1),
          outDir: z.string().trim().optional(),
          name: z.string().trim().max(200).optional(),
          onExisting: z.enum(['skip', 'overwrite', 'rename']).optional(),
          deleteSource: z.boolean().default(false),
        }),
        req.body,
      );

      return enqueueConversions(body.files, {
        profileId: body.profileId,
        ...(body.outDir ? { outDir: body.outDir } : {}),
        ...(body.name ? { name: body.name } : {}),
        ...(body.onExisting ? { onExisting: body.onExisting } : {}),
        deleteSource: body.deleteSource,
      });
    }),
  );

  /** 把已完成的下载任务产物一键送去转码 */
  app.post(
    '/api/convert/from-tasks',
    handler((req) => {
      const body = parse(
        z.object({
          profileId: z.string().min(1),
          /** 限定某个下载批次，不传则取所有已完成的下载 */
          batchId: z.string().optional(),
          outDir: z.string().trim().optional(),
        }),
        req.body,
      );

      const done = tasks
        .listTasks({ kind: 'download', ...(body.batchId ? { batchId: body.batchId } : {}) })
        .filter((t) => t.status === 'done' && t.outputPath);

      if (!done.length) {
        throw Errors.badRequest(
          '没有已完成的下载可以转',
          '先下载几首歌，或者去「转换」页扫描本地目录选文件。',
        );
      }

      return enqueueConversions(
        done.map((t) => t.outputPath!),
        {
          profileId: body.profileId,
          ...(body.outDir ? { outDir: body.outDir } : {}),
          name: `转码刚下载的 ${done.length} 首`,
        },
      );
    }),
  );

  /** 扫描本地目录，给「批量转格式」挑文件用 */
  app.post(
    '/api/convert/scan',
    handler((req) => {
      const body = parse(
        z.object({
          dir: z.string().trim().min(1),
          depth: z.number().int().min(0).max(6).default(2),
          limit: z.number().int().min(1).max(5000).default(2000),
        }),
        req.body,
      );
      return scanAudioFiles(body);
    }),
  );

  /** 按需补规格信息，前端只对当前可见的那一屏调用 */
  app.post(
    '/api/convert/probe',
    handler(async (req) => {
      const body = parse(z.object({ files: z.array(z.string()).min(1).max(200) }), req.body);
      return { info: await probeFiles(body.files) };
    }),
  );

  /* ---------------------------------------------------------------- *
   * 任务查询与控制
   * ---------------------------------------------------------------- */

  app.get(
    '/api/tasks',
    handler((req) => {
      const q = parse(
        z.object({
          kind: z.enum(['download', 'convert']).optional(),
          batchId: z.string().optional(),
        }),
        req.query,
      );
      return {
        tasks: tasks.listTasks(q),
        batches: tasks.listBatches(),
        queues: {
          download: { running: tasks.downloadQueue.runningCount, pending: tasks.downloadQueue.pendingCount },
          convert: { running: tasks.convertQueue.runningCount, pending: tasks.convertQueue.pendingCount },
        },
      };
    }),
  );

  /**
   * SSE 事件流。
   * 连上先推一份全量快照，之后只推增量，这样刷新页面不会丢状态。
   */
  app.get('/api/tasks/stream', (req, reply) => {
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      // 关掉 nginx 之类的反代缓冲，否则事件会攒着一起发
      'x-accel-buffering': 'no',
    });

    const send = (data: unknown): void => {
      if (reply.raw.writableEnded) return;
      reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    const snap = tasks.snapshot();
    send({ type: 'snapshot', tasks: snap.tasks, batches: snap.batches });

    const unsubscribe = taskBus.subscribe(send);

    // 心跳：有些代理会掐掉空闲连接，25 秒一个注释帧保活
    const heartbeat = setInterval(() => {
      if (reply.raw.writableEnded) return;
      reply.raw.write(': ping\n\n');
    }, 25_000);

    const cleanup = (): void => {
      clearInterval(heartbeat);
      unsubscribe();
    };
    req.raw.on('close', cleanup);
    req.raw.on('error', cleanup);
  });

  app.post(
    '/api/tasks/:id/cancel',
    handler((req) => {
      const { id } = parse(z.object({ id: z.string().min(1) }), req.params);
      const canceled = tasks.cancelTask(id);
      if (!canceled) throw Errors.badRequest('这个任务已经结束了，取消不了');
      return { canceled: true };
    }),
  );

  app.post(
    '/api/batches/:id/cancel',
    handler((req) => {
      const { id } = parse(z.object({ id: z.string().min(1) }), req.params);
      return { canceled: tasks.cancelBatch(id) };
    }),
  );

  app.post(
    '/api/tasks/cancel-all',
    handler((req) => {
      const body = parse(z.object({ kind: z.enum(['download', 'convert']).optional() }), req.body ?? {});
      return { canceled: tasks.cancelAll(body.kind) };
    }),
  );

  app.post(
    '/api/tasks/clear-finished',
    handler((req) => {
      const body = parse(z.object({ kind: z.enum(['download', 'convert']).optional() }), req.body ?? {});
      return { cleared: tasks.clearFinished(body.kind) };
    }),
  );

  /** 失败任务一键重试：把原曲目重新入队 */
  app.post(
    '/api/tasks/retry-failed',
    handler((req) => {
      const body = parse(z.object({ batchId: z.string().optional() }), req.body ?? {});
      const failed = tasks
        .listTasks({ kind: 'download', ...(body.batchId ? { batchId: body.batchId } : {}) })
        .filter((t) => t.status === 'failed' && t.track);

      if (!failed.length) throw Errors.badRequest('没有失败的下载任务');

      return enqueueDownloads(
        failed.map((t) => t.track!),
        { name: `重试 ${failed.length} 首失败的下载` },
      );
    }),
  );
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '未知';
  }
}
