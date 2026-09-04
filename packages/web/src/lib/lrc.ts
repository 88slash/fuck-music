/**
 * LRC 格式动态歌词解析工具
 */

export interface LyricLine {
  id: string;
  time: number; // 秒数（包含小数毫秒，如 12.34）
  text: string; // 歌词内容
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
