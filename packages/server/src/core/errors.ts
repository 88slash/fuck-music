/** 统一的业务错误，带上给用户看的提示 */
export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly hint?: string;

  constructor(code: string, message: string, opts: { status?: number; hint?: string; cause?: unknown } = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'AppError';
    this.code = code;
    this.status = opts.status ?? 400;
    if (opts.hint) this.hint = opts.hint;
  }
}

export const Errors = {
  badRequest: (message: string, hint?: string) =>
    new AppError('BAD_REQUEST', message, { status: 400, ...(hint ? { hint } : {}) }),

  notFound: (message: string, hint?: string) =>
    new AppError('NOT_FOUND', message, { status: 404, ...(hint ? { hint } : {}) }),

  unsupported: (message: string, hint?: string) =>
    new AppError('UNSUPPORTED', message, { status: 400, ...(hint ? { hint } : {}) }),

  upstream: (message: string, hint?: string, cause?: unknown) =>
    new AppError('UPSTREAM_ERROR', message, { status: 502, ...(hint ? { hint } : {}), cause }),

  unauthorized: (message = '访问未授权或凭证已失效', hint?: string) =>
    new AppError('UNAUTHORIZED', message, {
      status: 401,
      hint: hint ?? '请输入正确的访问密码重新登录。',
    }),

  needAuth: (message: string, hint?: string) =>
    new AppError('NEED_AUTH', message, {
      status: 401,
      hint: hint ?? '这个资源需要平台登录态，请在「设置 - 平台 Cookie」里填入对应平台的 Cookie 后重试。',
    }),

  noAudioSource: (message: string) =>
    new AppError('NO_AUDIO_SOURCE', message, {
      status: 404,
      hint: '没有可用音源。可以在「设置 - 音源插件」里添加自己的解析服务，或开启跨平台匹配去其它平台找同一首歌。',
    }),

  ffmpegMissing: () =>
    new AppError('FFMPEG_MISSING', '找不到可用的 ffmpeg', {
      status: 500,
      hint: '安装 ffmpeg（macOS: brew install ffmpeg）或在「设置」里手动指定 ffmpeg 可执行文件路径。',
    }),

  internal: (message: string, cause?: unknown) =>
    new AppError('INTERNAL', message, { status: 500, cause }),
};

export function toApiError(err: unknown): { code: string; message: string; hint?: string; status: number } {
  if (err instanceof AppError) {
    return {
      code: err.code,
      message: err.message,
      ...(err.hint ? { hint: err.hint } : {}),
      status: err.status,
    };
  }
  if (err instanceof Error) {
    return { code: 'INTERNAL', message: err.message, status: 500 };
  }
  return { code: 'INTERNAL', message: String(err), status: 500 };
}
