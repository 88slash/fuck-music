import { createReadStream, existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { extname, resolve, basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { nanoid } from 'nanoid';
import { fetch as undiciFetch } from 'undici';
import { z } from 'zod';
import type { PreparedDownloadInfo, Quality, Track } from '@fm/shared';
import { QUALITY_ORDER, renderFilename, sanitizeFilename } from '@fm/shared';
import { handler, parse } from './helpers.js';
import { Errors } from '../core/errors.js';
import { getSettings } from '../core/settings.js';
import { DATA_DIR, DEFAULT_CONVERT_DIR, DEFAULT_DOWNLOAD_DIR, PREPARED_DIR } from '../core/paths.js';
import { resolveAudio, resolveWithDowngrade } from '../features/resolve.js';
import { guessExtension, DESKTOP_UA, getDispatcher } from '../core/http.js';
import { log } from '../core/logger.js';
import { writeTags } from '../download/tagger.js';
import { downloadFile, downloadBuffer } from '../download/downloader.js';
import { fetchExtras } from '../download/service.js';
import { getProfile } from '../audio/profiles.js';
import { convertFile } from '../audio/transcode.js';
import { verifyDownloadedAudio } from '../audio/verify.js';

const logger = log.child('player');

// 服务端热解析 LRU 缓存（12 分钟有效，上限 800 首）+ 同曲并发去重：
// 重播/多端同曲/预加载撞车直接 <1ms 返回，无需反复打上游音源插件！
const RESOLVE_CACHE_TTL_MS = 12 * 60 * 1000;
const RESOLVE_CACHE_MAX = 800;
interface CachedResolvePayload {
  at: number;
  data: {
    found: true;
    trail: string[];
    source: {
      url: string;
      quality: Quality;
      format: string;
      resolvedBy: string;
      matchedFrom?: unknown;
      headers?: Record<string, string>;
      directPlayable: boolean;
    };
    streamUrl: string;
  };
}
const resolveCache = new Map<string, CachedResolvePayload>();
const inFlightResolve = new Map<string, Promise<CachedResolvePayload['data']>>();

function isDirectPlayableUrl(url: string, headers?: Record<string, string>): boolean {
  if (headers && Object.keys(headers).length > 0) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    // B站、YouTube 等严格校验 Referer/Cookie 的域名继续走服务端高速反代
    if (
      host.includes('bilivideo') ||
      host.includes('bilibili') ||
      host.includes('googlevideo') ||
      host.includes('akamaized')
    ) {
      return false;
    }
    return url.startsWith('https://') || url.startsWith('http://');
  } catch {
    return false;
  }
}

const trackSchema = z.object({
  id: z.string().min(1),
  platform: z.string().min(1),
  title: z.string().min(1),
  artists: z.array(z.string()).default([]),
  album: z.string().optional(),
  durationMs: z.number().optional(),
  cover: z.string().optional(),
  webUrl: z.string().optional(),
  vip: z.boolean().optional(),
  unavailable: z.boolean().optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

const MIME_BY_EXT: Record<string, string> = {
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  webm: 'audio/webm',
};

function getAudioMime(urlOrPath: string, fallbackFormat?: string): string {
  const ext = (fallbackFormat || guessExtension(urlOrPath) || extname(urlOrPath).replace('.', '')).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'audio/mpeg';
}

export function registerPlayerRoutes(app: FastifyInstance): void {
  /**
   * 1. 音轨播放解析：
   * 接收 Track，调用四层 resolveAudio，返回可播放直链与代理播放流地址
   */
  app.post(
    '/api/player/resolve',
    handler(async (req) => {
      const body = parse(
        z.object({
          track: trackSchema,
          quality: z.enum(QUALITY_ORDER as [Quality, ...Quality[]]).optional(),
        }),
        req.body,
      );

      const quality = body.quality ?? getSettings().preferredQuality;
      const cacheKey = `${body.track.platform}:${body.track.id}:${quality}`;

      const cached = resolveCache.get(cacheKey);
      if (cached && Date.now() - cached.at < RESOLVE_CACHE_TTL_MS) {
        // LRU 续期
        resolveCache.delete(cacheKey);
        resolveCache.set(cacheKey, cached);
        return cached.data;
      }

      const pending = inFlightResolve.get(cacheKey);
      if (pending) return pending;

      const task = (async () => {
        const { source, trail } = await resolveAudio(body.track as Track, quality, {
          crossPlatform: true,
          usePlugins: true,
        });

        if (!source?.url) {
          throw Errors.notFound('未能解析到可用音频流', trail[trail.length - 1] ?? '所有音源途径均未给出播放地址');
        }

        const streamUrl = `/api/player/stream?url=${encodeURIComponent(source.url)}${
          source.headers && Object.keys(source.headers).length
            ? `&headers=${encodeURIComponent(JSON.stringify(source.headers))}`
            : ''
        }&format=${encodeURIComponent(source.format)}`;

        const payload: CachedResolvePayload['data'] = {
          found: true,
          trail,
          source: {
            url: source.url,
            quality: source.quality,
            format: source.format,
            resolvedBy: source.resolvedBy,
            matchedFrom: source.matchedFrom,
            headers: source.headers,
            directPlayable: isDirectPlayableUrl(source.url, source.headers),
          },
          streamUrl,
        };

        resolveCache.delete(cacheKey);
        resolveCache.set(cacheKey, { at: Date.now(), data: payload });
        if (resolveCache.size > RESOLVE_CACHE_MAX) {
          const oldestKey = resolveCache.keys().next().value;
          if (oldestKey) resolveCache.delete(oldestKey);
        }
        return payload;
      })();

      inFlightResolve.set(cacheKey, task);
      try {
        return await task;
      } finally {
        inFlightResolve.delete(cacheKey);
      }
    }),
  );

  /**
   * 2. 远端音频流反代服务（复用全局 HTTP/1.1 Keep-Alive 连接池，支持 HEAD 探测与 HTTP Range 206 极速拖拽）：
   * 抹平 Referer/User-Agent 防盗链和 CORS 限制
   */
  const streamHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const q = parse(
      z.object({
        url: z.string().url('必须是合法的 URL'),
        headers: z.string().optional(),
        format: z.string().optional(),
        download: z.string().optional(),
        filename: z.string().optional(),
      }),
      req.query,
    );

    let customHeaders: Record<string, string> = {};
    if (q.headers) {
      try {
        customHeaders = JSON.parse(q.headers);
      } catch {
        // 忽略畸形 headers
      }
    }

    const targetUrl = q.url;
    const fetchHeaders: Record<string, string> = {
      'user-agent': DESKTOP_UA,
      accept: '*/*',
      ...customHeaders,
    };

    // 智能补充平台常见防盗链 Referer
    if (!fetchHeaders['referer']) {
      if (targetUrl.includes('qq.com')) fetchHeaders['referer'] = 'https://y.qq.com/';
      else if (targetUrl.includes('163.com') || targetUrl.includes('126.net')) fetchHeaders['referer'] = 'https://music.163.com/';
      else if (targetUrl.includes('kugou.com')) fetchHeaders['referer'] = 'https://www.kugou.com/';
      else if (targetUrl.includes('kuwo.cn')) fetchHeaders['referer'] = 'https://www.kuwo.cn/';
      else if (targetUrl.includes('bilibili.com') || targetUrl.includes('bilivideo.com')) fetchHeaders['referer'] = 'https://www.bilibili.com/';
    }

    // 透传客户端的 Range 请求头
    const clientRange = req.headers.range;
    if (clientRange) {
      fetchHeaders['range'] = clientRange;
    }

    const isHead = req.method === 'HEAD';

    try {
      const upstream = await undiciFetch(targetUrl, {
        method: isHead ? 'HEAD' : 'GET',
        headers: fetchHeaders,
        redirect: 'follow',
        dispatcher: getDispatcher(),
      } as Parameters<typeof undiciFetch>[1]);

      const status = upstream.status;
      if (status >= 400 && status !== 416) {
        logger.warn(`音频上游响应异常 HTTP ${status}: ${targetUrl}`);
      }

      const mimeType = getAudioMime(targetUrl, q.format);
      reply.status(status === 416 ? 416 : status >= 200 && status < 300 ? status : 200);

      // 设置音频流基础响应头
      reply.header('content-type', mimeType);
      reply.header('accept-ranges', 'bytes');
      reply.header('cache-control', 'public, max-age=3600');

      if (q.download) {
        const dlName = q.filename || `music.${q.format || 'mp3'}`;
        reply.header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(dlName)}`);
      }

      const cl = upstream.headers.get('content-length');
      if (cl) reply.header('content-length', cl);

      const cr = upstream.headers.get('content-range');
      if (cr) reply.header('content-range', cr);

      if (status >= 200 && status < 300) {
        const etag = upstream.headers.get('etag');
        if (etag) reply.header('etag', etag);

        const lastModified = upstream.headers.get('last-modified');
        if (lastModified) reply.header('last-modified', lastModified);
      }

      if (isHead || !upstream.body) {
        return reply.send();
      }

      return reply.send(upstream.body as any);
    } catch (err) {
      logger.error('代理音频流失败:', err);
      return reply.status(502).send({
        ok: false,
        error: { code: 'STREAM_FAILED', message: `音频流获取失败：${(err as Error).message}` },
      });
    }
  };

  // Fastify 默认自动为 GET 路由暴露 HEAD，streamHandler 内已对 HEAD 免拉取 body
  app.get('/api/player/stream', streamHandler);

  /**
   * 3. 本地已下载音频文件流：
   * 支持已完成任务或者本地歌单中的本地文件直接播放或下载到浏览器
   */
  app.get('/api/player/file', async (req: FastifyRequest, reply: FastifyReply) => {
    const q = parse(
      z.object({
        path: z.string().min(1, '路径不能为空'),
        download: z.string().optional(),
      }),
      req.query,
    );

    const filePath = resolve(q.path);
    if (!existsSync(filePath)) {
      return reply.status(404).send({
        ok: false,
        error: { code: 'FILE_NOT_FOUND', message: '本地音频文件不存在或已被移动' },
      });
    }

    // 安全检查：限制必须在允许的数据目录中
    const settings = getSettings();
    const allowedRoots = [
      resolve(settings.downloadDir),
      resolve(settings.convertDir),
      resolve(DEFAULT_DOWNLOAD_DIR),
      resolve(DEFAULT_CONVERT_DIR),
      resolve(DATA_DIR),
    ];

    const isSafe = allowedRoots.some((root) => filePath.startsWith(root));
    if (!isSafe) {
      // 若用户指定了自定义目录，也校验其扩展名是否为音频
      const ext = extname(filePath).toLowerCase();
      const validAudioExts = ['.mp3', '.flac', '.m4a', '.wav', '.aac', '.ogg', '.webm', '.ape'];
      if (!validAudioExts.includes(ext)) {
        return reply.status(403).send({
          ok: false,
          error: { code: 'FORBIDDEN', message: '禁止访问非音频格式文件' },
        });
      }
    }

    const stat = statSync(filePath);
    const fileSize = stat.size;
    const range = req.headers.range;
    const mimeType = getAudioMime(filePath);

    if (q.download) {
      const filename = basename(filePath);
      reply.header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    }

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0]!, 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

      if (start >= fileSize || end >= fileSize) {
        return reply
          .status(416)
          .header('content-range', `bytes */${fileSize}`)
          .send();
      }

      const chunkSize = end - start + 1;
      const stream = createReadStream(filePath, { start, end });

      return reply
        .status(206)
        .header('content-range', `bytes ${start}-${end}/${fileSize}`)
        .header('accept-ranges', 'bytes')
        .header('content-length', chunkSize)
        .header('content-type', mimeType)
        .send(stream);
    } else {
      const stream = createReadStream(filePath);
      return reply
        .status(200)
        .header('content-length', fileSize)
        .header('content-type', mimeType)
        .header('accept-ranges', 'bytes')
        .send(stream);
    }
  });

  /**
   * 4. 客户端专用下载接口（带内嵌封面、歌词与元数据标签，支持自动转码）：
   * 自动解析音源、下载音频，并发获取高清封面与歌词，写入 ID3/元数据标签（若有自动转码要求则先转码），流式传输
   */
  app.post('/api/player/download-file', async (req: FastifyRequest, reply: FastifyReply) => {
    const body = parse(
      z.object({
        track: trackSchema,
        quality: z.enum(QUALITY_ORDER as [Quality, ...Quality[]]).optional(),
        autoConvertProfileId: z.string().nullable().optional(),
        writeTags: z.boolean().optional(),
        verifyIntegrity: z.boolean().optional(),
      }),
      req.body,
    );

    const quality = body.quality ?? getSettings().preferredQuality;
    const { source } = await resolveWithDowngrade(body.track as Track, quality, {
      crossPlatform: true,
      usePlugins: true,
    });

    if (!source?.url) {
      throw Errors.notFound('未能解析到可用音频流');
    }

    const ext = (source.format || 'mp3').toLowerCase().replace(/^\./, '');
    const tempFile = join(tmpdir(), `fm_dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`);
    let finalFile = tempFile;
    let finalExt = ext;

    try {
      const abortCtrl = new AbortController();
      req.raw.on('close', () => abortCtrl.abort());

      // 并发执行：1. 下载音频到临时文件；2. 拉取封面与歌词
      const coverUrl = (body.track as Track).cover ?? (source as any).sourceTrack?.cover;
      const [downloadRes, extras] = await Promise.all([
        downloadFile({
          url: source.url,
          dest: tempFile,
          headers: source.headers,
          signal: abortCtrl.signal,
        }),
        fetchExtras(body.track as Track, (source as any).sourceTrack ?? (body.track as Track), abortCtrl.signal),
      ]);

      // 写入封面及 ID3/元数据标签
      if (body.writeTags !== false) {
        try {
          await writeTags(tempFile, {
            track: body.track as Track,
            cover: extras.cover,
            lyrics: extras.lyrics,
            embedCover: true,
          });
        } catch (tagErr) {
          logger.warn('写入标签/封面失败，降级返回原音频', tagErr);
        }
      }

      // 如果需要自动转码
      const convertProfileId = body.autoConvertProfileId ?? getSettings().autoConvertProfileId;
      if (convertProfileId) {
        try {
          const profile = getProfile(convertProfileId);
          const converted = await convertFile({
            input: tempFile,
            outDir: tmpdir(),
            profile,
            signal: abortCtrl.signal,
          });
          if (converted.output && existsSync(converted.output)) {
            finalFile = converted.output;
            finalExt = profile.format === 'aac' ? 'aac' : profile.format;
          }
        } catch (convErr) {
          logger.warn('自动转码执行异常，降级返回原音频', convErr);
        }
      }

      const stat = statSync(finalFile);
      const mimeType = getAudioMime(finalFile, finalExt);

      reply.header('content-type', mimeType);
      reply.header('content-length', stat.size);
      reply.header('x-audio-format', finalExt);
      if (extras.lyrics) {
        reply.header('x-audio-lyrics', encodeURIComponent(extras.lyrics));
      }
      if (coverUrl) {
        reply.header('x-audio-cover-url', encodeURIComponent(coverUrl));
      }
      reply.header('cache-control', 'no-store');

      const stream = createReadStream(finalFile);
      let cleaned = false;
      const cleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        try {
          if (existsSync(tempFile)) unlinkSync(tempFile);
          if (finalFile !== tempFile && existsSync(finalFile)) unlinkSync(finalFile);
        } catch {}
      };

      stream.on('close', cleanup);
      stream.on('error', cleanup);
      reply.raw.on('finish', cleanup);
      reply.raw.on('close', cleanup);

      return reply.send(stream);
    } catch (err: any) {
      try {
        if (existsSync(tempFile)) unlinkSync(tempFile);
        if (finalFile !== tempFile && existsSync(finalFile)) unlinkSync(finalFile);
      } catch {}
      throw err;
    }
  });

  /**
   * 5. 封面图片反代下载（避免图片源 CORS / 防盗链影响客户端保存独立封面）
   */
  app.get('/api/player/cover-proxy', async (req: FastifyRequest, reply: FastifyReply) => {
    const q = parse(z.object({ url: z.string().url() }), req.query);
    const buf = await downloadBuffer(q.url);
    if (!buf) {
      throw Errors.notFound('未能下载到封面图片');
    }
    reply.header('content-type', 'image/jpeg');
    reply.header('cache-control', 'public, max-age=86400');
    return reply.send(buf);
  });

  /**
   * 6. 两步式下载第 1 步（专供原生移动端 / 桌面端流式下载）：
   * 服务端完成音源解析、试听片段拦截、写封面与 ID3/容器标签、按需转码，
   * 落盘至临时目录并返回支持 HTTP Range 断点续传的 GET 下载地址。
   */
  app.post(
    '/api/player/prepare-download',
    handler(async (req): Promise<PreparedDownloadInfo> => {
      sweepExpiredPrepared();

      const body = parse(
        z.object({
          track: trackSchema,
          quality: z.enum(QUALITY_ORDER as [Quality, ...Quality[]]).optional(),
          crossPlatform: z.boolean().optional(),
          autoConvertProfileId: z.string().nullable().optional(),
          writeTags: z.boolean().optional(),
          verifyIntegrity: z.boolean().optional(),
          filenameTemplate: z.string().max(200).optional(),
          index: z.number().int().min(1).optional(),
          playlistName: z.string().max(200).optional(),
        }),
        req.body,
      );

      const settings = getSettings();
      const track = body.track as Track;
      const quality = body.quality ?? settings.preferredQuality;
      const crossPlatform = body.crossPlatform !== false;
      const shouldVerify = body.verifyIntegrity ?? settings.verifyIntegrity;
      const shouldWriteTags = body.writeTags ?? settings.writeTags;
      const convertProfileId =
        body.autoConvertProfileId !== undefined ? body.autoConvertProfileId : settings.autoConvertProfileId;

      const abortCtrl = new AbortController();
      req.raw.on('close', () => {
        if (!req.raw.complete) abortCtrl.abort();
      });

      mkdirSync(PREPARED_DIR, { recursive: true });

      const excludeResolvers: string[] = [];
      const excludePlatforms: Track['platform'][] = [];
      let rawFile = '';
      let chosenSource: Awaited<ReturnType<typeof resolveWithDowngrade>>['source'] = null;
      let lastTrail: string[] = [];

      // 最多尝试 3 轮：若命中试听片段则删掉并排除该音源重找完整版
      for (let round = 0; round < 3; round += 1) {
        const outcome = await resolveWithDowngrade(track, quality, {
          crossPlatform,
          usePlugins: true,
          excludeResolvers,
          excludePlatforms,
          signal: abortCtrl.signal,
        });
        lastTrail = outcome.trail;
        if (!outcome.source?.url) {
          throw Errors.noAudioSource(outcome.trail[outcome.trail.length - 1] ?? '未能解析到可用音频流');
        }

        const ext = (outcome.source.format || 'mp3').toLowerCase().replace(/^\./, '') || 'mp3';
        const candidateFile = join(PREPARED_DIR, `raw_${Date.now()}_${nanoid(8)}.${ext}`);
        try {
          await downloadFile({
            url: outcome.source.url,
            dest: candidateFile,
            headers: outcome.source.headers,
            signal: abortCtrl.signal,
          });
        } catch (err) {
          safeUnlink(candidateFile);
          throw err;
        }

        if (shouldVerify) {
          const expectedMs =
            track.durationMs ??
            (outcome.source.duration ? outcome.source.duration * 1000 : undefined) ??
            outcome.source.sourceTrack.durationMs;
          const check = await verifyDownloadedAudio(candidateFile, expectedMs);
          if (!check.ok && check.isPreview) {
            safeUnlink(candidateFile);
            excludeResolvers.push(outcome.source.resolvedBy);
            if (outcome.source.matchedFrom?.platform) {
              excludePlatforms.push(outcome.source.matchedFrom.platform);
            }
            logger.warn(`预下载拦截试听片段 (${outcome.source.resolvedBy}): ${check.reason}`);
            continue;
          }
        }

        rawFile = candidateFile;
        chosenSource = outcome.source;
        break;
      }

      if (!chosenSource || !rawFile) {
        throw Errors.noAudioSource(
          lastTrail[lastTrail.length - 1] ?? '所有可用音源均返回试听片段，未获取到完整音频',
        );
      }

      let finalFile = rawFile;
      let finalExt = (chosenSource.format || 'mp3').toLowerCase().replace(/^\./, '') || 'mp3';

      try {
        const extras = await fetchExtras(track, chosenSource.sourceTrack, abortCtrl.signal);
        const coverUrl = track.cover ?? chosenSource.sourceTrack.cover ?? null;

        if (shouldWriteTags) {
          try {
            await writeTags(rawFile, {
              track,
              cover: extras.cover,
              lyrics: extras.lyrics,
              embedCover: true,
            });
          } catch (tagErr) {
            logger.warn('预下载写入标签/封面失败，降级返回原音频:', tagErr);
          }
        }

        if (convertProfileId) {
          try {
            const profile = getProfile(convertProfileId);
            const converted = await convertFile({
              input: rawFile,
              outDir: PREPARED_DIR,
              profile,
              signal: abortCtrl.signal,
            });
            if (converted.output && existsSync(converted.output)) {
              finalFile = converted.output;
              finalExt = profile.format === 'aac' ? 'aac' : profile.format;
              if (finalFile !== rawFile) safeUnlink(rawFile);
            }
          } catch (convErr) {
            logger.warn('预下载自动转码异常，降级返回原音频:', convErr);
          }
        }

        const stat = statSync(finalFile);
        const downloadId = nanoid(18);
        const template = body.filenameTemplate?.trim() || settings.filenameTemplate || '{artist} - {title}';
        const artistStr = track.artists.join('、') || '群星';
        const stemRaw = renderFilename(template, {
          title: track.title,
          artist: artistStr,
          album: track.album ?? '',
          index: body.index !== undefined ? String(body.index).padStart(2, '0') : '',
          platform: track.platform,
          quality: chosenSource.quality,
          playlist: body.playlistName ?? '',
          ext: finalExt,
        });
        const filename = `${sanitizeFilename(stemRaw || `${artistStr} - ${track.title}`)}.${finalExt}`;
        const expiresAt = Date.now() + PREPARED_TTL_MS;

        preparedDownloads.set(downloadId, {
          filePath: finalFile,
          filename,
          format: finalExt,
          sizeBytes: stat.size,
          expiresAt,
        });

        return {
          downloadId,
          downloadUrl: `/api/player/download-file/${downloadId}`,
          filename,
          format: finalExt,
          sizeBytes: stat.size,
          quality: chosenSource.quality,
          resolvedBy: chosenSource.resolvedBy,
          lyrics: extras.lyrics ?? null,
          coverUrl,
          expiresAt,
        };
      } catch (err) {
        safeUnlink(rawFile);
        if (finalFile !== rawFile) safeUnlink(finalFile);
        throw err;
      }
    }),
  );

  /**
   * 7. 两步式下载第 2 步：支持 HEAD 与 HTTP Range 断点续传的流式文件获取
   */
  app.head('/api/player/download-file/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = parse(z.object({ id: z.string().min(1) }), req.params);
    const entry = getValidPrepared(id);
    if (!entry) {
      return reply.status(404).send();
    }
    return reply
      .status(200)
      .header('content-type', getAudioMime(entry.filePath, entry.format))
      .header('content-length', entry.sizeBytes)
      .header('accept-ranges', 'bytes')
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(entry.filename)}`)
      .header('cache-control', 'no-store')
      .send();
  });

  app.get('/api/player/download-file/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = parse(z.object({ id: z.string().min(1) }), req.params);
    const q = parse(z.object({ cleanup: z.string().optional() }), req.query);
    const entry = getValidPrepared(id);
    if (!entry) {
      return reply.status(404).send({
        ok: false,
        error: { code: 'NOT_FOUND', message: '下载任务已过期或不存在，请重新发起下载' },
      });
    }

    const mimeType = getAudioMime(entry.filePath, entry.format);
    const fileSize = entry.sizeBytes;
    const range = req.headers.range;

    reply.header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(entry.filename)}`);
    reply.header('accept-ranges', 'bytes');
    reply.header('cache-control', 'no-store');

    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
      if (!match) {
        return reply.status(416).header('content-range', `bytes */${fileSize}`).send();
      }
      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(parseInt(match[2], 10), fileSize - 1) : fileSize - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= fileSize) {
        return reply.status(416).header('content-range', `bytes */${fileSize}`).send();
      }

      const chunkSize = end - start + 1;
      const stream = createReadStream(entry.filePath, { start, end });
      return reply
        .status(206)
        .header('content-range', `bytes ${start}-${end}/${fileSize}`)
        .header('content-length', chunkSize)
        .header('content-type', mimeType)
        .send(stream);
    }

    const stream = createReadStream(entry.filePath);
    if (q.cleanup === '1') {
      reply.raw.on('finish', () => {
        preparedDownloads.delete(id);
        safeUnlink(entry.filePath);
      });
    }
    return reply
      .status(200)
      .header('content-length', fileSize)
      .header('content-type', mimeType)
      .send(stream);
  });
}

/* ------------------------------------------------------------------ *
 * 两步式下载临时缓存管理（15 分钟自动回收）
 * ------------------------------------------------------------------ */

const PREPARED_TTL_MS = 15 * 60 * 1000;

interface PreparedEntry {
  filePath: string;
  filename: string;
  format: string;
  sizeBytes: number;
  expiresAt: number;
}

const preparedDownloads = new Map<string, PreparedEntry>();

function safeUnlink(filePath: string): void {
  try {
    if (filePath && existsSync(filePath)) unlinkSync(filePath);
  } catch {
    // 忽略清理失败
  }
}

function getValidPrepared(id: string): PreparedEntry | null {
  const entry = preparedDownloads.get(id);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt || !existsSync(entry.filePath)) {
    preparedDownloads.delete(id);
    safeUnlink(entry.filePath);
    return null;
  }
  return entry;
}

function sweepExpiredPrepared(): void {
  const now = Date.now();
  for (const [id, entry] of preparedDownloads.entries()) {
    if (now > entry.expiresAt || !existsSync(entry.filePath)) {
      preparedDownloads.delete(id);
      safeUnlink(entry.filePath);
    }
  }
}

const preparedSweepTimer = setInterval(sweepExpiredPrepared, 5 * 60 * 1000);
preparedSweepTimer.unref?.();

export function cleanupPreparedDownloads(): void {
  clearInterval(preparedSweepTimer);
  for (const [id, entry] of preparedDownloads.entries()) {
    preparedDownloads.delete(id);
    safeUnlink(entry.filePath);
  }
}
