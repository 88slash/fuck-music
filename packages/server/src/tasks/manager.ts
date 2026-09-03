import type { Batch, TaskItem, TaskKind, TaskStatus } from '@fm/shared';
import { taskBus } from './bus.js';
import { ConcurrentQueue } from './queue.js';
import { getSettings } from '../core/settings.js';
import { log } from '../core/logger.js';

const logger = log.child('tasks');

/**
 * 任务与批次的中央账本。
 *
 * 状态只放内存：下载任务的价值在于产出的文件，进程重启后重新发起即可，
 * 把队列持久化反而要处理「重启后半个文件怎么办」这类麻烦事。
 * 只保留最近若干条历史，避免长时间运行后内存无上限增长。
 */

const MAX_TASKS = 800;

const tasks = new Map<string, TaskItem>();
const batches = new Map<string, Batch>();

export const downloadQueue = new ConcurrentQueue(getSettings().downloadConcurrency);
export const convertQueue = new ConcurrentQueue(getSettings().convertConcurrency);

export function queueFor(kind: TaskKind): ConcurrentQueue {
  return kind === 'download' ? downloadQueue : convertQueue;
}

/** 设置里改了并发数之后调一次 */
export function syncConcurrency(): void {
  const s = getSettings();
  downloadQueue.setLimit(s.downloadConcurrency);
  convertQueue.setLimit(s.convertConcurrency);
}

/* ------------------------------------------------------------------ *
 * ID
 * ------------------------------------------------------------------ */

let seq = 0;

export function newTaskId(kind: TaskKind, batchId?: string): string {
  seq += 1;
  // 批次 ID 编进任务 ID，取消整批时可以直接按前缀匹配
  return `${kind}:${batchId ?? 'single'}:${seq.toString(36)}`;
}

export function batchIdOf(taskId: string): string | undefined {
  const part = taskId.split(':')[1];
  return part && part !== 'single' ? part : undefined;
}

