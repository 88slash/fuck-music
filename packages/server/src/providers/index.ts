import { registerProvider } from './registry.js';
import { neteaseProvider } from './netease.js';
import { qqProvider } from './qq.js';
import { kuwoProvider } from './kuwo.js';
import { kugouProvider } from './kugou.js';
import { miguProvider } from './migu.js';
import { bilibiliProvider } from './bilibili.js';
import { spotifyProvider } from './spotify.js';
import { appleMusicProvider } from './applemusic.js';
import { youtubeProvider } from './youtube.js';

let done = false;

/** 注册顺序决定了 parseAnyUrl 的认领优先级 */
export function registerAllProviders(): void {
  if (done) return;
  done = true;
  for (const p of [
    neteaseProvider,
    qqProvider,
    kuwoProvider,
    kugouProvider,
    miguProvider,
    bilibiliProvider,
    spotifyProvider,
    appleMusicProvider,
    youtubeProvider,
  ]) {
    registerProvider(p);
  }
}

export * from './registry.js';
export type { MusicProvider, FetchContext, ResourceRef } from './types.js';
