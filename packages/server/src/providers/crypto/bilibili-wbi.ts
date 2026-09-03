import { createHash } from 'node:crypto';
import { getJson } from '../../core/http.js';
import { log } from '../../core/logger.js';

/**
 * B 站 Web 接口的 wbi 签名。
 *
 * 算法出自 B 站前端自己的打包产物，社区文档（bilibili-API-collect）已公开多年。
 * 它的作用只是把请求参数按固定规则重排后取 md5，用来标记「这是网页端发的请求」，
 * 不涉及任何加密内容的解密。
 */

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28,
  14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21,
  56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

const logger = log.child('bili-wbi');

let cache: { mixinKey: string; at: number } | null = null;
/** key 每天会换一次，缓存半小时足够 */
const TTL = 30 * 60 * 1000;

/** 从 img_url / sub_url 里取出文件名主体作为 key */
function keyFromUrl(url: string | undefined): string {
  if (!url) return '';
  return url.split('/').pop()?.split('.')[0] ?? '';
}

async function getMixinKey(): Promise<string> {
  if (cache && Date.now() - cache.at < TTL) return cache.mixinKey;

  const res = await getJson<{
    data?: { wbi_img?: { img_url?: string; sub_url?: string } };
  }>('https://api.bilibili.com/x/web-interface/nav', {
    headers: {
      referer: 'https://www.bilibili.com/',
      origin: 'https://www.bilibili.com',
    },
  });

  const raw = keyFromUrl(res.data?.wbi_img?.img_url) + keyFromUrl(res.data?.wbi_img?.sub_url);
  if (raw.length < 32) {
    throw new Error('取不到 B 站 wbi key');
  }
  const mixinKey = MIXIN_KEY_ENC_TAB.map((i) => raw[i] ?? '')
    .join('')
    .slice(0, 32);
  cache = { mixinKey, at: Date.now() };
  logger.debug('刷新 wbi mixinKey');
  return mixinKey;
}

/** 给参数加上 wts + w_rid，返回可直接用的 query 对象 */
export async function signWbi(
  params: Record<string, string | number | undefined>,
): Promise<Record<string, string>> {
  const mixinKey = await getMixinKey();
  const wts = Math.floor(Date.now() / 1000);

  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...params, wts })) {
    if (v === undefined || v === null) continue;
    // 这几个字符必须先剔除，否则签名对不上
    clean[k] = String(v).replace(/[!'()*]/g, '');
  }

  const query = Object.keys(clean)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(clean[k]!)}`)
    .join('&');

  const w_rid = createHash('md5').update(query + mixinKey).digest('hex');
  return { ...clean, w_rid };
}

/* ------------------------------------------------------------------ *
 * buvid：不带它的话搜索接口会返回 -352 风控
 * ------------------------------------------------------------------ */

let buvidCache: { cookie: string; at: number } | null = null;

export async function getBuvidCookie(): Promise<string> {
  if (buvidCache && Date.now() - buvidCache.at < 6 * 60 * 60 * 1000) return buvidCache.cookie;
  try {
    const res = await getJson<{ data?: { b_3?: string; b_4?: string } }>(
      'https://api.bilibili.com/x/frontend/finger/spi',
      { headers: { referer: 'https://www.bilibili.com/' } },
    );
    const parts: string[] = [];
    if (res.data?.b_3) parts.push(`buvid3=${res.data.b_3}`);
    if (res.data?.b_4) parts.push(`buvid4=${res.data.b_4}`);
    const cookie = parts.join('; ');
    if (cookie) {
      buvidCache = { cookie, at: Date.now() };
      return cookie;
    }
  } catch (err) {
    logger.debug('取 buvid 失败：', err);
  }
  return '';
}

export function resetWbiCache(): void {
  cache = null;
  buvidCache = null;
}
