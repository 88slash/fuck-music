import { homedir } from 'node:os';
import { resolve, isAbsolute, join, dirname } from 'node:path';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * 找到 monorepo 根目录。
 *
 * 不能用 process.cwd()：`npm run dev -w @fm/server` 会把工作目录切到 packages/server，
 * 而直接 `node packages/server/dist/index.js` 又是在仓库根。两种启动方式如果落到
 * 不同的 data 目录，用户会发现「设置和歌单莫名其妙消失了」。
 * 所以从当前文件往上找带 workspaces 字段的 package.json，结果与启动方式无关。
 */
function findProjectRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i += 1) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        const parsed = JSON.parse(readFileSync(pkg, 'utf8')) as { workspaces?: unknown };
        if (parsed.workspaces) return dir;
      } catch {
        /* 读不了就继续往上 */
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

export const PROJECT_ROOT = findProjectRoot();

/**
 * 所有运行期数据默认落在项目根的 data/ 下，方便整体备份或删除。
 * 想放到别处就设 FM_DATA_DIR 环境变量。
 */
export const DATA_DIR = process.env.FM_DATA_DIR
  ? expandHome(process.env.FM_DATA_DIR)
  : join(PROJECT_ROOT, 'data');

export const DEFAULT_DOWNLOAD_DIR = join(DATA_DIR, 'downloads');
export const DEFAULT_CONVERT_DIR = join(DATA_DIR, 'converted');
export const CACHE_DIR = join(DATA_DIR, 'cache');
export const TMP_DIR = join(DATA_DIR, 'tmp');
export const SYNC_DIR = join(DATA_DIR, 'sync');
export const PREPARED_DIR = join(TMP_DIR, 'prepared');

/** 把开头的 ~ 展开成用户主目录 */
export function expandHome(p: string): string {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return join(homedir(), p.slice(2));
  return isAbsolute(p) ? p : resolve(process.cwd(), p);
}

export function ensureDirs(): void {
  for (const dir of [DATA_DIR, DEFAULT_DOWNLOAD_DIR, DEFAULT_CONVERT_DIR, CACHE_DIR, TMP_DIR, SYNC_DIR, PREPARED_DIR]) {
    mkdirSync(dir, { recursive: true });
  }
}
