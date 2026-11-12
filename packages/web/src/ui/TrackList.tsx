import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Track } from '@fm/shared';
import { PLATFORMS, artistsToString, formatDuration, trackKey } from '@fm/shared';
import { Button, Dot, IconButton, Tag, cx } from './base.tsx';
import { IconDownload, IconInfo, IconPause, IconPlay, IconPlus } from './icons.tsx';
import { usePlayer } from '../lib/player-context.tsx';

/**
 * 曲目列表。搜索结果、歌单详情、匹配预览都用这一个组件。
 *
 * 长列表不引虚拟滚动库，用 CSS content-visibility 让浏览器自己跳过屏外的行 ——
 * 几千首的歌单实测足够流畅，而且不用处理测量、动态行高、滚动锚点那一堆麻烦。
 */

export interface TrackListProps {
  tracks: Track[];
  /** 选中的曲目 key 集合 */
  selected?: Set<string>;
  onSelectedChange?: (next: Set<string>) => void;
  /** 单曲下载 */
  onDownload?: (track: Track) => void;
  /** 查看解析详情 */
  onInspect?: (track: Track) => void;
  /** 加入歌单 */
  onAdd?: (track: Track) => void;
  /** 显示序号 */
  showIndex?: boolean;
  /** 显示所属平台标签（跨平台混排时需要） */
  showPlatform?: boolean;
  /** 行尾自定义内容 */
  renderTrailing?: (track: Track, index: number) => ReactNode;
  emptyState?: ReactNode;
}

