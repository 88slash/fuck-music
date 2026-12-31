import { useEffect, useMemo, useRef, useState } from 'react';
import type { Batch, Quality, TaskEvent, TaskItem, Track } from '@fm/shared';
import { downloadTrackToClient } from './dir-handle.ts';
import { getLocalCustomSettings } from './local-settings.ts';
import { withAuthToken } from './auth-token.ts';

/**
 * 任务状态订阅与客户端任务管理。
 *
 * 1. 服务端任务走 SSE 同步快照与事件。
 * 2. 客户端直接下载到本地的任务（File System Access API）由 clientTaskManager 管理。
 * 3. useTaskStream 聚合两端任务，向整个 UI 提供统一的任务进度与列表视图。
 */

interface ClientTaskContext {
  task: TaskItem;
  options: {
    quality?: Quality;
    playlistName?: string;
    dirHandle?: FileSystemDirectoryHandle | null;
  };
  index?: number;
  abortController?: AbortController;
}

class ClientTaskManager {
  private tasks = new Map<string, TaskItem>();
  private batches = new Map<string, Batch>();
  private contexts = new Map<string, ClientTaskContext>();
  private listeners = new Set<() => void>();
  private activeWorkers = 0;

  getTasksMap(): Map<string, TaskItem> {
    return this.tasks;
  }

  getBatchesMap(): Map<string, Batch> {
    return this.batches;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    for (const fn of this.listeners) {
      fn();
    }
  }

