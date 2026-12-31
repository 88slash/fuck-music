import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { fetch as undiciFetch } from 'undici';
import { Errors } from '../core/errors.js';
import { getDispatcher } from '../core/http.js';
import { log } from '../core/logger.js';
import { handler } from './helpers.js';

const logger = log.child('updates');

const DEFAULT_GITHUB_REPO = '88slash/fuck-music';
const CACHE_TTL_MS = 3 * 60 * 1000;
const VALID_PLATFORMS = new Set(['android', 'macos', 'ios', 'windows']);

interface GitHubAsset {
  id: number;
  name: string;
  size: number;
  browser_download_url: string;
  content_type?: string;
  digest?: string;
}

interface GitHubRelease {
  tag_name: string;
  name?: string;
  body?: string;
  published_at?: string;
  html_url?: string;
  prerelease?: boolean;
  draft?: boolean;
  assets?: GitHubAsset[];
}

interface ManifestPlatformEntry {
  fileName?: string;
  size?: number;
  sha256?: string;
  url?: string;
  kind?: string;
}

interface ReleaseManifest {
  version?: string;
  buildNumber?: number;
  notes?: string;
  force?: boolean;
  publishedAt?: string;
  platforms?: Record<string, ManifestPlatformEntry | undefined>;
}

interface NormalizedAsset {
  name: string;
  downloadUrl: string;
  proxyUrl: string;
  size: number;
  sha256: string;
  kind: string;
}

interface CachedReleaseSnapshot {
  fetchedAt: number;
  repo: string;
  hasRelease: boolean;
  tag: string;
  version: string;
  buildNumber: number;
  publishedAt: string;
  notes: string;
  force: boolean;
  htmlUrl: string;
  assetsByPlatform: Record<string, NormalizedAsset | null>;
  allowedAssets: Map<string, GitHubAsset>;
}

let cachedSnapshot: CachedReleaseSnapshot | null = null;
let inflightFetch: Promise<CachedReleaseSnapshot> | null = null;

function getGithubRepo(): string {
  return (process.env.FM_GITHUB_REPO ?? DEFAULT_GITHUB_REPO).trim() || DEFAULT_GITHUB_REPO;
}

