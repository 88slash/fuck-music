import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { handler, parse } from './helpers.js';
import { Errors } from '../core/errors.js';
import {
  extractRequestToken,
  isAuthEnabled,
  issueAccessToken,
  verifyAccessPassword,
  verifyAccessToken,
} from '../core/auth.js';

/** 访问门禁与连通性探活路由 */
export function registerAuthRoutes(app: FastifyInstance): void {
  /** 轻量无敏感信息探活，供客户端检测服务地址是否可达与是否启用门禁 */
  app.get(
    '/api/ping',
    handler(() => ({
      ok: true,
      service: 'fuck-music',
      authEnabled: isAuthEnabled(),
      serverTime: Date.now(),
    })),
  );

  /** 查询当前门禁开关及当前请求 Token 是否有效 */
  app.get(
    '/api/auth/status',
    handler((req) => {
      const enabled = isAuthEnabled();
      const token = extractRequestToken(req);
      return {
        enabled,
        authenticated: !enabled || verifyAccessToken(token),
      };
    }),
  );

  /** 使用访问密码换取长期 HMAC Token */
  app.post(
    '/api/auth/login',
    handler((req) => {
      if (!isAuthEnabled()) {
        return { enabled: false, token: '', expiresAt: 0 };
      }

      const body = parse(
        z.object({
          password: z.string().trim().min(1, '请输入访问密码'),
        }),
        req.body,
      );

      if (!verifyAccessPassword(body.password)) {
        throw Errors.unauthorized('访问密码错误', '请核对门禁访问密码后重试。');
      }

      const issued = issueAccessToken(body.password);
      return {
        enabled: true,
        token: issued.token,
        expiresAt: issued.expiresAt,
      };
    }),
  );
}
