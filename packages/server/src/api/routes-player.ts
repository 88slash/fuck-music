import { createReadStream, existsSync, statSync, unlinkSync } from 'node:fs';
import { extname, resolve, basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { fetch as undiciFetch } from 'undici';
import { z } from 'zod';
import type { Quality, Track } from '@fm/shared';
import { QUALITY_ORDER } from '@fm/shared';
import { handler, parse } from './helpers.js';
import { Errors } from '../core/errors.js';
import { getSettings } from '../core/settings.js';
import { DATA_DIR, DEFAULT_CONVERT_DIR, DEFAULT_DOWNLOAD_DIR } from '../core/paths.js';
import { resolveAudio, resolveWithDowngrade } from '../features/resolve.js';
import { guessExtension, DESKTOP_UA } from '../core/http.js';
import { log } from '../core/logger.js';
import { writeTags } from '../download/tagger.js';
import { downloadFile, downloadBuffer } from '../download/downloader.js';
import { fetchExtras } from '../download/service.js';
import { getProfile } from '../audio/profiles.js';
import { convertFile } from '../audio/transcode.js';

const logger = log.child('player');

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

      return {
        found: true,
        trail,
        source: {
          url: source.url,
          quality: source.quality,
          format: source.format,
          resolvedBy: source.resolvedBy,
          matchedFrom: source.matchedFrom,
          headers: source.headers,
        },
        streamUrl,
      };
    }),
  );

  /**
   * 2. 远端音频流反代服务：
   * 抹平 Referer/User-Agent 防盗链和 CORS 限制，支持 HTTP Range（206 Partial Content）无缝拖动进度条
   */
  app.get('/api/player/stream', async (req: FastifyRequest, reply: FastifyReply) => {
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

    // 透传浏览器的 Range 请求头
    const clientRange = req.headers.range;
    if (clientRange) {
      fetchHeaders['range'] = clientRange;
    }

    try {
      const upstream = await undiciFetch(targetUrl, {
        method: 'GET',
        headers: fetchHeaders,
        redirect: 'follow',
      });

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

      if (!upstream.body) {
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
  });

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
}
