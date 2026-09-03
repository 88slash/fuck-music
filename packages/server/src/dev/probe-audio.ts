/**
 * 音源真实性验证：把各平台解析出的地址真下一小段，用 ffprobe 看实际时长，
 * 判断拿到的是完整版还是试听片段。
 *
 * 这个结论直接决定 PLATFORMS 表里 audioSupport 该怎么标 ——
 * 「能解析出地址」和「能拿到完整歌曲」是两件事，不该混为一谈。
 *
 * 用法：npx tsx packages/server/src/dev/probe-audio.ts
 */
import { mkdirSync, existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { PlatformId, Track } from '@fm/shared';
import { formatBytes, formatDuration } from '@fm/shared';
import { ensureDirs, TMP_DIR } from '../core/paths.js';
import { registerAllProviders, getProvider, contextFor } from '../providers/index.js';
import { downloadFile } from '../download/downloader.js';
import { probeAudio } from '../audio/ffmpeg.js';

const PLATFORMS_TO_TEST: PlatformId[] = ['netease', 'kuwo', 'kugou', 'qq', 'bilibili'];
const KEYWORD = '晴天 周杰伦';

async function testPlatform(platform: PlatformId): Promise<void> {
  const provider = getProvider(platform);
  console.log(`\n▸ ${platform}`);

  if (!provider.search || !provider.resolveAudio) {
    console.log('  跳过：没有搜索或音源解析能力');
    return;
  }

  let track: Track | undefined;
  try {
    const res = await provider.search(
      { keyword: KEYWORD, platform, type: 'track', page: 1, pageSize: 3 },
      contextFor(platform),
    );
    track = res.tracks?.[0];
  } catch (err) {
    console.log(`  ✗ 搜索失败：${(err as Error).message.slice(0, 100)}`);
    return;
  }
  if (!track) {
    console.log('  ✗ 搜索没有结果');
    return;
  }

  console.log(`  曲目：${track.artists.join('/')} - ${track.title}`);
  console.log(`  平台标称时长：${formatDuration(track.durationMs)}${track.vip ? '（VIP）' : ''}`);

  let source;
  try {
    source = await provider.resolveAudio(track, '320k', contextFor(platform));
  } catch (err) {
    console.log(`  ✗ 解析报错：${(err as Error).message.slice(0, 100)}`);
    return;
  }
  if (!source) {
    console.log('  ✗ 解析不出地址（需要 Cookie 或音源插件）');
    return;
  }
  console.log(`  解析结果：${source.quality}/${source.format} via ${source.resolvedBy}`);

  // 真下下来看时长，不下完整个也行，但要足够长才能读出时长
  const dest = join(TMP_DIR, `probe-${platform}.${source.format}`);
  try {
    const res = await downloadFile({
      url: source.url,
      dest,
      ...(source.headers ? { headers: source.headers } : {}),
      timeoutMs: 90_000,
    });

    const info = await probeAudio(dest);
    if (!info) {
      console.log(`  ? 下到 ${formatBytes(res.bytes)}，但 ffprobe 读不出规格`);
      return;
    }

    const expected = track.durationMs ?? 0;
    const ratio = expected > 0 ? info.durationMs / expected : 0;
    const verdict =
      expected === 0
        ? '无法判断（平台没给时长）'
        : ratio >= 0.85
          ? '完整版 ✓'
          : `试听片段 ✗（只有完整版的 ${Math.round(ratio * 100)}%）`;

    console.log(
      `  实测：${formatDuration(info.durationMs)} / ${info.bitrateKbps}kbps / ${info.sampleRate}Hz / ${info.channels}ch / ${formatBytes(res.bytes)}`,
    );
    console.log(`  结论：${verdict}`);
  } catch (err) {
    console.log(`  ✗ 下载失败：${(err as Error).message.slice(0, 140)}`);
  } finally {
    if (existsSync(dest)) unlinkSync(dest);
    if (existsSync(`${dest}.part`)) unlinkSync(`${dest}.part`);
  }
}

async function main(): Promise<void> {
  ensureDirs();
  mkdirSync(TMP_DIR, { recursive: true });
  registerAllProviders();

  console.log('=== 音源完整性实测 ===');
  console.log('（未配置任何平台 Cookie 的情况下）');

  for (const p of PLATFORMS_TO_TEST) {
    await testPlatform(p);
  }
  console.log('');
}

void main();
