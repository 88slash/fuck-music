import { createCipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * 网易云 Web / 客户端接口的请求体加密。
 *
 * 这套算法是网易云自家 Web 前端 core.js 里的，公开可读，NeteaseCloudMusicApi 等项目
 * 已经用了很多年。这里实现它的目的只是让请求长得像官方客户端，
 * 从而能带上「使用者自己的登录 Cookie」去访问其账号本来就有权限的内容。
 * 它不解密、不绕过任何版权保护。
 */

const PRESET_KEY = Buffer.from('0CoJUm6Qyw8W8jud');
const IV = Buffer.from('0102030405060708');
const PUB_KEY = '010001';
const MODULUS =
  '00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e' +
  '417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee2559325' +
  '75cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7';
const EAPI_KEY = Buffer.from('e82ckenh8dichen8');

const BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function aesEncryptCbcBase64(text: Buffer, key: Buffer): string {
  const cipher = createCipheriv('aes-128-cbc', key, IV);
  return Buffer.concat([cipher.update(text), cipher.final()]).toString('base64');
}

function aesEncryptEcbHex(text: Buffer, key: Buffer): string {
  const cipher = createCipheriv('aes-128-ecb', key, null);
  return Buffer.concat([cipher.update(text), cipher.final()]).toString('hex').toUpperCase();
}

/** 无填充 RSA：把 secretKey 反转后左侧补零到 128 字节，再做模幂 */
function rsaEncryptNoPadding(text: string): string {
  const reversed = [...text].reverse().join('');
  const m = BigInt(`0x${Buffer.from(reversed, 'utf8').toString('hex')}`);
  const e = BigInt(`0x${PUB_KEY}`);
  const n = BigInt(`0x${MODULUS}`);
  return modPow(m, e, n).toString(16).padStart(256, '0');
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

function randomKey(len = 16): string {
  const bytes = randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i += 1) out += BASE62[bytes[i]! % 62];
  return out;
}

/** weapi：给 music.163.com/weapi/* 用 */
export function weapi(payload: unknown): { params: string; encSecKey: string } {
  const text = Buffer.from(JSON.stringify(payload), 'utf8');
  const secretKey = randomKey(16);
  const first = aesEncryptCbcBase64(text, PRESET_KEY);
  const params = aesEncryptCbcBase64(Buffer.from(first, 'utf8'), Buffer.from(secretKey));
  return { params, encSecKey: rsaEncryptNoPadding(secretKey) };
}

/** eapi：给 interface3.music.163.com/eapi/* 用，取播放地址时必须走这个 */
export function eapi(apiPath: string, payload: unknown): { params: string } {
  const json = JSON.stringify(payload);
  const digest = createHash('md5').update(`nobody${apiPath}use${json}md5forencrypt`).digest('hex');
  const data = `${apiPath}-36cd479b6b5-${json}-36cd479b6b5-${digest}`;
  return { params: aesEncryptEcbHex(Buffer.from(data, 'utf8'), EAPI_KEY) };
}

/** 网易云客户端请求要带的固定头部字段 */
export function eapiCookieHeader(userCookie?: string): string {
  const base = [
    'os=pc',
    'appver=8.9.70',
    'osver=',
    `deviceId=${randomKey(16)}`,
    'requestId=' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0'),
  ].join('; ');
  return userCookie ? `${userCookie}; ${base}` : base;
}
