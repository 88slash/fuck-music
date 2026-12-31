import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FastifyRequest } from 'fastify';
import { DATA_DIR } from './paths.js';
import { log } from './logger.js';

const logger = log.child('auth');

/** 默认兼容现有门禁密码，生产建议通过环境变量 FM_ACCESS_PASSWORDS 覆盖 */
const DEFAULT_PASSWORDS = ['yjnb888', '19146717279', '15613233830'];

/** Token 默认有效期 180 天，重启服务不失效（依赖持久化密钥） */
const TOKEN_TTL_MS = 180 * 24 * 60 * 60 * 1000;

interface TokenPayload {
  v: 1;
  iat: number;
  exp: number;
  /** 签发时对应密码的截断哈希：密码从配置中移除后旧 Token 立即失效 */
  ph: string;
}

let cachedSecret: Buffer | null = null;

export function isAuthEnabled(): boolean {
  const flag = (process.env.FM_AUTH_DISABLED ?? '').trim().toLowerCase();
  if (flag === '1' || flag === 'true' || flag === 'yes') return false;
  return getAllowedPasswords().length > 0;
}

export function getAllowedPasswords(): string[] {
  const envRaw = process.env.FM_ACCESS_PASSWORDS;
  if (envRaw !== undefined) {
    return envRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return DEFAULT_PASSWORDS;
}

function getSecret(): Buffer {
  if (cachedSecret) return cachedSecret;

  const envSecret = process.env.FM_AUTH_SECRET?.trim();
  if (envSecret) {
    cachedSecret = createHash('sha256').update(envSecret).digest();
    return cachedSecret;
  }

  const secretFile = join(DATA_DIR, '.auth-secret');
  try {
    if (existsSync(secretFile)) {
      const hex = readFileSync(secretFile, 'utf8').trim();
      if (hex.length >= 32) {
        cachedSecret = Buffer.from(hex, 'hex');
        return cachedSecret;
      }
    }
    const generated = randomBytes(32);
    mkdirSync(dirname(secretFile), { recursive: true });
    writeFileSync(secretFile, generated.toString('hex'), { mode: 0o600 });
    cachedSecret = generated;
    return cachedSecret;
  } catch (err) {
    logger.warn('持久化鉴权密钥失败，回退为进程级临时密钥:', err);
    cachedSecret = randomBytes(32);
    return cachedSecret;
  }
}

function passwordHash(pwd: string): string {
  return createHash('sha256').update(`fm-pwd:${pwd}`).digest('hex').slice(0, 16);
}

function safeStrEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export function verifyAccessPassword(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  return getAllowedPasswords().some((p) => safeStrEqual(p, trimmed));
}

export function issueAccessToken(password: string): { token: string; expiresAt: number } {
  const now = Date.now();
  const expiresAt = now + TOKEN_TTL_MS;
  const payload: TokenPayload = {
    v: 1,
    iat: now,
    exp: expiresAt,
    ph: passwordHash(password.trim()),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', getSecret()).update(encoded).digest('base64url');
  return { token: `${encoded}.${sig}`, expiresAt };
}

export function verifyAccessToken(token: string | undefined | null): boolean {
  if (!isAuthEnabled()) return true;
  if (!token) return false;

  const dot = token.indexOf('.');
  if (dot <= 0 || dot >= token.length - 1) return false;

  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = createHmac('sha256', getSecret()).update(encoded).digest('base64url');
  if (!safeStrEqual(sig, expectedSig)) return false;

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<TokenPayload>;
    if (payload.v !== 1 || typeof payload.exp !== 'number' || typeof payload.ph !== 'string') {
      return false;
    }
    if (Date.now() > payload.exp) return false;

    const validHashes = new Set(getAllowedPasswords().map(passwordHash));
    return validHashes.has(payload.ph);
  } catch {
    return false;
  }
}

/**
 * 从请求提取鉴权凭证：
 * 1. X-FM-Token 请求头
 * 2. Authorization: Bearer <token>
 * 3. Query 参数 ?token=<token>（用于 EventSource / audio src / 原生下载流）
 */
export function extractRequestToken(req: FastifyRequest): string | undefined {
  const headerToken = req.headers['x-fm-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }

  const authz = req.headers.authorization;
  if (typeof authz === 'string') {
    const m = /^Bearer\s+(.+)$/i.exec(authz.trim());
    if (m?.[1]) return m[1].trim();
  }

  const q = req.query as Record<string, unknown> | undefined;
  if (q && typeof q.token === 'string' && q.token.trim()) {
    return q.token.trim();
  }

  return undefined;
}
