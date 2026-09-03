import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { log } from './logger.js';

const logger = log.child('exec');

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface ExecOptions {
  args: string[];
  /** 毫秒，默认 120000 */
  timeout?: number;
  signal?: AbortSignal;
  /** 逐行接收 stderr，ffmpeg 的进度就走这里 */
  onStderrLine?: (line: string) => void;
  onStdoutLine?: (line: string) => void;
  cwd?: string;
  env?: Record<string, string>;
  /** stdout 最多保留多少字节，防止意外吃满内存 */
  maxStdout?: number;
}

/**
 * 跑一个外部命令并收集输出。
 *
 * 参数一律以数组传入，不拼 shell 字符串 —— 歌名里带引号、分号、反引号的情况太常见，
 * 拼字符串迟早会出命令注入或参数被截断的问题。
 */
export function run(cmd: string, opts: ExecOptions): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, opts.args, {
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      // 显式关闭 shell，参数不会被二次解析
      shell: false,
    });

    const maxStdout = opts.maxStdout ?? 64 * 1024 * 1024;
    let stdout = '';
    let stderr = '';
    let outTail = '';
    let errTail = '';
    let settled = false;

    const timer = opts.timeout
      ? setTimeout(() => {
          logger.warn(`${cmd} 超时 ${opts.timeout}ms，终止进程`);
          child.kill('SIGKILL');
        }, opts.timeout)
      : null;

    const onAbort = () => child.kill('SIGKILL');
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length < maxStdout) stdout += chunk;
      if (opts.onStdoutLine) {
        outTail += chunk;
        const lines = outTail.split(/\r?\n/);
        outTail = lines.pop() ?? '';
        for (const l of lines) opts.onStdoutLine(l);
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      // stderr 只留尾部，ffmpeg 的进度输出量很大
      stderr = (stderr + chunk).slice(-16_384);
      if (opts.onStderrLine) {
        errTail += chunk;
        // ffmpeg 用 \r 刷新进度行，两种换行都要切
        const lines = errTail.split(/[\r\n]/);
        errTail = lines.pop() ?? '';
        for (const l of lines) if (l.trim()) opts.onStderrLine(l);
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (outTail && opts.onStdoutLine) opts.onStdoutLine(outTail);
      if (errTail.trim() && opts.onStderrLine) opts.onStderrLine(errTail);
      resolve({ code, stdout, stderr });
    });
  });
}

/** 在 PATH 里找可执行文件；给了绝对路径就直接校验存在性 */
export async function which(cmd: string): Promise<string | null> {
  if (cmd.includes('/')) return existsSync(cmd) ? cmd : null;
  try {
    const res = await run(process.platform === 'win32' ? 'where' : 'which', {
      args: [cmd],
      timeout: 5_000,
    });
    const first = res.stdout.split(/\r?\n/).find((l) => l.trim());
    return res.code === 0 && first ? first.trim() : null;
  } catch {
    return null;
  }
}
