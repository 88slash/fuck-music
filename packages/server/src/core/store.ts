import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DATA_DIR } from './paths.js';
import { log } from './logger.js';

/**
 * 极简 JSON 持久化。
 *
 * 选它而不是 SQLite 的原因：数据量就是几百到几千条歌曲记录，
 * 全量读进内存完全够用，还能省掉 native 模块编译，用户 clone 下来直接能跑。
 * 写入走「临时文件 + rename」，避免进程被 kill 时留下半截文件。
 */
export class JsonStore<T> {
  private readonly file: string;
  private cache: T;
  private writeTimer: NodeJS.Timeout | null = null;
  private readonly logger = log.child('store');

  constructor(
    name: string,
    private readonly fallback: () => T,
  ) {
    this.file = join(DATA_DIR, `${name}.json`);
    this.cache = this.load();
  }

  private load(): T {
    try {
      if (!existsSync(this.file)) return this.fallback();
      const raw = readFileSync(this.file, 'utf8');
      if (!raw.trim()) return this.fallback();
      return JSON.parse(raw) as T;
    } catch (err) {
      this.logger.warn(`读取 ${this.file} 失败，改用默认值：`, err);
      return this.fallback();
    }
  }

  get(): T {
    return this.cache;
  }

  set(value: T): void {
    this.cache = value;
    this.scheduleWrite();
  }

  update(fn: (current: T) => T): T {
    this.cache = fn(this.cache);
    this.scheduleWrite();
    return this.cache;
  }

  /** 攒 200ms 再落盘，避免批量操作时反复写文件 */
  private scheduleWrite(): void {
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      this.flush();
    }, 200);
    this.writeTimer.unref?.();
  }

  flush(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.cache, null, 2), 'utf8');
      renameSync(tmp, this.file);
    } catch (err) {
      this.logger.error(`写入 ${this.file} 失败：`, err);
    }
  }
}
