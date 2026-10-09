/**
 * 临时联调脚本：逐个打一遍各平台的搜索 / 歌单 / 音源，把实际可用性打出来。
 * 只在开发时手动跑：npx tsx packages/server/src/dev/probe.ts
 */
import { ensureDirs } from '../core/paths.js';
import { registerAllProviders, getProvider, contextFor, parseAnyUrl } from '../providers/index.js';
import { trackLabel, formatDuration, PLATFORM_ORDER } from '@fm/shared';
import type { PlatformId } from '@fm/shared';

ensureDirs();
registerAllProviders();

const KEYWORD = '晴天';

async function probeSearch(platform: PlatformId): Promise<void> {
  const p = getProvider(platform);
  if (!p.search) {
    console.log(`  ${platform}: 不支持搜索`);
    return;
  }
  try {
    const t0 = Date.now();
    const res = await p.search(
      { keyword: KEYWORD, platform, type: 'track', page: 1, pageSize: 3 },
      contextFor(platform),
    );
    const ms = Date.now() - t0;
    const list = res.tracks ?? [];
    console.log(`  ✓ ${platform} 搜索 ${ms}ms total=${res.total} got=${list.length}`);
    for (const t of list.slice(0, 2)) {
      console.log(
        `      ${trackLabel(t)} [${formatDuration(t.durationMs)}]${t.vip ? ' VIP' : ''}${t.cover ? ' 有封面' : ' 无封面'}`,
      );
    }
    // 顺手试一下第一首的音源和歌词
    const first = list[0];
    if (first && p.resolveAudio) {
      const src = await p.resolveAudio(first, '320k', contextFor(platform)).catch((e: unknown) => {
        console.log(`      音源报错: ${(e as Error).message.slice(0, 90)}`);
        return null;
      });
      console.log(
        src
          ? `      ✓ 音源 ${src.quality}/${src.format} by ${src.resolvedBy}`
          : `      ✗ 音源拿不到（走插件或跨平台匹配）`,
      );
    }
    if (first && p.getLyrics) {
      const res = await p.getLyrics(first, contextFor(platform)).catch(() => null);
      const lrc = typeof res === 'string' ? res : res?.lyrics ?? null;
      console.log(lrc ? `      ✓ 歌词 ${lrc.split('\n').length} 行` : `      ✗ 无歌词`);
    }
  } catch (err) {
    console.log(`  ✗ ${platform} 搜索失败: ${(err as Error).message.slice(0, 140)}`);
  }
}

const PLAYLISTS: { platform: PlatformId; url: string }[] = [
  { platform: 'netease', url: 'https://music.163.com/playlist?id=2884035' },
  { platform: 'qq', url: 'https://y.qq.com/n/ryqq/playlist/3805603854' },
  { platform: 'kuwo', url: 'https://www.kuwo.cn/playlist_detail/1052532329' },
  { platform: 'kugou', url: 'https://www.kugou.com/yy/special/single/1526525.html' },
];

async function probePlaylists(): Promise<void> {
  for (const { platform, url } of PLAYLISTS) {
    const ref = parseAnyUrl(url);
    if (!ref) {
      console.log(`  ✗ ${platform} 链接没被识别: ${url}`);
      continue;
    }
    const p = getProvider(ref.platform);
    const fn = ref.type === 'album' ? p.getAlbum : p.getPlaylist;
    if (!fn) {
      console.log(`  ✗ ${platform} 不支持 ${ref.type}`);
      continue;
    }
    try {
      const t0 = Date.now();
      const pl = await fn.call(p, ref.id, contextFor(ref.platform));
      console.log(
        `  ✓ ${platform} 歌单「${pl.name}」${Date.now() - t0}ms ${pl.tracks.length}/${pl.trackCount ?? '?'} 首`,
      );
      if (pl.tracks[0]) console.log(`      首曲: ${trackLabel(pl.tracks[0])}`);
    } catch (err) {
      console.log(`  ✗ ${platform} 歌单失败: ${(err as Error).message.slice(0, 140)}`);
    }
  }
}

async function main(): Promise<void> {
  console.log(`\n=== 搜索「${KEYWORD}」===`);
  for (const platform of PLATFORM_ORDER) {
    await probeSearch(platform);
  }
  console.log(`\n=== 歌单导入 ===`);
  await probePlaylists();
  console.log('');
}

void main();
