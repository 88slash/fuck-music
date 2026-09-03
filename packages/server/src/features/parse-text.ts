import type { Track } from '@fm/shared';
import { sanitizeFilename } from '@fm/shared';

/**
 * 把用户粘贴的文本解析成待匹配的曲目列表。
 *
 * 这是「从任意地方搬歌单」的兜底通道：不管来源平台有没有接口，
 * 只要能把歌名复制出来，就能进来。所以解析要尽量宽容。
 *
 * 支持的形态：
 *   周杰伦 - 晴天
 *   晴天 - 周杰伦
 *   1. 周杰伦 - 晴天
 *   03  晴天  周杰伦        （多空格 / Tab 分隔）
 *   晴天,周杰伦,叶惠美       （CSV）
 *   晴天	周杰伦	叶惠美     （TSV）
 *   《晴天》- 周杰伦
 *   分享周杰伦的单曲《晴天》: http://music.163.com/...
 *   Jay Chou — Sunny Day       （各种破折号）
 */

export type FieldOrder = 'auto' | 'artist-title' | 'title-artist';

export interface ParsedLine {
  raw: string;
  title: string;
  artists: string[];
  album?: string;
  /** 解析时对字段顺序的判断依据，出问题时方便排查 */
  reason: string;
}

/** 各种破折号和分隔符，统一成一个 */
const DASH = /\s+[-–—−~ー]\s+|\s+[-–—]\s*|\s*[-–—]\s+/;

/** 行首的序号：1. / 01、/ [3] / 3) */
const LEADING_INDEX = /^\s*(?:\[\d+\]|\(\d+\)|\d{1,3}\s*[.、)．,]|\d{1,3}\s{2,})\s*/;

/** 分享文案里的噪音 */
const SHARE_NOISE = [
  /^分享\s*/,
  /的(?:单曲|歌曲|专辑)\s*/,
  /^我在(?:网易云音乐|QQ音乐|酷狗音乐|酷我音乐)听/,
  /（来自\s*@?\S+\s*）/g,
  /\(来自\s*@?\S+\s*\)/g,
  /https?:\/\/\S+/g,
  /^\s*[·•]\s*/,
];

