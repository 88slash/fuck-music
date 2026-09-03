import { useMemo, useState } from 'react';
import type { TaskItem } from '@fm/shared';
import { formatBytes, formatSpeed } from '@fm/shared';
import { api, ApiError } from '../lib/api.ts';
import { STATUS_COLOR, STATUS_LABEL, summarize, type TaskState } from '../lib/tasks.ts';
import { Button, Chip, Dot, IconButton, Progress, Tag, useToast, cx } from '../ui/base.tsx';
import { IconChevronDown, IconClose, IconRefresh, IconTrash } from '../ui/icons.tsx';

/**
 * 底部任务条。
 *
 * 收起时只有一行：几个在跑、整体进度、当前速度。
 * 展开后是完整任务列表，带失败原因和产物路径。
 * 做成常驻底栏而不是独立页面，是因为下载和转码总是「一边跑一边继续挑歌」，
 * 不该为了看进度离开当前页面。
 */

type Filter = 'all' | 'active' | 'failed' | 'done';

export function TaskDock({
  state,
  expanded,
  onToggle,
}: {
  state: TaskState;
  expanded: boolean;
  onToggle: (next: boolean) => void;
}): React.ReactElement | null {
  const toast = useToast();
  const [filter, setFilter] = useState<Filter>('all');
  const [kind, setKind] = useState<'all' | 'download' | 'convert'>('all');

  const all = summarize(state.tasks);
  const dl = summarize(state.tasks, 'download');
  const cv = summarize(state.tasks, 'convert');

  const visible = useMemo(() => {
    let list = state.tasks;
    if (kind !== 'all') list = list.filter((t) => t.kind === kind);
    if (filter === 'active') list = list.filter((t) => t.status === 'running' || t.status === 'resolving' || t.status === 'queued');
    if (filter === 'failed') list = list.filter((t) => t.status === 'failed');
    if (filter === 'done') list = list.filter((t) => t.status === 'done');
    // 展开时倒序：最新的动静在最上面，不用滚到底
    return [...list].reverse();
  }, [state.tasks, filter, kind]);

  // 一个任务都没有过就完全不占位置
  if (state.tasks.length === 0 && !expanded) return null;

  const act = async (fn: () => Promise<unknown>, okText: string): Promise<void> => {
    try {
      await fn();
      toast.ok(okText);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '操作失败');
    }
  };

  return (
    <div className="glass-strong shrink-0 overflow-hidden rounded-[16px]">
      {/* 收起态的一行摘要 */}
      <button
        type="button"
        onClick={() => onToggle(!expanded)}
        className="flex w-full items-center gap-3 px-4 py-2.5 text-left"
      >
        <Dot
          color={
            all.failed > 0 && !all.hasActivity
              ? 'var(--danger)'
              : all.hasActivity
                ? 'var(--accent)'
                : 'var(--ok)'
          }
          pulse={all.hasActivity}
        />

        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-[12.5px]">
            {all.hasActivity ? (
              <>
                <span>
                  {dl.active + dl.queued > 0 ? `下载 ${dl.active}/${dl.active + dl.queued + dl.done + dl.failed + dl.skipped}` : ''}
                  {dl.active + dl.queued > 0 && cv.active + cv.queued > 0 ? ' · ' : ''}
                  {cv.active + cv.queued > 0 ? `转码 ${cv.active}/${cv.active + cv.queued + cv.done + cv.failed + cv.skipped}` : ''}
                </span>
                {all.speedBps > 0 ? (
                  <span className="text-faint tnum">{formatSpeed(all.speedBps)}</span>
                ) : null}
              </>
            ) : (
              <span>
                完成 {all.done}
                {all.failed > 0 ? <span style={{ color: 'var(--danger)' }}> · 失败 {all.failed}</span> : null}
                {all.skipped > 0 ? <span className="text-faint"> · 跳过 {all.skipped}</span> : null}
              </span>
            )}
          </span>
          {all.hasActivity ? (
            <span className="mt-1.5 block">
              <Progress percent={all.percent} />
            </span>
          ) : null}
        </span>

        {!state.connected ? <Tag color="var(--warn)">连接断开，正在重连</Tag> : null}

        <span
          className="text-faint shrink-0 transition-transform duration-200"
          style={{ transform: expanded ? 'rotate(180deg)' : 'none' }}
        >
          <IconChevronDown size={16} />
        </span>
      </button>

      {/* 展开态 */}
      {expanded ? (
        <div className="border-t hairline">
          {/* 工具栏 */}
          <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
            {(
              [
                ['all', '全部'],
                ['active', '进行中'],
                ['failed', '失败'],
                ['done', '完成'],
              ] as [Filter, string][]
            ).map(([f, label]) => (
              <Chip key={f} active={filter === f} onClick={() => setFilter(f)}>
                {label}
              </Chip>
            ))}

            <span className="mx-1 h-4 w-px" style={{ background: 'var(--glass-border)' }} />

            {(
              [
                ['all', '两类'],
                ['download', '下载'],
                ['convert', '转码'],
              ] as ['all' | 'download' | 'convert', string][]
            ).map(([k, label]) => (
              <Chip key={k} active={kind === k} onClick={() => setKind(k)}>
                {label}
              </Chip>
            ))}

            <div className="ml-auto flex items-center gap-1.5">
              {all.failed > 0 ? (
                <Button
                  size="sm"
                  icon={<IconRefresh size={13} />}
                  onClick={() => void act(() => api.retryFailed(), '失败的任务已重新入队')}
                >
                  重试失败 {all.failed}
                </Button>
              ) : null}
              {all.hasActivity ? (
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => void act(() => api.cancelAll(), '已取消全部进行中的任务')}
                >
                  全部取消
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                icon={<IconTrash size={13} />}
                onClick={() => void act(() => api.clearFinished(), '已清空完成记录')}
              >
                清空记录
              </Button>
            </div>
          </div>

          {/* 任务列表 */}
          <div className="max-h-[38vh] min-h-24 overflow-y-auto px-2 pb-2">
            {visible.length === 0 ? (
              <div className="text-faint py-8 text-center text-[12px]">这个筛选下没有任务</div>
            ) : (
              visible.map((t) => <TaskRow key={t.id} task={t} />)
            )}
          </div>

          {/* 日志：只在有内容时出现 */}
          {state.logs.length > 0 ? (
            <details className="border-t px-3 py-2 hairline">
              <summary className="text-faint cursor-pointer text-[11.5px]">
                服务端日志（{state.logs.length}）
              </summary>
              <div className="mt-2 max-h-32 space-y-0.5 overflow-y-auto font-mono text-[11px]">
                {state.logs.map((l, i) => (
                  <div
                    key={i}
                    style={{
                      color:
                        l.level === 'error'
                          ? 'var(--danger)'
                          : l.level === 'warn'
                            ? 'var(--warn)'
                            : 'var(--text-tertiary)',
                    }}
                  >
                    {new Date(l.at).toLocaleTimeString('zh-CN', { hour12: false })} {l.text}
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 单行任务
 * ------------------------------------------------------------------ */

function TaskRow({ task }: { task: TaskItem }): React.ReactElement {
  const toast = useToast();
  const active = task.status === 'running' || task.status === 'resolving';
  const cancellable = active || task.status === 'queued';

  return (
    <div className="glass-row group flex items-center gap-3 rounded-[10px] px-2.5 py-2">
      <span className="mt-0.5 shrink-0">
        <Dot color={STATUS_COLOR[task.status]} pulse={active} />
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="truncate-1 text-[12.5px]">{task.label}</span>
          <span className="text-faint shrink-0 text-[10.5px]">
            {task.kind === 'download' ? '下载' : '转码'}
          </span>
        </div>

        {/* 状态说明：失败时 error + message 都显示，message 是「怎么办」 */}
        <div className="text-faint mt-0.5 text-[11px] leading-snug">
          {task.status === 'failed' ? (
            <>
              <span style={{ color: 'var(--danger)' }}>{task.error}</span>
              {task.message ? <span className="ml-1 opacity-80">— {task.message}</span> : null}
            </>
          ) : (
            <>
              <span>{task.message ?? STATUS_LABEL[task.status]}</span>
              {active && task.receivedBytes ? (
                <span className="tnum ml-1.5">
                  {formatBytes(task.receivedBytes)}
                  {task.totalBytes ? ` / ${formatBytes(task.totalBytes)}` : ''}
                  {task.speedBps ? ` · ${formatSpeed(task.speedBps)}` : ''}
                </span>
              ) : null}
            </>
          )}
        </div>

        {active ? (
          <div className="mt-1.5">
            <Progress percent={task.progress} indeterminate={task.status === 'resolving'} />
          </div>
        ) : null}

        {/* 产物路径：完成后最有用的信息，点一下能复制 */}
        {task.outputPath && (task.status === 'done' || task.status === 'skipped') ? (
          <button
            type="button"
            title="点击复制完整路径"
            onClick={() => {
              void navigator.clipboard
                .writeText(task.outputPath!)
                .then(() => toast.ok('路径已复制'))
                .catch(() => toast.error('复制失败'));
            }}
            className="text-faint truncate-1 mt-0.5 block max-w-full text-left font-mono text-[10.5px] opacity-0 transition-opacity group-hover:opacity-100"
          >
            {task.outputPath}
          </button>
        ) : null}
      </div>

      <span className="tnum text-faint hidden shrink-0 text-[11px] sm:block">
        {active ? `${task.progress}%` : STATUS_LABEL[task.status]}
      </span>

      {cancellable ? (
        <IconButton
          size="sm"
          label="取消这个任务"
          className="opacity-0 transition-opacity group-hover:opacity-100"
          onClick={() => {
            void api.cancelTask(task.id).catch(() => {});
          }}
        >
          <IconClose size={13} />
        </IconButton>
      ) : null}
    </div>
  );
}
