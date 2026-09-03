import { EventEmitter } from 'node:events';
import type { TaskEvent } from '@fm/shared';

/**
 * 任务事件总线。
 * 队列往这里发，SSE 端点从这里收，两边互不认识。
 */
class TaskBus extends EventEmitter {
  emitEvent(event: TaskEvent): void {
    this.emit('event', event);
  }

  subscribe(listener: (event: TaskEvent) => void): () => void {
    this.on('event', listener);
    return () => this.off('event', listener);
  }
}

// 同时开多个浏览器标签页会挂多个监听器，把上限抬高避免 Node 警告
export const taskBus = new TaskBus();
taskBus.setMaxListeners(64);

export function emitLog(level: 'info' | 'warn' | 'error', text: string): void {
  taskBus.emitEvent({ type: 'log', level, text, at: Date.now() });
}
