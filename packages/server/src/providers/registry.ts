import type { PlatformId } from '@fm/shared';
import { PLATFORMS } from '@fm/shared';
import { Errors } from '../core/errors.js';
import { getSettings } from '../core/settings.js';
import type { FetchContext, MusicProvider, ResourceRef } from './types.js';

const registry = new Map<PlatformId, MusicProvider>();

export function registerProvider(provider: MusicProvider): void {
  registry.set(provider.meta.id, provider);
}

export function getProvider(platform: PlatformId): MusicProvider {
  const p = registry.get(platform);
  if (!p) {
    throw Errors.unsupported(
      `还没有接入平台：${PLATFORMS[platform]?.name ?? platform}`,
      '换一个平台试试，或者用「导入 - 粘贴文本」把歌名手工导进来。',
    );
  }
  return p;
}

export function tryGetProvider(platform: PlatformId): MusicProvider | undefined {
  return registry.get(platform);
}

export function allProviders(): MusicProvider[] {
  return [...registry.values()];
}

/** 构造带用户 Cookie 的请求上下文 */
export function contextFor(platform: PlatformId, signal?: AbortSignal): FetchContext {
  const cookie = getSettings().cookies[platform]?.trim();
  return {
    ...(cookie ? { cookie } : {}),
    ...(signal ? { signal } : {}),
  };
}

/**
 * 把任意分享链接交给所有 provider 认领。
 * 网易云的短链、QQ 的 c6.y.qq.com、酷狗的 t1.kugou.com 等都在各自 provider 里处理。
 */
export function parseAnyUrl(input: string): ResourceRef | null {
  const url = input.trim();
  if (!url) return null;
  for (const p of registry.values()) {
    const ref = p.parseUrl?.(url);
    if (ref) return ref;
  }
  return null;
}

/**
 * 供跨平台匹配用：能搜索又能解析音频的平台，按「免登录成功率」从高到低排。
 * 顺序来自实测（见 dev/probe-audio.ts），不是拍脑袋定的。
 */
export function audioCapablePlatforms(): PlatformId[] {
  const preferred: PlatformId[] = ['netease', 'bilibili', 'kuwo', 'qq', 'kugou', 'migu'];
  return preferred.filter((id) => {
    const p = registry.get(id);
    return Boolean(p?.search && p.resolveAudio && PLATFORMS[id].canResolveAudio);
  });
}
