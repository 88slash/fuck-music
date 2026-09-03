import { useEffect, useMemo, useRef, useState } from 'react';
import type { Batch, TaskEvent, TaskItem } from '@fm/shared';

/**
 * 任务状态订阅。
 *
 * 走 SSE 而不是轮询：下载进度一秒要更新好几次，轮询要么太慢要么太费。
 * 服务端在连上时先推一份全量快照，所以刷新页面不会丢状态。
 */

export interface TaskState {
  tasks: TaskItem[];
  batches: Batch[];
  logs: { level: 'info' | 'warn' | 'error'; text: string; at: number }[];
  connected: boolean;
}

const MAX_LOGS = 200;

export function useTaskStream(): TaskState {
  const [tasks, setTasks] = useState<Map<string, TaskItem>>(new Map());
  const [batches, setBatches] = useState<Map<string, Batch>>(new Map());
  const [logs, setLogs] = useState<TaskState['logs']>([]);
  const [connected, setConnected] = useState(false);
  const retryRef = useRef(0);

  useEffect(() => {
    let source: EventSource | null = null;
    let retryTimer: number | undefined;
    let disposed = false;

    const connect = (): void => {
      if (disposed) return;
      source = new EventSource('/api/tasks/stream');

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
            setTasks(new Map(event.tasks.map((t) => [t.id, t])));
            setBatches(new Map(event.batches.map((b) => [b.id, b])));
            break;
          case 'task-update':
            setTasks((prev) => {
              const next = new Map(prev);
              next.set(event.task.id, event.task);
              return next;
            });
            break;
          case 'batch-update':
            setBatches((prev) => {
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

  // 任务按创建时间正序，批次按时间倒序（最新的批次在最上面）
  const taskList = useMemo(
    () => [...tasks.values()].sort((a, b) => a.createdAt - b.createdAt),
    [tasks],
  );
  const batchList = useMemo(
    () => [...batches.values()].sort((a, b) => b.createdAt - a.createdAt),
    [batches],
  );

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