function githubHeaders(accept = 'application/vnd.github+json'): Record<string, string> {
  const token = (process.env.FM_GITHUB_TOKEN ?? '').trim();
  return {
    accept,
    'user-agent': 'fuck-music-server-updater/1.0',
    'x-github-api-version': '2022-11-28',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

function parseVersionFromTag(tag: string): { version: string; buildNumber: number } {
  const cleaned = tag.trim().replace(/^v/i, '');
  const plusIdx = cleaned.indexOf('+');
  if (plusIdx > 0) {
    const version = cleaned.slice(0, plusIdx).trim() || '1.0.0';
    const build = Number.parseInt(cleaned.slice(plusIdx + 1).trim(), 10);
    return { version, buildNumber: Number.isFinite(build) && build > 0 ? build : 1 };
  }
  const parts = cleaned.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length >= 3 && parts.every((n) => Number.isFinite(n) && n >= 0)) {
    return { version: `${parts[0]}.${parts[1]}.${parts[2]}`, buildNumber: 1 };
  }
  return { version: cleaned || '1.0.0', buildNumber: 1 };
}

function detectAssetKind(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.apk')) return 'apk';
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.dmg')) return 'dmg';
  if (lower.endsWith('.ipa')) return 'ipa';
  if (lower.endsWith('.exe')) return 'exe';
  return 'file';
}

function matchFallbackAsset(platform: string, assets: GitHubAsset[]): GitHubAsset | null {
  const byLower = assets.map((a) => ({ asset: a, lower: a.name.toLowerCase() }));
  switch (platform) {
    case 'android':
      return byLower.find((x) => x.lower.endsWith('.apk'))?.asset ?? null;
    case 'macos':
      // 优先选择 .zip 供免沙盒一键原地替换重启，若无则回退 .dmg
      return (
        byLower.find((x) => x.lower.includes('macos') && x.lower.endsWith('.zip'))?.asset ??
        byLower.find((x) => x.lower.endsWith('.dmg'))?.asset ??
        null
      );
    case 'ios':
      return byLower.find((x) => x.lower.endsWith('.ipa'))?.asset ?? null;
    case 'windows':
      return (
        byLower.find((x) => x.lower.includes('windows') && x.lower.endsWith('.exe'))?.asset ??
        byLower.find((x) => x.lower.includes('windows') && x.lower.endsWith('.zip'))?.asset ??
        byLower.find((x) => x.lower.endsWith('.exe'))?.asset ??
        null
      );
    default:
      return null;
  }
}

function extractAssetSha256(asset: GitHubAsset): string {
  const raw = (asset.digest ?? '').trim().toLowerCase();
  if (raw.startsWith('sha256:')) return raw.slice('sha256:'.length).trim();
  return /^[0-9a-f]{64}$/.test(raw) ? raw : '';
}

async function fetchManifestAsset(asset: GitHubAsset): Promise<ReleaseManifest | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 3000);
  try {
    const res = await undiciFetch(asset.browser_download_url, {
      method: 'GET',
      headers: { 'user-agent': 'fuck-music-server-updater/1.0', accept: 'application/json' },
      redirect: 'follow',
      signal: ac.signal,
      dispatcher: getDispatcher(),
    });
    if (!res.ok) return null;
    const text = await res.text();
    const parsed = JSON.parse(text) as ReleaseManifest;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    logger.warn('读取 update-manifest.json 超时或失败，直接回退 GitHub Release 原生 digest:', err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLatestRelease(forceRefresh = false): Promise<CachedReleaseSnapshot> {
  const repo = getGithubRepo();
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedSnapshot &&
    cachedSnapshot.repo === repo &&
    now - cachedSnapshot.fetchedAt < CACHE_TTL_MS
  ) {
    return cachedSnapshot;
  }

  if (!forceRefresh && inflightFetch) {
    return inflightFetch;
  }

  const job = (async (): Promise<CachedReleaseSnapshot> => {
    const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
    const res = await undiciFetch(apiUrl, {
      method: 'GET',
      headers: githubHeaders(),
      redirect: 'follow',
      dispatcher: getDispatcher(),
    });

    if (res.status === 404) {
      const empty: CachedReleaseSnapshot = {
        fetchedAt: Date.now(),
        repo,
        hasRelease: false,
        tag: '',
        version: '',
        buildNumber: 0,
        publishedAt: '',
        notes: '',
        force: false,
        htmlUrl: `https://github.com/${repo}/releases`,
        assetsByPlatform: { android: null, macos: null, ios: null, windows: null },
        allowedAssets: new Map(),
      };
      cachedSnapshot = empty;
      return empty;
    }

    if (!res.ok) {
      throw Errors.upstream(`GitHub Releases 查询失败（HTTP ${res.status}）`);
    }

    const release = (await res.json()) as GitHubRelease;
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const allowedAssets = new Map<string, GitHubAsset>();
    for (const a of assets) {
      if (a?.name && a?.browser_download_url) {
        allowedAssets.set(a.name, a);
      }
    }

    const manifestAsset = assets.find((a) => a.name.toLowerCase() === 'update-manifest.json');
    const manifest = manifestAsset ? await fetchManifestAsset(manifestAsset) : null;

    const fallbackVer = parseVersionFromTag(release.tag_name ?? '');
    const version = (manifest?.version ?? fallbackVer.version).trim();
    const buildNumber =
      typeof manifest?.buildNumber === 'number' && manifest.buildNumber > 0
        ? Math.floor(manifest.buildNumber)
        : fallbackVer.buildNumber;
    const notes = (manifest?.notes ?? release.body ?? '').trim();
    const publishedAt = (manifest?.publishedAt ?? release.published_at ?? '').trim();
    const force = manifest?.force === true;

    const assetsByPlatform: Record<string, NormalizedAsset | null> = {};
    for (const platform of VALID_PLATFORMS) {
      const mEntry = manifest?.platforms?.[platform];
      let matched: GitHubAsset | null = null;
      if (mEntry?.fileName) {
        matched = allowedAssets.get(mEntry.fileName) ?? null;
      }
      if (!matched) {
        matched = matchFallbackAsset(platform, assets);
      }

      if (matched) {
        assetsByPlatform[platform] = {
          name: matched.name,
          downloadUrl: mEntry?.url?.trim() || matched.browser_download_url,
          proxyUrl: `/api/app/update/proxy?asset=${encodeURIComponent(matched.name)}`,
          size: matched.size || mEntry?.size || 0,
          sha256: (mEntry?.sha256 ?? '').trim().toLowerCase() || extractAssetSha256(matched),
          kind: mEntry?.kind?.trim() || detectAssetKind(matched.name),
        };
      } else {
        assetsByPlatform[platform] = null;
      }
    }

    const snapshot: CachedReleaseSnapshot = {
      fetchedAt: Date.now(),
      repo,
      hasRelease: true,
      tag: release.tag_name ?? `v${version}`,
      version,
      buildNumber,
      publishedAt,
      notes,
      force,
      htmlUrl: release.html_url ?? `https://github.com/${repo}/releases`,
      assetsByPlatform,
      allowedAssets,
    };
    cachedSnapshot = snapshot;
    return snapshot;
  })();

  inflightFetch = job;
  try {
    return await job;
  } finally {
    if (inflightFetch === job) {
      inflightFetch = null;
    }
  }
}

export function registerUpdateRoutes(app: FastifyInstance): void {
  /**
   * 检查客户端最新版本：
   * GET /api/app/update?platform=android|macos|ios|windows&refresh=1
   */
  app.get(
    '/api/app/update',
    handler(async (req: FastifyRequest) => {
      const q = req.query as { platform?: string; refresh?: string };
      const rawPlatform = (q.platform ?? 'android').trim().toLowerCase();
      const platform = VALID_PLATFORMS.has(rawPlatform) ? rawPlatform : 'android';
      const forceRefresh = q.refresh === '1' || q.refresh === 'true';

      const snap = await fetchLatestRelease(forceRefresh);
      return {
        hasRelease: snap.hasRelease,
        repo: snap.repo,
        tag: snap.tag,
        version: snap.version,
        buildNumber: snap.buildNumber,
        publishedAt: snap.publishedAt,
        notes: snap.notes,
        force: snap.force,
        htmlUrl: snap.htmlUrl,
        platform,
        asset: snap.assetsByPlatform[platform] ?? null,
      };
    }),
  );

  /**
   * 仅在客户端直连 GitHub CDN 受阻时使用的安全加速回退代理：
   * 严格限定只能代理当前最新 Release 白名单中的安装包，杜绝 SSRF。
   */
  app.get('/api/app/update/proxy', async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as { asset?: string };
    const assetName = (q.asset ?? '').trim();
    if (!assetName) {
      return reply.status(400).send({
        ok: false,
        error: { code: 'BAD_REQUEST', message: '缺少 asset 参数' },
      });
    }

    try {
      const snap = await fetchLatestRelease(false);
      const target = snap.allowedAssets.get(assetName);
      if (!target) {
        return reply.status(404).send({
          ok: false,
          error: { code: 'NOT_FOUND', message: '未找到对应的最新版本安装包' },
        });
      }

      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
      const upstream = await undiciFetch(target.browser_download_url, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers: {
          'user-agent': 'fuck-music-server-updater/1.0',
          ...(rangeHeader ? { range: rangeHeader } : {}),
        },
        redirect: 'follow',
        dispatcher: getDispatcher(),
      });

      if (!upstream.ok && upstream.status !== 206) {
        return reply.status(502).send({
          ok: false,
          error: { code: 'UPSTREAM_ERROR', message: `安装包源返回 HTTP ${upstream.status}` },
        });
      }

      reply.status(upstream.status);
      reply.header('content-type', upstream.headers.get('content-type') ?? 'application/octet-stream');
      reply.header('content-disposition', `attachment; filename="${encodeURIComponent(target.name)}"`);
      reply.header('accept-ranges', upstream.headers.get('accept-ranges') ?? 'bytes');
      const len = upstream.headers.get('content-length');
      if (len) reply.header('content-length', len);
      const cr = upstream.headers.get('content-range');
      if (cr) reply.header('content-range', cr);

      if (req.method === 'HEAD' || !upstream.body) {
        return reply.send();
      }
      return reply.send(Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]));
    } catch (err) {
      logger.warn('代理下载安装包失败:', err);
      return reply.status(502).send({
        ok: false,
        error: { code: 'UPSTREAM_ERROR', message: '加速通道拉取安装包失败，请稍后重试' },
      });
    }
  });

  /**
   * iOS AltStore / SideStore 标准软件源订阅清单：
   * 用户在 SideStore / AltStore 添加 https://fuckmusic.020909.xyz/api/app/altstore.json 即可原生检查并更新 IPA。
   */
  app.get('/api/app/altstore.json', async (_req: FastifyRequest, reply: FastifyReply) => {
    try {
      const snap = await fetchLatestRelease(false);
      const iosAsset = snap.assetsByPlatform.ios;
      const versions =
        snap.hasRelease && iosAsset
          ? [
              {
                version: snap.version,
                buildVersion: String(snap.buildNumber),
                date: snap.publishedAt || new Date().toISOString(),
                localizedDescription: snap.notes || `Fuck Music v${snap.version}`,
                downloadURL: iosAsset.downloadUrl,
                size: iosAsset.size,
                minOSVersion: '14.0',
              },
            ]
          : [];

      reply.header('cache-control', 'public, max-age=180');
      return reply.send({
        name: 'Fuck Music Releases',
        identifier: 'xyz.fuckmusic.source',
        subtitle: 'Fuck Music iOS 侧载官方自动更新源',
        sourceURL: 'https://fuckmusic.020909.xyz/api/app/altstore.json',
        apps: [
          {
            name: 'Fuck Music',
            bundleIdentifier: 'xyz.fuckmusic.fuckMusic',
            developerName: 'Fuck Music Studio',
            subtitle: '多端液态玻璃聚合音乐播放器',
            localizedDescription: '聚合多平台曲库、歌单云同步、实时景深歌词与离线无损下载。',
            tintColor: '#FA2D48',
            versions,
          },
        ],
      });
    } catch (err) {
      logger.warn('生成 AltStore 源失败:', err);
      return reply.status(502).send({ error: '无法读取 GitHub Releases' });
    }
  });
}