export function newBatchId(): string {
  return `b${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

/* ------------------------------------------------------------------ *
 * 任务
 * ------------------------------------------------------------------ */

export function createTask(init: Omit<TaskItem, 'createdAt' | 'progress' | 'status'> & { status?: TaskStatus }): TaskItem {
  const task: TaskItem = {
    ...init,
    status: init.status ?? 'queued',
    progress: 0,
    createdAt: Date.now(),
  };
  tasks.set(task.id, task);
  trim();
  taskBus.emitEvent({ type: 'task-update', task });
  return task;
}

export function updateTask(id: string, patch: Partial<TaskItem>): TaskItem | undefined {
  const cur = tasks.get(id);
  if (!cur) return undefined;
  const next: TaskItem = { ...cur, ...patch };
  tasks.set(id, next);
  taskBus.emitEvent({ type: 'task-update', task: next });

  // 终态时同步批次计数
  if (patch.status && isTerminal(patch.status) && !isTerminal(cur.status)) {
    bumpBatch(next);
  }
  return next;
}

/**
 * 进度更新走节流：一首歌几十兆，回调会有几百次，
 * 每次都推 SSE 会把浏览器压满，200ms 一次足够顺滑。
 */
const lastProgressAt = new Map<string, number>();

export function updateProgress(
  id: string,
  data: { progress: number; receivedBytes?: number; totalBytes?: number; speedBps?: number },
): void {
  const cur = tasks.get(id);
  if (!cur) return;
  const next: TaskItem = { ...cur, ...data, progress: Math.max(0, Math.min(100, Math.round(data.progress))) };
  tasks.set(id, next);

  const now = Date.now();
  const last = lastProgressAt.get(id) ?? 0;
  // 到 100% 时必须推一次，否则进度条会停在 99
  if (now - last >= 200 || next.progress >= 100) {
    lastProgressAt.set(id, now);
    taskBus.emitEvent({ type: 'task-update', task: next });
  }
}

export function getTask(id: string): TaskItem | undefined {
  return tasks.get(id);
}

export function listTasks(filter?: { kind?: TaskKind; batchId?: string; status?: TaskStatus }): TaskItem[] {
  let out = [...tasks.values()];
  if (filter?.kind) out = out.filter((t) => t.kind === filter.kind);
  if (filter?.batchId) out = out.filter((t) => t.batchId === filter.batchId);
  if (filter?.status) out = out.filter((t) => t.status === filter.status);
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

export function isTerminal(status: TaskStatus): boolean {
  return status === 'done' || status === 'failed' || status === 'canceled' || status === 'skipped';
}

/** 清掉已结束的任务，前端「清空已完成」用 */
export function clearFinished(kind?: TaskKind): number {
  let n = 0;
  for (const [id, t] of tasks) {
    if (isTerminal(t.status) && (!kind || t.kind === kind)) {
      tasks.delete(id);
      lastProgressAt.delete(id);
      n += 1;
    }
  }
  // 批次里已经没有任务了就一起清掉
  for (const [bid] of batches) {
    if (!listTasks({ batchId: bid }).length) batches.delete(bid);
  }
  emitSnapshot();
  return n;
}

function trim(): void {
  if (tasks.size <= MAX_TASKS) return;
  const finished = [...tasks.values()]
    .filter((t) => isTerminal(t.status))
    .sort((a, b) => (a.finishedAt ?? a.createdAt) - (b.finishedAt ?? b.createdAt));
  let toDrop = tasks.size - MAX_TASKS;
  for (const t of finished) {
    if (toDrop <= 0) break;
    tasks.delete(t.id);
    lastProgressAt.delete(t.id);
    toDrop -= 1;
  }
}

/* ------------------------------------------------------------------ *
 * 批次
 * ------------------------------------------------------------------ */

export function createBatch(init: { id: string; kind: TaskKind; name: string; total: number }): Batch {
  const batch: Batch = { ...init, createdAt: Date.now(), done: 0, failed: 0, skipped: 0 };
  batches.set(batch.id, batch);
  taskBus.emitEvent({ type: 'batch-update', batch });
  return batch;
}

function bumpBatch(task: TaskItem): void {
  if (!task.batchId) return;
  const b = batches.get(task.batchId);
  if (!b) return;
  const next: Batch = {
    ...b,
    done: b.done + (task.status === 'done' ? 1 : 0),
    failed: b.failed + (task.status === 'failed' ? 1 : 0),
    skipped: b.skipped + (task.status === 'skipped' || task.status === 'canceled' ? 1 : 0),
  };
  batches.set(b.id, next);
  taskBus.emitEvent({ type: 'batch-update', batch: next });

  if (next.done + next.failed + next.skipped >= next.total) {
    logger.info(
      `批次「${next.name}」完成：成功 ${next.done}，失败 ${next.failed}，跳过 ${next.skipped}`,
    );
  }
}

export function getBatch(id: string): Batch | undefined {
  return batches.get(id);
}

export function listBatches(): Batch[] {
  return [...batches.values()].sort((a, b) => b.createdAt - a.createdAt);
}

/* ------------------------------------------------------------------ *
 * 取消
 * ------------------------------------------------------------------ */

export function cancelTask(id: string): boolean {
  const task = tasks.get(id);
  if (!task || isTerminal(task.status)) return false;
  queueFor(task.kind).cancel(id);
  updateTask(id, { status: 'canceled', message: '已取消', finishedAt: Date.now() });
  return true;
}

export function cancelBatch(batchId: string): number {
  const batch = batches.get(batchId);
  if (batch) {
    batches.set(batchId, { ...batch, canceled: true });
    taskBus.emitEvent({ type: 'batch-update', batch: { ...batch, canceled: true } });
  }
  let n = 0;
  for (const t of listTasks({ batchId })) {
    if (cancelTask(t.id)) n += 1;
  }
  return n;
}

export function cancelAll(kind?: TaskKind): number {
  let n = 0;
  for (const t of listTasks(kind ? { kind } : undefined)) {
    if (cancelTask(t.id)) n += 1;
  }
  return n;
}

/* ------------------------------------------------------------------ *
 * 快照：SSE 刚连上时先推一份全量
 * ------------------------------------------------------------------ */

export function snapshot(): { tasks: TaskItem[]; batches: Batch[] } {
  return { tasks: listTasks(), batches: listBatches() };
}

export function emitSnapshot(): void {
  const { tasks: t, batches: b } = snapshot();
  taskBus.emitEvent({ type: 'snapshot', tasks: t, batches: b });
}
