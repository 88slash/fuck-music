import type { Track } from './types.js';

/** 毫秒 -> mm:ss */
export function formatDuration(ms: number | undefined): string {
  if (!ms || ms <= 0) return '--:--';
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes)) return '-';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 10 ? 0 : 1)} ${units[i]}`;
}

export function formatSpeed(bps: number | undefined): string {
  if (!bps) return '';
  return `${formatBytes(bps)}/s`;
}

export function artistsToString(artists: string[] | undefined): string {
  if (!artists || artists.length === 0) return '未知歌手';
  return artists.join(' / ');
}

export function trackLabel(t: Pick<Track, 'title' | 'artists'>): string {
  return `${artistsToString(t.artists)} - ${t.title}`;
}

/** 跨平台去重用的稳定键 */
export function trackKey(t: Pick<Track, 'platform' | 'id'>): string {
  return `${t.platform}:${t.id}`;
}

/* ------------------------------------------------------------------ *
 * 文本归一化 —— 跨平台匹配与文件名清洗都依赖它
 * ------------------------------------------------------------------ */

const BRACKET_NOISE =
  /[（(\[【]\s*(?:feat\.?|ft\.?|with|live|remix|cover|伴奏|纯音乐|instrumental|explicit|remaster(?:ed)?|deluxe|bonus\s*track|单曲|片头曲|片尾曲|插曲|主题曲|电视剧|电影|动画)[^）)\]】]*[）)\]】]/gi;

/**
 * 把歌名/歌手压成便于比较的形式：
 * 去掉版本括注、全角转半角、去掉标点与空白、统一小写。
 * 用于跨平台找同一首歌（比如 Spotify 歌单 -> 网易云音源）。
 */
export function normalizeTitle(input: string): string {
  return input
    .replace(BRACKET_NOISE, ' ')
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\u3000]/g, ' ')
    .toLowerCase()
    .replace(/[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}a-z0-9]+/gu, '')
    .trim();
}

/** 归一化歌手串，顺序无关 */
export function normalizeArtists(artists: string[]): string {
  return artists
    .flatMap((a) => a.split(/[,、&/;]|feat\.?|ft\.?|与|和/i))
    .map((a) => normalizeTitle(a))
    .filter(Boolean)
    .sort()
    .join('|');
}

/** 编辑距离归一化相似度，0-1 */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const m = a.length;
  const n = b.length;
  // 长度差距过大直接判低分，省掉 O(mn)
  if (Math.abs(m - n) / Math.max(m, n) > 0.5) return 0;
  let prev = new Array<number>(n + 1);
  let cur = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    cur[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + cost);
    }
    const tmp = prev;
    prev = cur;
    cur = tmp;
  }
  const dist = prev[n]!;
  return 1 - dist / Math.max(m, n);
}

/**
 * 给候选歌曲打匹配分。
 * 标题占 60%，歌手占 30%，时长接近度占 10%。
 */
export function matchScore(
  want: Pick<Track, 'title' | 'artists' | 'durationMs'>,
  candidate: Pick<Track, 'title' | 'artists' | 'durationMs'>,
): number {
  const titleScore = similarity(normalizeTitle(want.title), normalizeTitle(candidate.title));
  const artistScore = similarity(normalizeArtists(want.artists), normalizeArtists(candidate.artists));
  let durationScore = 0.5;
  if (want.durationMs && candidate.durationMs) {
    const diff = Math.abs(want.durationMs - candidate.durationMs) / 1000;
    // 3 秒内视为完全一致，超过 30 秒基本不是同一版本
    durationScore = diff <= 3 ? 1 : diff >= 30 ? 0 : 1 - (diff - 3) / 27;
  }
  return titleScore * 0.6 + artistScore * 0.3 + durationScore * 0.1;
}

/* ------------------------------------------------------------------ *
 * 文件名
 * ------------------------------------------------------------------ */

const ILLEGAL_FS = /[\\/:*?"<>|\u0000-\u001f]/g;
/** Windows 保留名，U 盘常用 FAT32/exFAT，命中会写不进去 */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * 清洗成合法文件名。
 * legacySafe = true 时进一步去掉 emoji 和 GBK 之外的符号，避免车机显示成方块。
 */
export function sanitizeFilename(name: string, legacySafe = false): string {
  let out = name.replace(ILLEGAL_FS, ' ');
  if (legacySafe) {
    // 去掉各类 emoji / 杂项符号
    out = out.replace(
      /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{1F1E6}-\u{1F1FF}\u{2190}-\u{21FF}\u{2900}-\u{297F}]/gu,
      '',
    );
    // 全角标点归一到半角
    out = out
      .replace(/[（]/g, '(')
      .replace(/[）]/g, ')')
      .replace(/[，]/g, ',')
      .replace(/[。]/g, '.')
      .replace(/[：]/g, '-')
      .replace(/[；]/g, ';')
      .replace(/[！]/g, '!')
      .replace(/[？]/g, '')
      .replace(/[“”「」『』]/g, '')
      .replace(/[【]/g, '[')
      .replace(/[】]/g, ']');
  }
  out = out.replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').trim();
  if (!out) out = 'untitled';
  if (RESERVED.test(out)) out = `_${out}`;
  // FAT32 单段上限 255 字节，留出扩展名与序号余量
  if (out.length > 120) out = out.slice(0, 120).trim();
  return out;
}

/** 渲染文件名模板 */
export function renderFilename(
  template: string,
  vars: Record<string, string | number | undefined>,
): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const v = vars[key];
    return v === undefined || v === null ? '' : String(v);
  });
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