  /**
   * 启动批量/单首下载任务
   */
  async startDownloadTasks(
    tracks: Track[],
    options: {
      quality?: Quality;
      playlistName?: string;
      dirHandle?: FileSystemDirectoryHandle | null;
    } = {},
  ): Promise<string> {
    if (tracks.length === 0) return '';

    const batchId = `client-batch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const now = Date.now();

    const batch: Batch = {
      id: batchId,
      kind: 'download',
      name: options.playlistName
        ? `下载「${options.playlistName}」`
        : tracks.length === 1
          ? `下载《${tracks[0]!.title}》`
          : `批量下载 ${tracks.length} 首`,
      createdAt: now,
      total: tracks.length,
      done: 0,
      failed: 0,
      skipped: 0,
    };
    this.batches.set(batchId, batch);

    tracks.forEach((track, idx) => {
      const taskId = `client-task-${now}-${idx}-${Math.random().toString(36).slice(2, 7)}`;
      const artistStr = (track.artists || []).join('、') || '群星';
      const taskItem: TaskItem = {
        id: taskId,
        batchId,
        kind: 'download',
        status: 'queued',
        label: `${artistStr} - ${track.title}`,
        progress: 0,
        createdAt: now + idx,
        track,
      };

      this.tasks.set(taskId, taskItem);
      this.contexts.set(taskId, { task: taskItem, options, index: idx + 1 });
    });

    this.notify();
    this.processQueue();
    return batchId;
  }

  /** 从任务池中认领下一个排队中的任务，立即锁定为 resolving 状态防并发竞争 */
  private claimNextQueuedTask(): { task: TaskItem; ctx: ClientTaskContext } | null {
    for (const [id, task] of this.tasks.entries()) {
      if (task.status === 'queued') {
        const ctx = this.contexts.get(id);
        if (!ctx || !task.track) {
          task.status = 'failed';
          task.error = '任务上下文丢失';
          continue;
        }
        task.status = 'resolving';
        task.startedAt = Date.now();
        task.message = '正在解析音源...';
        return { task, ctx };
      }
    }
    return null;
  }

  /**
   * 并发队列调度器：读取设置中的 downloadConcurrency 并行拉起 worker 处理
   */
  private processQueue(): void {
    const custom = getLocalCustomSettings();
    const maxConcurrency = Math.max(1, Math.min(12, custom.downloadConcurrency || 3));

    while (this.activeWorkers < maxConcurrency) {
      const claimed = this.claimNextQueuedTask();
      if (!claimed) break;

      this.activeWorkers++;
      this.notify();

      void this.runTaskWorker(claimed.task, claimed.ctx).finally(() => {
        this.activeWorkers--;
        this.processQueue();
      });
    }
  }

  /**
   * 单个任务 Worker，支持失败自动重试、同名跳过处理与进度回调
   */
  private async runTaskWorker(task: TaskItem, ctx: ClientTaskContext): Promise<void> {
    const custom = getLocalCustomSettings();
    const maxRetries = Math.max(0, custom.retries || 0);
    const abortCtrl = new AbortController();
    ctx.abortController = abortCtrl;

    try {
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (abortCtrl.signal.aborted) {
          task.status = 'canceled';
          task.message = '已取消';
          task.speedBps = 0;
          this.updateBatchCount(task.batchId, 'skipped');
          return;
        }

        if (attempt > 0) {
          task.status = 'resolving';
          task.message = `正在第 ${attempt} 次重试...`;
          this.notify();
          await new Promise((r) => setTimeout(r, 600));
          if (abortCtrl.signal.aborted) return;
        }

        try {
          const effectiveQuality = ctx.options.quality || custom.preferredQuality;
          const res = await downloadTrackToClient(
            task.track!,
            effectiveQuality,
            ctx.options.dirHandle,
            {
              index: ctx.index,
              playlistName: ctx.options.playlistName,
              signal: abortCtrl.signal,
              onProgress: (progress, receivedBytes, totalBytes, speedBps) => {
                task.status = 'running';
                task.progress = progress;
                task.receivedBytes = receivedBytes;
                task.totalBytes = totalBytes;
                task.speedBps = speedBps;
                task.message = '正在下载保存到本地...';
                this.notify();
              },
            },
          );

          if (abortCtrl.signal.aborted) {
            task.status = 'canceled';
            task.message = '已取消';
            task.speedBps = 0;
            this.updateBatchCount(task.batchId, 'skipped');
            return;
          }

          if (res.skipped) {
            task.status = 'skipped';
            task.finishedAt = Date.now();
            task.outputPath = res.filename;
            task.message = '同名文件已存在，已跳过';
            task.speedBps = 0;
            this.updateBatchCount(task.batchId, 'skipped');
            return;
          }

          if (res.ok) {
            task.status = 'done';
            task.progress = 100;
            task.finishedAt = Date.now();
            task.outputPath = res.filename;
            task.message = '已保存到电脑本地';
            task.speedBps = 0;
            this.updateBatchCount(task.batchId, 'done');
            return;
          }

          // 如果失败且仍有重试机会，进入下一次循环
          if (attempt < maxRetries) {
            continue;
          }

          task.status = 'failed';
          task.finishedAt = Date.now();
          task.error = res.error || '下载失败';
          task.message = '音源不可用或下载异常';
          task.speedBps = 0;
          this.updateBatchCount(task.batchId, 'failed');
          return;
        } catch (err: any) {
          if (abortCtrl.signal.aborted || err?.message === '已取消下载') {
            task.status = 'canceled';
            task.message = '已取消';
            task.speedBps = 0;
            this.updateBatchCount(task.batchId, 'skipped');
            return;
          }

          if (attempt < maxRetries) {
            continue;
          }

          task.status = 'failed';
          task.finishedAt = Date.now();
          task.error = err?.message || '下载异常';
          task.speedBps = 0;
          this.updateBatchCount(task.batchId, 'failed');
          return;
        }
      }
    } finally {
      ctx.abortController = undefined;
      this.notify();
    }
  }

  private updateBatchCount(batchId?: string, field?: 'done' | 'failed' | 'skipped'): void {
    if (!batchId || !field) return;
    const batch = this.batches.get(batchId);
    if (batch) {
      batch[field] = (batch[field] || 0) + 1;
    }
  }

  cancelTask(id: string): void {
    const task = this.tasks.get(id);
    if (!task) return;

    if (task.status === 'queued') {
      task.status = 'canceled';
      task.message = '已取消';
      this.updateBatchCount(task.batchId, 'skipped');
      this.notify();
    } else if (task.status === 'running' || task.status === 'resolving') {
      const ctx = this.contexts.get(id);
      ctx?.abortController?.abort();
      task.status = 'canceled';
      task.message = '已取消';
      task.speedBps = 0;
      this.updateBatchCount(task.batchId, 'skipped');
      this.notify();
    }
  }

  cancelAll(): void {
    for (const [id, task] of this.tasks.entries()) {
      if (task.status === 'queued') {
        task.status = 'canceled';
        task.message = '已取消';
        this.updateBatchCount(task.batchId, 'skipped');
      } else if (task.status === 'running' || task.status === 'resolving') {
        const ctx = this.contexts.get(id);
        ctx?.abortController?.abort();
        task.status = 'canceled';
        task.message = '已取消';
        task.speedBps = 0;
        this.updateBatchCount(task.batchId, 'skipped');
      }
    }
    this.notify();
  }

  clearFinished(): void {
    for (const [id, task] of this.tasks.entries()) {
      if (
        task.status === 'done' ||
        task.status === 'failed' ||
        task.status === 'canceled' ||
        task.status === 'skipped'
      ) {
        this.tasks.delete(id);
        this.contexts.delete(id);
      }
    }

    for (const [bId, b] of this.batches.entries()) {
      if (b.done + b.failed + b.skipped >= b.total) {
        this.batches.delete(bId);
      }
    }
    this.notify();
  }

  retryTask(id: string): void {
    const task = this.tasks.get(id);
    if (!task) return;
    task.status = 'queued';
    task.progress = 0;
    task.error = undefined;
    task.message = undefined;
    this.notify();
    void this.processQueue();
  }

  retryFailed(): void {
    let hasFailed = false;
    for (const task of this.tasks.values()) {
      if (task.status === 'failed') {
        task.status = 'queued';
        task.progress = 0;
        task.error = undefined;
        task.message = undefined;
        hasFailed = true;
      }
    }
    if (hasFailed) {
      this.notify();
      void this.processQueue();
    }
  }
}

export const clientTaskManager = new ClientTaskManager();

export interface TaskState {
  tasks: TaskItem[];
  batches: Batch[];
  logs: { level: 'info' | 'warn' | 'error'; text: string; at: number }[];
  connected: boolean;
}

const MAX_LOGS = 200;

export function useTaskStream(): TaskState {
  const [serverTasks, setServerTasks] = useState<Map<string, TaskItem>>(new Map());
  const [serverBatches, setServerBatches] = useState<Map<string, Batch>>(new Map());
  const [clientTasks, setClientTasks] = useState<Map<string, TaskItem>>(() => new Map(clientTaskManager.getTasksMap()));
  const [clientBatches, setClientBatches] = useState<Map<string, Batch>>(() => new Map(clientTaskManager.getBatchesMap()));
  const [logs, setLogs] = useState<TaskState['logs']>([]);
  const [connected, setConnected] = useState(false);
  const retryRef = useRef(0);

  useEffect(() => {
    return clientTaskManager.subscribe(() => {
      setClientTasks(new Map(clientTaskManager.getTasksMap()));
      setClientBatches(new Map(clientTaskManager.getBatchesMap()));
    });
  }, []);

  useEffect(() => {
    let source: EventSource | null = null;
    let retryTimer: number | undefined;
    let disposed = false;

    const connect = (): void => {
      if (disposed) return;
      source = new EventSource(withAuthToken('/api/tasks/stream'));

      source.onopen = () => {
        setConnected(true);
        retryRef.current = 0;
      };

      source.onmessage = (ev) => {
        let event: TaskEvent;
        try {
          event = JSON.parse(ev.data as string) as TaskEvent;
        } catch {
          return;
        }

        switch (event.type) {
          case 'snapshot':
            setServerTasks(new Map(event.tasks.map((t) => [t.id, t])));
            setServerBatches(new Map(event.batches.map((b) => [b.id, b])));
            break;
          case 'task-update':
            setServerTasks((prev) => {
              const next = new Map(prev);
              next.set(event.task.id, event.task);
              return next;
            });
            break;
          case 'batch-update':
            setServerBatches((prev) => {
              const next = new Map(prev);
              next.set(event.batch.id, event.batch);
              return next;
            });
            break;
          case 'log':
            setLogs((prev) => [{ level: event.level, text: event.text, at: event.at }, ...prev].slice(0, MAX_LOGS));
            break;
        }
      };

      source.onerror = () => {
        setConnected(false);
        source?.close();
        // 指数退避重连，上限 8 秒：后端重启时前端能自己接回来
        retryRef.current = Math.min(retryRef.current + 1, 5);
        const delay = Math.min(8000, 400 * 2 ** retryRef.current);
        retryTimer = window.setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      disposed = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      source?.close();
    };
  }, []);

  // 聚合服务端和客户端任务，按创建时间正序，批次按时间倒序
  const taskList = useMemo(() => {
    const combined = [...serverTasks.values(), ...clientTasks.values()];
    return combined.sort((a, b) => a.createdAt - b.createdAt);
  }, [serverTasks, clientTasks]);

  const batchList = useMemo(() => {
    const combined = [...serverBatches.values(), ...clientBatches.values()];
    return combined.sort((a, b) => b.createdAt - a.createdAt);
  }, [serverBatches, clientBatches]);

  return { tasks: taskList, batches: batchList, logs, connected };
}

/* ------------------------------------------------------------------ *
 * 派生统计
 * ------------------------------------------------------------------ */

export interface TaskSummary {
  active: number;
  queued: number;
  done: number;
  failed: number;
  skipped: number;
  total: number;
  /** 整体进度 0-100，没有任务时为 0 */
  percent: number;
  /** 所有正在跑的任务的速度之和 */
  speedBps: number;
  hasActivity: boolean;
}

export function summarize(tasks: TaskItem[], kind?: 'download' | 'convert'): TaskSummary {
  const list = kind ? tasks.filter((t) => t.kind === kind) : tasks;

  let active = 0;
  let queued = 0;
  let done = 0;
  let failed = 0;
  let skipped = 0;
  let progressSum = 0;
  let speedBps = 0;

  for (const t of list) {
    switch (t.status) {
      case 'queued':
        queued += 1;
        break;
      case 'resolving':
      case 'running':
        active += 1;
        speedBps += t.speedBps ?? 0;
        progressSum += t.progress;
        break;
      case 'done':
        done += 1;
        progressSum += 100;
        break;
      case 'failed':
        failed += 1;
        progressSum += 100;
        break;
      case 'skipped':
      case 'canceled':
        skipped += 1;
        progressSum += 100;
        break;
    }
  }

  const total = list.length;
  return {
    active,
    queued,
    done,
    failed,
    skipped,
    total,
    percent: total > 0 ? Math.round(progressSum / total) : 0,
    speedBps,
    hasActivity: active + queued > 0,
  };
}

export function isTerminal(status: TaskItem['status']): boolean {
  return status === 'done' || status === 'failed' || status === 'canceled' || status === 'skipped';
}

export const STATUS_LABEL: Record<TaskItem['status'], string> = {
  queued: '排队中',
  resolving: '找音源',
  running: '进行中',
  done: '完成',
  failed: '失败',
  canceled: '已取消',
  skipped: '已跳过',
};

export const STATUS_COLOR: Record<TaskItem['status'], string> = {
  queued: 'var(--text-tertiary)',
  resolving: 'var(--warn)',
  running: 'var(--accent)',
  done: 'var(--ok)',
  failed: 'var(--danger)',
  canceled: 'var(--text-tertiary)',
  skipped: 'var(--text-tertiary)',
};
