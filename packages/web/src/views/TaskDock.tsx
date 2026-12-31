import { useMemo, useState } from 'react';
import type { TaskItem } from '@fm/shared';
import { formatBytes, formatSpeed } from '@fm/shared';
import { api, ApiError } from '../lib/api.ts';
import { withAuthToken } from '../lib/auth-token.ts';
import { STATUS_COLOR, STATUS_LABEL, summarize, clientTaskManager, type TaskState } from '../lib/tasks.ts';
import { Button, Chip, Dot, IconButton, Progress, Tag, useToast, cx } from '../ui/base.tsx';
import { IconChevronDown, IconClose, IconDownload, IconPlay, IconRefresh, IconTrash } from '../ui/icons.tsx';
import { usePlayer } from '../lib/player-context.tsx';

/**
 * 底部任务条。
 *
 * 收起时只有一行：几个在跑、整体进度、当前速度。
 * 展开后是完整任务列表，带失败原因和产物路径。
 * 做成常驻底栏而不是独立页面，是因为下载和转码总是「一边跑一边继续挑歌」，
 * 不该为了看进度离开当前页面。
 */

type Filter = 'all' | 'active' | 'failed' | 'done';

export function TaskPanel({
  state,
  open,
  onClose,
  mode = 'popover',
}: {
  state: TaskState;
  open?: boolean;
  onClose?: () => void;
  mode?: 'popover' | 'page';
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
    if (filter === 'active')
      list = list.filter((t) => t.status === 'running' || t.status === 'resolving' || t.status === 'queued');
    if (filter === 'failed') list = list.filter((t) => t.status === 'failed');
    if (filter === 'done') list = list.filter((t) => t.status === 'done');
    return [...list].reverse();
  }, [state.tasks, filter, kind]);

  const act = async (fn: () => Promise<unknown>, okText: string): Promise<void> => {
    try {
      await fn();
      toast.ok(okText);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '操作失败');
    }
  };

  const content = (
    <div
      className={cx(
        'glass-strong flex flex-col overflow-hidden rounded-[18px] border shadow-2xl',
        mode === 'popover' ? 'w-full sm:w-[640px] sm:max-w-[94vw]' : 'h-full w-full',
      )}
      style={{
        borderColor: 'var(--glass-border-strong)',
        background: 'var(--panel-bg)',
      }}
    >
      {/* 头部摘要栏 */}
      <div className="flex items-center justify-between border-b px-4 py-3 hairline">
        <div className="flex items-center gap-2.5">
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
          <span className="text-[13.5px] font-semibold tracking-tight">任务列表</span>
          <span className="text-faint text-[12px]">
            {all.hasActivity ? (
              <>
                {dl.active + dl.queued > 0 ? `下载 ${dl.active}/${dl.active + dl.queued + dl.done + dl.failed + dl.skipped}` : ''}
                {dl.active + dl.queued > 0 && cv.active + cv.queued > 0 ? ' · ' : ''}
                {cv.active + cv.queued > 0 ? `转码 ${cv.active}/${cv.active + cv.queued + cv.done + cv.failed + cv.skipped}` : ''}
                {all.speedBps > 0 ? ` · ${formatSpeed(all.speedBps)}` : ''}
              </>
            ) : (
              <>
                共 {state.tasks.length} 项（完成 {all.done}
                {all.failed > 0 ? <span style={{ color: 'var(--danger)' }}> · 失败 {all.failed}</span> : null}
                {all.skipped > 0 ? ` · 跳过 ${all.skipped}` : ''}）
              </>
            )}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {!state.connected ? <Tag color="var(--warn)">连接断开，正在重连</Tag> : null}
          {onClose ? (
            <IconButton size="sm" label="关闭任务面板" onClick={onClose}>
              <IconClose size={14} />
            </IconButton>
          ) : null}
        </div>
      </div>

      {all.hasActivity ? (
        <div className="px-4 pt-2">
          <Progress percent={all.percent} />
        </div>
      ) : null}

      {/* 工具栏 */}
      <div className="flex flex-wrap items-center gap-1.5 border-b px-3.5 py-2 hairline">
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

        <span className="mx-1 h-3.5 w-px" style={{ background: 'var(--glass-border)' }} />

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
              icon={<IconRefresh size={12} />}
              onClick={() =>
                void act(async () => {
                  clientTaskManager.retryFailed();
                  await api.retryFailed().catch(() => {});
                }, '失败的任务已重新入队')
              }
            >
              重试失败 {all.failed}
            </Button>
          ) : null}
          {all.hasActivity ? (
            <Button
              size="sm"
              variant="danger"
              onClick={() =>
                void act(async () => {
                  clientTaskManager.cancelAll();
                  await api.cancelAll().catch(() => {});
                }, '已取消全部进行中的任务')
              }
            >
              全部取消
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            icon={<IconTrash size={12} />}
            onClick={() =>
              void act(async () => {
                clientTaskManager.clearFinished();
                await api.clearFinished().catch(() => {});
              }, '已清空完成记录')
            }
          >
            清空记录
          </Button>
        </div>
      </div>

      {/* 任务列表 */}
      <div
        className={cx(
          'overflow-y-auto px-2 py-1.5',
          mode === 'popover' ? 'max-h-[50vh] min-h-[160px]' : 'flex-1 min-h-[260px]',
        )}
      >
        {visible.length === 0 ? (
          <div className="text-faint py-10 text-center text-[12px]">当前没有任务记录</div>
        ) : (
          visible.map((t) => <TaskRow key={t.id} task={t} />)
        )}
      </div>

      {/* 服务端实时日志 */}
      {state.logs.length > 0 ? (
        <details className="border-t px-3.5 py-2 hairline">
          <summary className="text-faint cursor-pointer text-[11px] select-none hover:text-normal">
            服务端日志（{state.logs.length}）
          </summary>
          <div className="mt-2 max-h-28 space-y-0.5 overflow-y-auto font-mono text-[10.5px]">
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
  );

  if (mode === 'page') {
    return content;
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center sm:justify-end px-3 pt-14 sm:px-6">
      {/* 遮罩 */}
      <div
        className="fixed inset-0 bg-black/25 backdrop-blur-[2px] transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />
      {/* 悬浮面板 */}
      <div className="relative z-10 w-full sm:w-auto max-w-full animate-in fade-in zoom-in-95 duration-150">
        {content}
      </div>
    </div>
  );
}

export { TaskPanel as TaskDock };

/* ------------------------------------------------------------------ *
 * 单行任务
 * ------------------------------------------------------------------ */

function TaskRow({ task }: { task: TaskItem }): React.ReactElement {
  const toast = useToast();
  const { playLocalFile, play } = usePlayer();
  const active = task.status === 'running' || task.status === 'resolving';
  const cancellable = active || task.status === 'queued';
  const isClient = task.id.startsWith('client-');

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
            title={isClient ? '已保存到本地文件夹（点击复制文件名）' : '点击复制完整路径'}
            onClick={() => {
              void navigator.clipboard
                .writeText(task.outputPath!)
                .then(() => toast.ok(isClient ? '文件名已复制' : '路径已复制'))
                .catch(() => toast.error('复制失败'));
            }}
            className="text-faint truncate-1 mt-0.5 block max-w-full text-left font-mono text-[10.5px] opacity-85 sm:opacity-0 transition-opacity sm:group-hover:opacity-100 focus-visible:opacity-100"
          >
            {task.outputPath}
          </button>
        ) : null}
      </div>

      <span className="tnum text-faint hidden shrink-0 text-[11px] sm:block">
        {active ? `${task.progress}%` : STATUS_LABEL[task.status]}
      </span>

      {task.outputPath && (task.status === 'done' || task.status === 'skipped') ? (
        <>
          {!isClient ? (
            <IconButton
              size="sm"
              label="下载保存到当前电脑"
              className="opacity-90 sm:opacity-0 transition-opacity sm:group-hover:opacity-100 focus-visible:opacity-100 text-[var(--ok)]"
              onClick={() => {
                const url = withAuthToken(
                  `/api/player/file?path=${encodeURIComponent(task.outputPath!)}&download=1`,
                );
                const a = document.createElement('a');
                a.href = url;
                a.download = task.label;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                toast.ok('正在下载到电脑', task.label);
              }}
            >
              <IconDownload size={13} />
            </IconButton>
          ) : null}

          <IconButton
            size="sm"
            label="直接试听播放"
            className="opacity-90 sm:opacity-0 transition-opacity sm:group-hover:opacity-100 focus-visible:opacity-100 text-[var(--accent)]"
            onClick={() => {
              if (task.track) {
                play(task.track);
              } else if (task.outputPath) {
                void playLocalFile(task.label, [], task.outputPath);
              }
            }}
          >
            <IconPlay size={13} />
          </IconButton>
        </>
      ) : null}

      {task.status === 'failed' && isClient ? (
        <IconButton
          size="sm"
          label="重试这个任务"
          className="opacity-90 sm:opacity-0 transition-opacity sm:group-hover:opacity-100 focus-visible:opacity-100 text-[var(--accent)]"
          onClick={() => {
            clientTaskManager.retryTask(task.id);
            toast.ok('已重新加入下载队列', task.label);
          }}
        >
          <IconRefresh size={13} />
        </IconButton>
      ) : null}

      {cancellable ? (
        <IconButton
          size="sm"
          label="取消这个任务"
          className="opacity-90 sm:opacity-0 transition-opacity sm:group-hover:opacity-100 focus-visible:opacity-100"
          onClick={() => {
            if (isClient) {
              clientTaskManager.cancelTask(task.id);
              toast.ok('已取消任务', task.label);
            } else {
              void api.cancelTask(task.id).catch(() => {});
            }
          }}
        >
          <IconClose size={13} />
        </IconButton>
      ) : null}
    </div>
  );
}