/** 一眼就能看出不是歌名的行 */
const SKIP_LINE =
  /^\s*(?:#|\/\/|;|播放列表|歌单|共\s*\d+\s*首|序号|曲名|歌名\s*[,\t]|title\s*[,\t]|track\s*[,\t]|name\s*[,\t])/i;

/** 中日韩文字，用来判断哪一段更像中文歌名 */
const CJK = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;

export interface ParseResult {
  items: ParsedLine[];
  /** 被跳过的行，回显给用户看，避免默默丢数据 */
  skipped: string[];
}

export function parsePastedText(text: string, order: FieldOrder = 'auto'): ParseResult {
  const items: ParsedLine[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();

  const lines = text.split(/\r?\n/);
  // 先判断整篇是不是规整的 CSV/TSV，是的话按列解析，比逐行猜测准得多
  const table = detectTable(lines);

  for (const rawLine of lines) {
    const raw = rawLine.trim();
    if (!raw) continue;
    if (SKIP_LINE.test(raw)) {
      skipped.push(raw);
      continue;
    }

    const parsed = table ? parseTableRow(raw, table, order) : parseFreeLine(raw, order);
    if (!parsed || !parsed.title) {
      skipped.push(raw);
      continue;
    }

    const key = `${parsed.title.toLowerCase()}::${parsed.artists.join(',').toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(parsed);
  }

  return { items, skipped };
}

/* ------------------------------------------------------------------ *
 * 表格模式
 * ------------------------------------------------------------------ */

interface TableSpec {
  sep: string;
  titleCol: number;
  artistCol: number;
  albumCol: number;
  /**
   * 是否整表交换前两列。
   *
   * 关键点：这个决定必须对整张表统一，不能逐行判断。
   * 逐行判断会出现「第一行认成歌手-歌名、第二行认成歌名-歌手」这种自相矛盾的结果，
   * 那比整表统一猜错更糟 —— 至少统一猜错时用户改一个开关就能全部修正。
   */
  swapFirstTwo: boolean;
  /** 表头是否明确指定了列含义，有表头就不需要猜 */
  fromHeader: boolean;
}

/**
 * 判断这批行是不是同一种分隔符的表格。
 * 条件是：超过 70% 的行用同一分隔符切出相同的列数，且列数 >= 2。
 */
function detectTable(lines: string[]): TableSpec | null {
  const nonEmpty = lines.map((l) => l.trim()).filter((l) => l && !SKIP_LINE.test(l));
  if (!nonEmpty.length) return null;

  // Tab 和竖线是明确的分隔意图，一行就够判定；
  // 逗号可能是歌名本身的标点（比如 "Hello, Goodbye"），要多行一致才敢认。
  const candidates: { sep: string; minLines: number }[] = [
    { sep: '\t', minLines: 1 },
    { sep: '|', minLines: 1 },
    { sep: ',', minLines: 2 },
  ];

  for (const { sep, minLines } of candidates) {
    if (nonEmpty.length < minLines) continue;

    const counts = new Map<number, number>();
    for (const l of nonEmpty) {
      const n = splitRespectingQuotes(l, sep).length;
      counts.set(n, (counts.get(n) ?? 0) + 1);
    }
    let bestN = 0;
    let bestC = 0;
    for (const [n, c] of counts) {
      if (n >= 2 && c > bestC) {
        bestN = n;
        bestC = c;
      }
    }
    if (bestN >= 2 && bestC / nonEmpty.length >= 0.7) {
      // 有表头就按表头认列，最可靠
      const header = lines.map((l) => l.trim()).find((l) => l && SKIP_LINE.test(l));
      if (header) {
        const cols = splitRespectingQuotes(header, sep).map((c) => c.toLowerCase().trim());
        const find = (...names: string[]) => cols.findIndex((c) => names.some((n) => c.includes(n)));
        const titleCol = find('歌名', '曲名', 'title', 'track', 'name', 'song');
        const artistCol = find('歌手', '艺人', 'artist', 'singer');
        const albumCol = find('专辑', 'album');
        if (titleCol >= 0) {
          return {
            sep,
            titleCol,
            artistCol: artistCol >= 0 ? artistCol : titleCol + 1,
            albumCol: albumCol >= 0 ? albumCol : titleCol + 2,
            swapFirstTwo: false,
            fromHeader: true,
          };
        }
      }

      // 没表头：把每行的判断分累加，再叠一条表格独有的强信号
      const rows = nonEmpty
        .map((l) => splitRespectingQuotes(l, sep).map((c) => cleanField(c)))
        .filter((c) => c.length === bestN && c[0] && c[1]);

      let total = 0;
      for (const cols of rows) total += swapScore(cols[0]!, cols[1]!);

      /**
       * 表格独有的信号：歌手列会重复（同一歌手多首歌），歌名列基本不重复。
       * 行数够多时这个信号比逐行的字形判断可靠得多。
       */
      if (rows.length >= 4) {
        const uniq = (idx: number) => new Set(rows.map((c) => c[idx]!.toLowerCase())).size / rows.length;
        const col0Uniq = uniq(0);
        const col1Uniq = uniq(1);
        if (col0Uniq < 0.75 && col1Uniq > 0.9) total += 3; // 第 0 列在重复 → 它是歌手列
        if (col1Uniq < 0.75 && col0Uniq > 0.9) total -= 3;
      }

      return { sep, titleCol: 0, artistCol: 1, albumCol: 2, swapFirstTwo: total > 0, fromHeader: false };
    }
  }
  return null;
}

function parseTableRow(raw: string, spec: TableSpec, order: FieldOrder): ParsedLine | null {
  const cols = splitRespectingQuotes(raw, spec.sep).map((c) => cleanField(c));
  let title = cols[spec.titleCol] ?? '';
  let artistRaw = cols[spec.artistCol] ?? '';
  const album = cols[spec.albumCol] ?? '';

  if (!title) return null;

  // 用户显式指定的顺序优先；否则用整表投票的结论。表头明确时谁也别猜。
  const swap = spec.fromHeader
    ? order === 'artist-title'
    : order === 'artist-title' || (order === 'auto' && spec.swapFirstTwo);

  if (swap && artistRaw) {
    [title, artistRaw] = [artistRaw, title];
  }

  const sepName = spec.sep === '\t' ? 'TAB' : spec.sep;
  const how = spec.fromHeader ? '按表头列名' : swap ? '整表判定为「歌手在前」' : '整表判定为「歌名在前」';

  return {
    raw,
    title,
    artists: splitArtists(artistRaw),
    ...(album && album !== title ? { album } : {}),
    reason: `表格模式(${sepName})，${how}`,
  };
}

/** 处理 "a,\"b,c\",d" 这种带引号包裹的 CSV 字段 */
function splitRespectingQuotes(line: string, sep: string): string[] {
  if (sep === '\t' || sep === '|') return line.split(sep);
  const out: string[] = [];
  let cur = '';
  let inQuote = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"') {
      // 连续两个引号是转义的字面引号
      if (inQuote && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuote = !inQuote;
      }
    } else if (ch === sep && !inQuote) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/* ------------------------------------------------------------------ *
 * 自由文本模式
 * ------------------------------------------------------------------ */

function parseFreeLine(rawInput: string, order: FieldOrder): ParsedLine | null {
  let raw = rawInput;

  // 先剥掉分享文案的噪音
  for (const re of SHARE_NOISE) raw = raw.replace(re, ' ');
  raw = raw.replace(LEADING_INDEX, '').trim();
  if (!raw) return null;

  // 《歌名》是最强信号，直接认定
  const quoted = /[《【]([^》】]+)[》】]/.exec(raw);
  if (quoted?.[1]) {
    const title = cleanField(quoted[1]);
    // 剩下的就是歌手，但开头往往还挂着一个连接用的破折号，要去掉
    const rest = cleanField(raw.replace(quoted[0], ' '));
    return {
      raw: rawInput,
      title,
      artists: splitArtists(rest),
      reason: '书名号标记歌名',
    };
  }

  // 破折号分隔
  const dashParts = raw.split(DASH).map((s) => cleanField(s)).filter(Boolean);
  if (dashParts.length >= 2) {
    let left = dashParts[0]!;
    let right = dashParts.slice(1).join(' - ');
    let reason = '破折号分隔，默认「歌手 - 歌名」';

    if (order === 'title-artist') {
      reason = '破折号分隔，用户指定「歌名 - 歌手」';
      return { raw: rawInput, title: left, artists: splitArtists(right), reason };
    }
    if (order === 'auto' && shouldSwap(right, left)) {
      [left, right] = [right, left];
      reason = '破折号分隔，自动判断为「歌名 - 歌手」';
    }
    return { raw: rawInput, title: right, artists: splitArtists(left), reason };
  }

  // 多空格或 Tab 分隔
  const spaceParts = raw.split(/\s{2,}|\t/).map((s) => cleanField(s)).filter(Boolean);
  if (spaceParts.length >= 2) {
    let [a, b] = [spaceParts[0]!, spaceParts.slice(1).join(' ')];
    let reason = '多空格分隔，默认「歌名  歌手」';
    if (order === 'artist-title' || (order === 'auto' && shouldSwap(a, b))) {
      [a, b] = [b, a];
      reason = '多空格分隔，判断为「歌手  歌名」';
    }
    return { raw: rawInput, title: a, artists: splitArtists(b), reason };
  }

  // 实在切不开就整行当歌名，交给跨平台匹配去猜
  return { raw: rawInput, title: cleanField(raw), artists: [], reason: '整行作为歌名' };
}

/**
 * 给「当前字段分配是否该反过来」打分。
 *
 * asTitle / asArtist 是按当前假设分别当歌名和歌手的那两段。
 * 返回正数表示猜反了、应该互换；负数表示当前分配是对的；0 表示看不出来。
 *
 * 返回分数而不是布尔值，是为了让表格模式能把多行的判断累加起来 ——
 * 逐行取布尔再数票，遇到「一半有信号、一半没信号」就会卡在平票上。
 *
 * 「A - B」哪边是歌名本质上有歧义，任何启发式都会错。
 * 这里只求提高首次命中率，真正的兜底在跨平台匹配那层：
 * 它会把两种顺序都搜一遍，取匹配分更高的。
 */
function swapScore(asTitle: string, asArtist: string): number {
  let score = 0;

  // 带版本括注（Live / remix / 原唱…）的那段几乎一定是歌名
  const titleHasParen = /[（(\[【]/.test(asTitle);
  const artistHasParen = /[（(\[【]/.test(asArtist);
  if (artistHasParen && !titleHasParen) score += 2; // 歌名跑到歌手位了
  if (titleHasParen && !artistHasParen) score -= 2; // 当前分配是对的

  // 中文歌手名典型形态：2-4 个字、不含空格
  const cnArtistLike = (s: string) => CJK.test(s) && s.length <= 4 && !/\s/.test(s);
  if (cnArtistLike(asTitle) && !cnArtistLike(asArtist)) score += 1; // 歌手跑到歌名位了
  if (cnArtistLike(asArtist) && !cnArtistLike(asTitle)) score -= 1;

  // 英文场景 CJK 规则失效，改看词数：词多的那段更像歌名
  if (!CJK.test(asTitle) && !CJK.test(asArtist)) {
    const wordsInTitle = asTitle.split(/\s+/).filter(Boolean).length;
    const wordsInArtist = asArtist.split(/\s+/).filter(Boolean).length;
    if (wordsInArtist - wordsInTitle >= 2) score += 1;
    if (wordsInTitle - wordsInArtist >= 2) score -= 1;
  }

  // feat. / & / 、 出现在哪边，那边就是歌手侧
  if (/\bfeat\.?\b|\bft\.?\b|&|、/i.test(asTitle)) score += 1;
  if (/\bfeat\.?\b|\bft\.?\b|&|、/i.test(asArtist)) score -= 1;

  return score;
}

function shouldSwap(asTitle: string, asArtist: string): boolean {
  return swapScore(asTitle, asArtist) > 0;
}

function cleanField(s: string): string {
  return (
    s
      .replace(/^["'“”]+|["'“”]+$/g, '')
      // 分享文案抹掉 URL 后常留下孤立的冒号、破折号、竖线
      .replace(/^[\s:：|、,，\-–—]+|[\s:：|、,，\-–—]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** 把 "周杰伦/费玉清 feat. 蔡依林" 拆成数组 */
export function splitArtists(raw: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[/&,、;；]|\sfeat\.?\s|\sft\.?\s|\swith\s|\svs\.?\s/i)
    .map((s) => cleanField(s))
    .filter((s) => s && s.length <= 60);
}

/* ------------------------------------------------------------------ *
 * 转成待匹配的 Track
 * ------------------------------------------------------------------ */

/**
 * ParsedLine 转成 platform='local' 的 Track。
 * 这些 Track 没有真实平台 ID，只能靠跨平台匹配去找音源，
 * 所以 id 用「归一化后的内容哈希」保证同一首歌重复导入时能去重。
 */
export function parsedToTracks(items: ParsedLine[]): Track[] {
  return items.map((it, idx) => ({
    id: `local-${idx}-${sanitizeFilename(`${it.artists.join('_')}_${it.title}`).slice(0, 60)}`,
    platform: 'local' as const,
    title: it.title,
    artists: it.artists.length ? it.artists : ['未知歌手'],
    ...(it.album ? { album: it.album } : {}),
    durationMs: 0,
    unavailable: false,
    extra: { parseReason: it.reason, rawLine: it.raw },
  }));
}
