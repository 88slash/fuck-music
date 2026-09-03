import { log } from '../core/logger.js';

const logger = log.child('queue');

export interface QueueJob<T> {
  id: string;
  run: (signal: AbortSignal) => Promise<T>;
}

/**
 * 定容并发队列。
 *
 * 不引第三方库的原因是需求很具体：并发数要能运行时改（用户在设置里调），
 * 单个任务要能单独取消，整批要能一起取消。现成的 p-queue 反而要绕。
 */
export class ConcurrentQueue {
  private readonly pending: QueueJob<unknown>[] = [];
  private readonly running = new Map<string, AbortController>();
  private limit: number;
  private draining = false;

  constructor(limit: number) {
    this.limit = Math.max(1, limit);
  }

  get size(): number {
    return this.pending.length + this.running.size;
  }

  get runningCount(): number {
    return this.running.size;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  setLimit(limit: number): void {
    const next = Math.max(1, Math.floor(limit));
    if (next === this.limit) return;
    this.limit = next;
    logger.debug(`并发数调整为 ${next}`);
    // 放大了就立刻把空位填上
    void this.drain();
  }

  /** 入队。返回的 promise 在该任务结束时 settle */
  add<T>(job: QueueJob<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.pending.push({
        id: job.id,
        run: async (signal) => {
          try {
            const out = await job.run(signal);
            resolve(out);
            return out;
          } catch (err) {
            reject(err);
            throw err;
          }
        },
      });
      void this.drain();
    });
  }

  /** 取消单个任务：在队列里就直接摘掉，正在跑就 abort */
  cancel(id: string): boolean {
    const idx = this.pending.findIndex((j) => j.id === id);
    if (idx >= 0) {
      this.pending.splice(idx, 1);
      return true;
    }
    const ctrl = this.running.get(id);
    if (ctrl) {
      ctrl.abort(new Error('任务被取消'));
      return true;
    }
    return false;
  }

  /** 按前缀批量取消，批次 ID 会编在任务 ID 里 */
  cancelWhere(predicate: (id: string) => boolean): number {
    let n = 0;
    for (let i = this.pending.length - 1; i >= 0; i -= 1) {
      if (predicate(this.pending[i]!.id)) {
        this.pending.splice(i, 1);
        n += 1;
      }
    }
    for (const [id, ctrl] of this.running) {
      if (predicate(id)) {
        ctrl.abort(new Error('任务被取消'));
        n += 1;
      }
    }
    return n;
  }

  clearPending(): number {
    const n = this.pending.length;
    this.pending.length = 0;
    return n;
  }

  private async drain(): Promise<void> {
    // 只允许一个 drain 在跑，否则并发数会被突破
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.running.size < this.limit && this.pending.length > 0) {
        const job = this.pending.shift()!;
        const ctrl = new AbortController();
        this.running.set(job.id, ctrl);

        void job
          .run(ctrl.signal)
          .catch(() => {
            // 失败已经通过 add 的 reject 传给调用方了，这里只是防止 unhandled rejection
          })
          .finally(() => {
            this.running.delete(job.id);
            void this.drain();
          });
      }
    } finally {
      this.draining = false;
    }
  }
}
