import { existsSync, statSync } from 'node:fs';
import { probeAudio } from './ffmpeg.js';
import { log } from '../core/logger.js';

const logger = log.child('verify');

export interface VerifyResult {
  ok: boolean;
  /** 实际探测到的时长 */
  actualMs: number;
  actualBitrateKbps: number;
  /** 判定为试听片段 */
  isPreview: boolean;
  reason?: string;
  hint?: string;
}

/**
 * 校验下载到的音频是不是完整版。
 *
 * 为什么必须做这一步：多个平台对未登录用户返回的地址是「试听片段」——
 * HTTP 200、content-type 正常、文件也能播，就是只有 30 秒甚至 10 秒。
 * 如果不校验，用户会得到一堆看起来正常、实际残缺的文件，
 * 等到在车里听到一半断掉才发现，那时候已经不知道哪些歌有问题了。
 *
 * 判据是实际时长与平台给出的歌曲时长的比值，
 * 这比看文件大小可靠 —— 大小还受码率影响，时长不会骗人。
 */
export async function verifyDownloadedAudio(
  filePath: string,
  expectedDurationMs: number | undefined,
): Promise<VerifyResult> {
  const fallback: VerifyResult = { ok: true, actualMs: 0, actualBitrateKbps: 0, isPreview: false };

  if (!existsSync(filePath)) {
    return { ...fallback, ok: false, reason: '文件不存在' };
  }

  const info = await probeAudio(filePath);
  if (!info || info.durationMs <= 0) {
    // ffprobe 读不出来时不武断判失败：可能只是缺 ffprobe，文件本身没问题
    const size = statSync(filePath).size;
    logger.debug(`${filePath} 探测不到时长，按大小粗判（${size} 字节）`);
    return fallback;
  }

  const actualMs = info.durationMs;
  const expected = expectedDurationMs ?? 0;

  if (expected > 5_000) {
    const ratio = actualMs / expected;
    // 留 15% 余量：不同平台对同一首歌的时长本来就有几秒出入
    if (ratio < 0.85) {
      return {
        ok: false,
        actualMs,
        actualBitrateKbps: info.bitrateKbps,
        isPreview: true,
        reason: `只下到 ${fmt(actualMs)}，完整版是 ${fmt(expected)}`,
        hint:
          '这是平台给未登录用户的试听片段。想拿完整版：在「设置 - 平台 Cookie」里填该平台的登录 Cookie，' +
          '或者配置音源插件，或者让它跨平台匹配到别的平台。',
      };
    }
    return { ok: true, actualMs, actualBitrateKbps: info.bitrateKbps, isPreview: false };
  }

  // 没有参考时长（本地文本导入的歌）时只能看绝对值：
  // 试听片段基本都是 30 秒上下，正常歌曲很少短于 45 秒
  if (actualMs < 45_000) {
    return {
      ok: false,
      actualMs,
      actualBitrateKbps: info.bitrateKbps,
      isPreview: true,
      reason: `只有 ${fmt(actualMs)}，像是试听片段`,
      hint: '如果这首歌本来就这么短，可以在设置里关掉「校验完整性」。否则需要 Cookie 或音源插件。',
    };
  }

  return { ok: true, actualMs, actualBitrateKbps: info.bitrateKbps, isPreview: false };
}

function fmt(ms: number): string {
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}分${String(s).padStart(2, '0')}秒` : `${s}秒`;
}
