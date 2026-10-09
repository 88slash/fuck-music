/**
 * LRC 格式动态歌词解析工具
 */

export interface LyricLine {
  id: string;
  time: number; // 秒数（包含小数毫秒，如 12.34）
  text: string; // 歌词内容
  translation?: string; // 翻译内容
  roman?: string; // 音译/罗马音内容
}

const TIME_REGEX = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;

/**
 * 将 LRC 歌词文本解析为结构化的歌词行数组
 */
export function parseLrc(lrcText: string): LyricLine[] {
  if (!lrcText || !lrcText.trim()) return [];

  const rawLines = lrcText.split(/\r?\n/);
  const parsedLines: LyricLine[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]?.trim();
    if (!line) continue;

    // 提取该行内所有时间戳
    const timeMatches = [...line.matchAll(TIME_REGEX)];
    if (timeMatches.length === 0) continue;

    // 去掉时间戳后的纯歌词文本
    const text = line.replace(TIME_REGEX, '').trim();

    // 过滤无意义的元数据行（如 [ti:...], [ar:...] 等）
    if (/^(ti|ar|al|by|offset|length):/i.test(text)) continue;

    for (let m = 0; m < timeMatches.length; m++) {
      const match = timeMatches[m]!;
      const minutes = parseInt(match[1]!, 10);
      const seconds = parseInt(match[2]!, 10);
      const millisStr = match[3] ?? '0';
      const millis = parseInt(millisStr.padEnd(3, '0').slice(0, 3), 10);

      const time = minutes * 60 + seconds + millis / 1000;
      parsedLines.push({
        id: `lrc-${time.toFixed(3)}-${i}-${m}`,
        time,
        text,
      });
    }
  }

  // 按时间升序排序
  parsedLines.sort((a, b) => a.time - b.time);

  // 去重（过滤时间与文本完全重复的冗余行）
  const uniqueLines: LyricLine[] = [];
  for (let i = 0; i < parsedLines.length; i++) {
    const cur = parsedLines[i]!;
    const prev = uniqueLines[uniqueLines.length - 1];
    if (prev && Math.abs(prev.time - cur.time) < 0.05 && prev.text === cur.text) {
      continue;
    }
    // 如果是连串无内容的空歌词行，仅保留一条
    if (!cur.text && prev && !prev.text) {
      continue;
    }
    uniqueLines.push(cur);
  }

  return uniqueLines;
}

/** 在时间序列中查找指定时间戳最接近的行文本 */
function findClosestLine(targetTime: number, candidates: LyricLine[], tolerance = 0.8): string | undefined {
  if (candidates.length === 0) return undefined;
  let bestDiff = Infinity;
  let bestText: string | undefined;
  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i]!;
    const diff = Math.abs(item.time - targetTime);
    if (diff <= tolerance && diff < bestDiff && item.text) {
      bestDiff = diff;
      bestText = item.text;
    }
    if (item.time > targetTime + tolerance) break;
  }
  return bestText;
}

export interface BilingualLyricsResult {
  lines: LyricLine[];
  hasTranslation: boolean;
  hasRoman: boolean;
}

/**
 * 将原歌词、翻译歌词和音译歌词合并为结构化双语歌词行列表
 */
export function buildBilingualLyrics(
  lrcText: string,
  tlyricText?: string | null,
  rlyricText?: string | null,
): BilingualLyricsResult {
  const mainLines = parseLrc(lrcText);
  if (mainLines.length === 0) {
    return { lines: [], hasTranslation: false, hasRoman: false };
  }

  // 1. 优先使用独立翻译歌词
  if (tlyricText?.trim()) {
    const transLines = parseLrc(tlyricText);
    for (const mLine of mainLines) {
      const trans = findClosestLine(mLine.time, transLines, 0.8);
      if (trans && trans !== mLine.text) {
        mLine.translation = trans;
      }
    }
  }

  // 2. 匹配独立音译歌词
  if (rlyricText?.trim()) {
    const romaLines = parseLrc(rlyricText);
    for (const mLine of mainLines) {
      const roma = findClosestLine(mLine.time, romaLines, 0.8);
      if (roma && roma !== mLine.text) {
        mLine.roman = roma;
      }
    }
  }

  // 3. 本地/单文件自带双语兜底：若没有独立翻译，检查相邻行是否为双语交替
  let lines = mainLines;
  const hasTransFromApi = mainLines.some((l) => Boolean(l.translation));
  if (!hasTransFromApi && !tlyricText) {
    const collapsed: LyricLine[] = [];
    for (let i = 0; i < mainLines.length; i++) {
      const cur = mainLines[i]!;
      const prev = collapsed[collapsed.length - 1];
      if (prev && Math.abs(cur.time - prev.time) < 0.08 && cur.text !== prev.text && !prev.translation) {
        prev.translation = cur.text;
      } else {
        collapsed.push(cur);
      }
    }
    if (collapsed.some((l) => Boolean(l.translation))) {
      lines = collapsed;
    }
  }

  const hasTranslation = lines.some((l) => Boolean(l.translation));
  const hasRoman = lines.some((l) => Boolean(l.roman));

  return {
    lines,
    hasTranslation,
    hasRoman,
  };
}

/**
 * 根据当前播放秒数，二分查找最匹配的高亮歌词索引
 */
export function findActiveLyricIndex(lines: LyricLine[], currentTime: number): number {
  if (lines.length === 0) return -1;
  if (currentTime < lines[0]!.time) return 0;
  if (currentTime >= lines[lines.length - 1]!.time) return lines.length - 1;

  let low = 0;
  let high = lines.length - 1;
  let result = 0;

  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid]!.time <= currentTime) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return result;
}