export function TrackList({
  tracks,
  selected,
  onSelectedChange,
  onDownload,
  onInspect,
  onAdd,
  showIndex = true,
  showPlatform = false,
  renderTrailing,
  emptyState,
}: TrackListProps): React.ReactElement {
  const selectable = Boolean(selected && onSelectedChange);
  // shift 连选需要记住上一次点的位置
  const lastClickedIndex = useRef<number | null>(null);
  const { currentTrack, isPlaying, play, togglePlay } = usePlayer();

  const keys = useMemo(() => tracks.map((t) => trackKey(t)), [tracks]);

  const toggle = useCallback(
    (index: number, shiftKey: boolean) => {
      if (!selected || !onSelectedChange) return;
      const key = keys[index]!;
      const next = new Set(selected);

      if (shiftKey && lastClickedIndex.current !== null) {
        // shift 连选：把区间统一设成「当前项点击后的状态」，符合文件管理器的习惯
        const from = Math.min(lastClickedIndex.current, index);
        const to = Math.max(lastClickedIndex.current, index);
        const turnOn = !selected.has(key);
        for (let i = from; i <= to; i += 1) {
          const k = keys[i];
          if (!k) continue;
          if (turnOn) next.add(k);
          else next.delete(k);
        }
      } else if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }

      lastClickedIndex.current = index;
      onSelectedChange(next);
    },
    [selected, onSelectedChange, keys],
  );

  if (!tracks.length) {
    return <>{emptyState ?? null}</>;
  }

  return (
    <div role="list" className="flex flex-col">
      {tracks.map((track, index) => {
        const key = keys[index]!;
        const isSelected = selected?.has(key) ?? false;
        const isCurrent = currentTrack ? trackKey(currentTrack) === key : false;
        const meta = PLATFORMS[track.platform];

        return (
          <div
            key={key}
            role="listitem"
            className={cx(
              'glass-row group relative flex items-center gap-2 sm:gap-3 rounded-[11px] px-1.5 sm:px-2.5 py-1.5 transition-all duration-150',
              isSelected && 'selected-mark',
              isCurrent && 'border-l-2 border-l-[var(--accent)] bg-[var(--accent-soft)]',
            )}
            style={{
              // 让浏览器跳过屏外行的渲染，长歌单滚动才不卡
              contentVisibility: 'auto',
              containIntrinsicSize: 'auto 46px',
              ...(isSelected ? { background: 'var(--glass-bg)' } : {}),
            }}
            onClick={selectable ? (e) => toggle(index, e.shiftKey) : () => void play(track, tracks)}
            onDoubleClick={() => void play(track, tracks)}
          >
            {/* 序号 / 复选框：同一个位置，hover 时序号变复选框，正在播放显示波形动画 */}
            {selectable ? (
              <span className="relative flex w-5 sm:w-7 shrink-0 items-center justify-center">
                {isCurrent && isPlaying ? (
                  <span className="flex items-end gap-0.5 h-2.5 group-hover:opacity-0 transition-opacity">
                    <span className="w-0.5 rounded-full bg-[var(--accent)] animate-[bounce_0.6s_infinite_ease-in-out]" />
                    <span className="w-0.5 rounded-full bg-[var(--accent)] animate-[bounce_0.8s_infinite_ease-in-out_0.2s]" />
                    <span className="w-0.5 rounded-full bg-[var(--accent)] animate-[bounce_0.7s_infinite_ease-in-out_0.4s]" />
                  </span>
                ) : (
                  <span
                    className={cx(
                      'tnum text-faint text-[11.5px] transition-opacity',
                      isSelected ? 'opacity-0' : 'group-hover:opacity-0',
                      isCurrent && 'text-[var(--accent)] font-bold',
                    )}
                  >
                    {showIndex ? index + 1 : ''}
                  </span>
                )}
                <span
                  className={cx(
                    'absolute inline-flex size-4 items-center justify-center rounded-[5px] border transition-all',
                    isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
                  )}
                  style={{
                    borderColor: isSelected ? 'var(--accent)' : 'var(--glass-border-strong)',
                    background: isSelected ? 'var(--accent)' : 'transparent',
                  }}
                >
                  {isSelected ? (
                    <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                      <path d="m2 6.4 2.6 2.6L10 3.6" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  ) : null}
                </span>
              </span>
            ) : showIndex ? (
              <span className="tnum text-faint w-5 sm:w-7 shrink-0 text-center text-[11.5px]">{index + 1}</span>
            ) : null}

            {/* 封面 */}
            <Cover track={track} />

            {/* 主信息 */}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1 sm:gap-1.5">
                <span className="truncate-1 min-w-0 text-[13px]">{track.title}</span>
                {track.unavailable ? (
                  <Tag color="var(--danger)" title="平台标记为无版权或已下架">
                    无版权
                  </Tag>
                ) : null}
                {track.vip ? (
                  <Tag color="var(--warn)" title="需要平台会员，通常要填 Cookie 才能下完整版">
                    VIP
                  </Tag>
                ) : null}
                {showPlatform ? <Tag color={meta.color}>{meta.short}</Tag> : null}
              </div>
              <div className="text-faint truncate-1 mt-0.5 text-[11.5px]">
                {artistsToString(track.artists)}
                {track.album ? <span className="opacity-60"> · {track.album}</span> : null}
              </div>
            </div>

            {/* 时长 */}
            <span className="tnum text-faint hidden shrink-0 text-[11.5px] sm:block">
              {formatDuration(track.durationMs)}
            </span>

            {/* 行内操作：移动端始终可见，桌面端 hover 或当前播放时浮现 */}
            <div
              className={cx(
                'flex shrink-0 items-center gap-0 sm:gap-0.5 [&>button]:size-6 sm:[&>button]:size-7 transition-opacity focus-within:opacity-100',
                isCurrent ? 'opacity-100' : 'opacity-90 sm:opacity-0 sm:group-hover:opacity-100',
              )}
              onClick={(e) => e.stopPropagation()}
              role="presentation"
            >
              <IconButton
                size="sm"
                label={isCurrent && isPlaying ? '暂停' : '试听播放'}
                onClick={() => {
                  if (isCurrent) togglePlay();
                  else void play(track, tracks);
                }}
                className={isCurrent ? 'text-[var(--accent)]' : undefined}
              >
                {isCurrent && isPlaying ? <IconPause size={14} /> : <IconPlay size={14} />}
              </IconButton>
              {renderTrailing?.(track, index)}
              {onInspect ? (
                <IconButton size="sm" label="看看能不能下" onClick={() => onInspect(track)}>
                  <IconInfo size={14} />
                </IconButton>
              ) : null}
              {onAdd ? (
                <IconButton size="sm" label="加入歌单" onClick={() => onAdd(track)}>
                  <IconPlus size={14} />
                </IconButton>
              ) : null}
              {onDownload ? (
                <IconButton size="sm" label="下载这一首" onClick={() => onDownload(track)}>
                  <IconDownload size={14} />
                </IconButton>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * 封面。
 *
 * 用「占位块垫底 + 图片盖上去」的结构，而不是等 onError 再切换：
 * 部分平台的图片 CDN 会拒绝跨站请求，但既不返回错误也不触发 onError，
 * 结果就是一个永远空着的灰方块。垫一层首字块之后，
 * 无论图片来不来，位置上始终有内容。
 */
function Cover({ track }: { track: Track }): React.ReactElement {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const meta = PLATFORMS[track.platform];
  const showImage = Boolean(track.cover) && !failed;

  return (
    <span className="relative size-8 shrink-0">
      <span
        className="absolute inset-0 flex items-center justify-center rounded-[7px] text-[11px] font-semibold"
        style={{
          background: `color-mix(in srgb, ${meta.color} 18%, transparent)`,
          color: `color-mix(in srgb, ${meta.color} 72%, white)`,
        }}
      >
        {track.title.slice(0, 1)}
      </span>
      {showImage ? (
        <img
          src={track.cover}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className="absolute inset-0 size-8 rounded-[7px] object-cover transition-opacity duration-200"
          style={{ opacity: loaded ? 1 : 0 }}
        />
      ) : null}
    </span>
  );
}

/* ------------------------------------------------------------------ *
 * 选择工具栏
 * ------------------------------------------------------------------ */

export function SelectionBar({
  total,
  selected,
  onSelectAll,
  onClear,
  actions,
  trailing,
  className,
}: {
  total: number;
  selected: number;
  onSelectAll: () => void;
  onClear: () => void;
  actions?: ReactNode;
  trailing?: ReactNode;
  className?: string;
}): React.ReactElement | null {
  if (total === 0 && !trailing) return null;

  const allSelected = selected === total && total > 0;

  return (
    <div
      className={cx(
        'sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 py-1.5 px-1 bg-[var(--surface)]/95 backdrop-blur-md border-b border-[var(--glass-border)] shadow-xs transition-colors',
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" disabled={total === 0} onClick={allSelected ? onClear : onSelectAll}>
          {allSelected ? '取消全选' : `全选 ${total}`}
        </Button>
        {selected > 0 ? (
          <>
            <span className="text-faint flex items-center gap-1.5 text-[12px]">
              <Dot color="var(--accent)" />
              已选 {selected}
            </span>
            {actions}
            <Button size="sm" variant="ghost" onClick={onClear}>
              清空选择
            </Button>
          </>
        ) : null}
      </div>
      {trailing ? <div className="flex max-w-full flex-wrap items-center gap-2 shrink-0">{trailing}</div> : null}
    </div>
  );
}
