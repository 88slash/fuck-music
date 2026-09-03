import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PlatformId, Track } from '@fm/shared';
import { PLATFORMS, sanitizeFilename } from '@fm/shared';
import { handler, parse } from './helpers.js';
import { Errors } from '../core/errors.js';
import {
  exportPlaylist,
  fetchByRef,
  importFromFile,
  importFromInput,
  importFromText,
  type ExportFormat,
} from '../features/import.js';
import * as library from '../features/library.js';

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

/** 导入与本地歌单库 */
export function registerLibraryRoutes(app: FastifyInstance): void {
  /* ---------------------------------------------------------------- *
   * 导入
   * ---------------------------------------------------------------- */

  /**
   * 一键导入的总入口。
   * 链接、歌单 ID、一大段歌名文本都丢这里，服务端自己判断走哪条路。
   */
  app.post(
    '/api/import',
    handler(async (req) => {
      const body = parse(
        z.object({
          input: z.string().trim().min(1, '请输入链接或歌名文本'),
          platform: z.enum(platformIds).optional(),
          order: z.enum(['auto', 'artist-title', 'title-artist']).default('auto'),
          /** 导入后是否直接存进歌单库 */
          save: z.boolean().default(true),
        }),
        req.body,
      );

      const res = await importFromInput(body.input, {
        ...(body.platform ? { platform: body.platform } : {}),
        order: body.order,
      });

      const saved = body.save
        ? library.savePlaylist(res.playlist, {
            kind: res.source.kind === 'file' ? 'file' : res.source.kind,
            detail: res.source.detail,
          })
        : null;

      return {
        playlist: res.playlist,
        source: res.source,
        ...(res.skipped?.length ? { skipped: res.skipped } : {}),
        ...(saved ? { localKey: library.localKey(saved.platform, saved.id) } : {}),
      };
    }),
  );

  /**
   * 按「平台 + 类型 + ID」精确导入。
   * 搜索页点开一个歌单/专辑/歌手时用它 —— 那时候已经知道确切的资源引用了，
   * 没必要再拼一个链接让服务端反过来解析一遍。
   */
  app.post(
    '/api/import/ref',
    handler(async (req) => {
      const body = parse(
        z.object({
          platform: z.enum(platformIds),
          type: z.enum(['playlist', 'album', 'artist', 'track']),
          id: z.string().trim().min(1),
          save: z.boolean().default(false),
        }),
        req.body,
      );

      const playlist = await fetchByRef({ platform: body.platform, type: body.type, id: body.id });
      const saved = body.save
        ? library.savePlaylist(playlist, { kind: 'url', detail: `${body.platform}:${body.type}:${body.id}` })
        : null;

      return {
        playlist,
        ...(saved ? { localKey: library.localKey(saved.platform, saved.id) } : {}),
      };
    }),
  );

  /** 纯文本导入，前端「粘贴导入」面板用它，可以先预览再决定保存 */
  app.post(
    '/api/import/text',
    handler((req) => {
      const body = parse(
        z.object({
          text: z.string().min(1),
          order: z.enum(['auto', 'artist-title', 'title-artist']).default('auto'),
          name: z.string().trim().max(120).optional(),
          save: z.boolean().default(false),
        }),
        req.body,
      );

      const res = importFromText(body.text, body.order);
      if (body.name) res.playlist.name = body.name;

      const saved = body.save ? library.savePlaylist(res.playlist, { kind: 'text' }) : null;
      return {
        playlist: res.playlist,
        skipped: res.skipped ?? [],
        ...(saved ? { localKey: library.localKey(saved.platform, saved.id) } : {}),
      };
    }),
  );

  /**
   * 文件导入。
   * 走 JSON 而不是 multipart：文件都是几十 KB 的文本，
   * 前端用 FileReader 读成字符串直接 POST，省掉一个 multipart 依赖。
   */
  app.post(
    '/api/import/file',
    handler((req) => {
      const body = parse(
        z.object({
          filename: z.string().trim().min(1).max(255),
          content: z.string().min(1).max(8 * 1024 * 1024, '文件太大，请控制在 8MB 以内'),
          save: z.boolean().default(true),
        }),
        req.body,
      );

      const res = importFromFile(body.filename, body.content);
      const saved = body.save
        ? library.savePlaylist(res.playlist, { kind: 'file', detail: body.filename })
        : null;

      return {
        playlist: res.playlist,
        source: res.source,
        ...(res.skipped?.length ? { skipped: res.skipped } : {}),
        ...(saved ? { localKey: library.localKey(saved.platform, saved.id) } : {}),
      };
    }),
  );

  /** 刷新已保存的歌单：回源重新拉一遍，歌单在平台上更新过就能同步到 */
  app.post(
    '/api/library/playlists/:key/refresh',
    handler(async (req) => {
      const { key } = parse(z.object({ key: z.string().min(1) }), req.params);
      const existing = library.getPlaylist(key);

      if (existing.platform === 'local') {
        throw Errors.badRequest(
          '本地导入的歌单没有可回源的地址',
          '它是从文本或文件来的，重新导入一次即可。',
        );
      }

      const fresh = await fetchByRef({ platform: existing.platform, type: 'playlist', id: existing.id });
      const saved = library.savePlaylist(
        { ...fresh, name: existing.name },
        { kind: existing.sourceKind, ...(existing.sourceDetail ? { detail: existing.sourceDetail } : {}) },
      );
      return {
        playlist: saved,
        added: saved.tracks.length - existing.tracks.length,
      };
    }),
  );

  /* ---------------------------------------------------------------- *
   * 歌单库
   * ---------------------------------------------------------------- */

  app.get(
    '/api/library/playlists',
    handler(() => ({ playlists: library.listPlaylists() })),
  );

  app.get(
    '/api/library/playlists/:key',
    handler((req) => {
      const { key } = parse(z.object({ key: z.string().min(1) }), req.params);
      return library.getPlaylist(key);
    }),
  );

  app.post(
    '/api/library/playlists',
    handler((req) => {
      const body = parse(
        z.object({
          name: z.string().trim().min(1).max(120),
          tracks: z.array(trackSchema).default([]),
        }),
        req.body,
      );
      const saved = library.createLocalPlaylist(body.name, body.tracks as Track[]);
      return { playlist: saved, localKey: library.localKey(saved.platform, saved.id) };
    }),
  );

  app.patch(
    '/api/library/playlists/:key',
    handler((req) => {
      const { key } = parse(z.object({ key: z.string().min(1) }), req.params);
      const body = parse(z.object({ name: z.string().trim().min(1).max(120) }), req.body);
      return library.renamePlaylist(key, body.name);
    }),
  );

  app.delete(
    '/api/library/playlists/:key',
    handler((req) => {
      const { key } = parse(z.object({ key: z.string().min(1) }), req.params);
      const removed = library.deletePlaylist(key);
      if (!removed) throw Errors.notFound(`歌单 ${key} 不存在`);
      return { removed: true };
    }),
  );

  /** 往歌单里加歌，搜索结果页的「加入歌单」用它 */
  app.post(
    '/api/library/playlists/:key/tracks',
    handler((req) => {
      const { key } = parse(z.object({ key: z.string().min(1) }), req.params);
      const body = parse(z.object({ tracks: z.array(trackSchema).min(1) }), req.body);
      const before = library.getPlaylist(key).tracks.length;
      const updated = library.appendTracks(key, body.tracks as Track[]);
      return { playlist: updated, added: updated.tracks.length - before };
    }),
  );

  app.delete(
    '/api/library/playlists/:key/tracks',
    handler((req) => {
      const { key } = parse(z.object({ key: z.string().min(1) }), req.params);
      const body = parse(z.object({ trackKeys: z.array(z.string()).min(1) }), req.body);
      return library.removeTracks(key, body.trackKeys);
    }),
  );

  /** 导出。浏览器直接当文件下载，所以这里手写响应头而不是走统一包装 */
  app.get(
    '/api/library/playlists/:key/export',
    handler(async (req, reply) => {
      const { key } = parse(z.object({ key: z.string().min(1) }), req.params);
      const { format } = parse(
        z.object({ format: z.enum(['json', 'csv', 'm3u', 'txt']).default('json') }),
        req.query,
      );

      const playlist = library.getPlaylist(key);
      const { body, contentType, ext } = exportPlaylist(playlist, format as ExportFormat);
      const filename = `${sanitizeFilename(playlist.name)}.${ext}`;

      await reply
        .header('content-type', contentType)
        // filename* 用 RFC 5987 编码，中文歌单名才不会在下载时变成乱码
        .header(
          'content-disposition',
          `attachment; filename="playlist.${ext}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        )
        .send(body);
    }),
  );
}
