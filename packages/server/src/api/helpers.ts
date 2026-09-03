import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ZodType } from 'zod';
import type { ApiResponse } from '@fm/shared';
import { Errors, toApiError } from '../core/errors.js';
import { log } from '../core/logger.js';

const logger = log.child('api');

export function ok<T>(data: T): ApiResponse<T> {
  return { ok: true, data };
}

/**
 * 统一的处理器包装。
 * 把所有异常收敛成 { ok:false, error:{ code, message, hint } }，
 * 前端只需要认这一种失败形状，不用对每个接口做特判。
 */
export function handler<T>(
  fn: (req: FastifyRequest, reply: FastifyReply) => Promise<T> | T,
): (req: FastifyRequest, reply: FastifyReply) => Promise<void> {
  return async (req, reply) => {
    try {
      const data = await fn(req, reply);
      // 处理器自己接管了响应（比如 SSE 或文件下载）时不要再写一遍
      if (reply.sent) return;
      await reply.send(ok(data));
    } catch (err) {
      const e = toApiError(err);
      if (e.status >= 500) logger.error(`${req.method} ${req.url} →`, err);
      else logger.debug(`${req.method} ${req.url} → ${e.code}: ${e.message}`);

      await reply.status(e.status).send({
        ok: false,
        error: { code: e.code, message: e.message, ...(e.hint ? { hint: e.hint } : {}) },
      } satisfies ApiResponse<never>);
    }
  };
}

/** 用 zod 校验并返回强类型结果，失败时抛出带字段说明的 400 */
export function parse<S extends ZodType>(schema: S, input: unknown): S['_output'] {
  const res = schema.safeParse(input);
  if (res.success) return res.data;

  // 只报第一个问题，一次性把所有校验错误糊给用户反而看不清重点
  const first = res.error.issues[0];
  const path = first?.path.join('.');
  const detail = first ? `${path ? `${path}: ` : ''}${first.message}` : '参数不合法';
  const extra = res.error.issues.length > 1 ? `（还有 ${res.error.issues.length - 1} 处问题）` : '';
  throw Errors.badRequest(`请求参数有问题 —— ${detail}${extra}`);
}
