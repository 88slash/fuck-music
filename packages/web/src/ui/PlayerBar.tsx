import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import type { Track } from '@fm/shared';
import { PLATFORMS, formatDuration, trackKey, artistsToString } from '@fm/shared';
import { usePlayer, type PlayMode } from '../lib/player-context.tsx';
import { Button, IconButton, Tag, cx, useToast } from './base.tsx';
import {
  IconPlay,
  IconPause,
  IconPrev,
  IconNext,
  IconRepeat,
  IconRepeatOne,
  IconShuffle,
  IconVolume,
  IconVolumeMute,
  IconListMusic,
  IconDownload,
  IconTrash,
  IconSpinner,
  IconMusic,
  IconClose,
} from './icons.tsx';

import { FullscreenPlayer } from './FullscreenPlayer.tsx';

interface PlayerBarProps {
  onRequestDownload?: (tracks: Track[]) => void;
}

export function PlayerBar({ onRequestDownload }: PlayerBarProps): React.ReactElement | null {
  const {
    currentTrack,
    resolvedSource,
    queue,
    currentIndex,
    isPlaying,
    isLoading,
    currentTime,
    duration,
    buffered,
    volume,
    muted,
    mode,
    playbackRate,
    togglePlay,
    next,
    prev,
    seek,
    setVolume,
    toggleMute,
    setMode,
    setPlaybackRate,
    removeFromQueue,
    clearQueue,
    play,
  } = usePlayer();

  const toast = useToast();
  const [fullscreen, setFullscreen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isSeeking, setIsSeeking] = useState(false);
  const [seekVal, setSeekVal] = useState(0);

  // 进度拖拽与松开
  const onSeekChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    setIsSeeking(true);
    setSeekVal(Number(e.target.value));
  };

  const onSeekEnd = (): void => {
    seek(seekVal);
    setIsSeeking(false);
  };

  // 播放模式切换循环
  const cycleMode = useCallback(() => {
    const modes: PlayMode[] = ['list-loop', 'single-loop', 'shuffle'];
    const nextIdx = (modes.indexOf(mode) + 1) % modes.length;
    const nextMode = modes[nextIdx]!;
    setMode(nextMode);
    const labels: Record<PlayMode, string> = {
      'list-loop': '列表循环',
      'single-loop': '单曲循环',
      shuffle: '随机播放',
    };
    toast.ok(labels[nextMode]);
  }, [mode, setMode, toast]);

  // 倍速切换循环
  const cycleSpeed = useCallback(() => {
    const speeds = [1.0, 1.25, 1.5, 2.0, 0.75];
    const nextIdx = (speeds.indexOf(playbackRate) + 1) % speeds.length;
    const nextRate = speeds[nextIdx]!;
    setPlaybackRate(nextRate);
    toast.ok(`播放倍速: ${nextRate}x`);
  }, [playbackRate, setPlaybackRate, toast]);

  // 如果队列和当前曲目都为空，则不占位渲染
  if (!currentTrack && queue.length === 0) {
    return null;
  }

  const effectiveTime = isSeeking ? seekVal : currentTime;
  const progressPercent = duration > 0 ? (effectiveTime / duration) * 100 : 0;
  const bufferedPercent = duration > 0 ? Math.min(100, (buffered / duration) * 100) : 0;
  const meta = currentTrack ? PLATFORMS[currentTrack.platform] : null;

  return (
    <>
      {/* 沉浸式全屏大屏播放器与歌词面板 */}
      <FullscreenPlayer
        open={fullscreen}
        onClose={() => setFullscreen(false)}
        onRequestDownload={onRequestDownload}
      />

      {/* 底部播放列表抽屉面板 */}
      {drawerOpen ? (
        <PlaylistDrawer
          queue={queue}
          currentIndex={currentIndex}
          onSelect={(t) => void play(t)}
          onRemove={(i) => removeFromQueue(i)}
          onClear={clearQueue}
          onClose={() => setDrawerOpen(false)}
        />
      ) : null}

      {/* 浮动吸底毛玻璃大胶囊播放条 */}
      <div
        id="fm-player-bar"
        className="fixed bottom-[calc(4.6rem+env(safe-area-inset-bottom,0px))] md:bottom-3.5 left-1/2 -translate-x-1/2 z-40 w-[95%] max-w-[1240px] select-none pointer-events-auto animate-fade-up"
      >
        <div
          className="glass relative flex items-center justify-between gap-2.5 md:gap-4 overflow-hidden rounded-full px-3 md:px-4 py-2 md:py-2.5 shadow-2xl transition-all duration-300"
          style={{
            background: 'var(--panel-bg)',
            backdropFilter: 'blur(28px) saturate(190%)',
            WebkitBackdropFilter: 'blur(28px) saturate(190%)',
            boxShadow: '0 16px 40px -10px rgba(0, 0, 0, 0.38), 0 0 0 1px var(--glass-border-strong)',
          }}
        >
          {/* 移动端专属微型顶部播放进度条 */}
          <div className="md:hidden absolute top-0 inset-x-7 h-[2px] bg-[var(--glass-border)] rounded-full overflow-hidden">
            <div
              className="h-full bg-[var(--accent)] transition-all duration-100 rounded-full"
              style={{ width: `${progressPercent}%` }}
            />
          </div>

          {/* 左侧：曲目元数据与来源信息（点击可展开 Apple Music 沉浸播放器） */}
          <div
            onClick={() => {
              if (currentTrack) setFullscreen(true);
            }}
            className={cx(
              'flex flex-1 min-w-0 items-center gap-2.5 md:gap-3 select-none transition-opacity',
              currentTrack ? 'cursor-pointer group/info hover:opacity-95' : 'cursor-default',
            )}
            title={currentTrack ? '点击展开全屏播放器与歌词 (Apple Music 效果)' : undefined}
          >
            {/* 封面（带旋转微动效与 hover 高光放大） */}
            <div className="relative size-10 md:size-11 shrink-0 overflow-hidden rounded-full shadow-md ring-2 ring-white/10 transition-all duration-300 group-hover/info:scale-105 group-hover/info:ring-[var(--accent)]">
              {currentTrack?.cover ? (
                <img
                  src={currentTrack.cover}
                  alt={currentTrack.title}
                  className={cx(
                    'size-full object-cover transition-transform duration-700',
                    isPlaying && 'animate-[spin_16s_linear_infinite]',
                  )}
                  style={{ animationPlayState: isPlaying ? 'running' : 'paused' }}
                />
              ) : (
                <div
                  className="flex size-full items-center justify-center text-white/80"
                  style={{
                    background: meta
                      ? `linear-gradient(135deg, ${meta.color}, color-mix(in srgb, ${meta.color} 50%, #111))`
                      : 'linear-gradient(135deg, var(--accent), #1f2937)',
                  }}
                >
                  <IconMusic size={18} />
                </div>
              )}
            </div>

            {/* 标题、歌手与音质小标 */}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate-1 text-[13px] md:text-[13.5px] font-bold tracking-tight text-[var(--text-primary)] transition-colors">
                  {currentTrack?.title || '未选择曲目'}
                </span>
                {meta ? (
                  <Tag color={meta.color}>
                    {meta.short}
                  </Tag>
                ) : null}
                {resolvedSource?.quality ? (
                  <Tag color="var(--accent)" className="hidden sm:inline-flex" title={`解析来源: ${resolvedSource.resolvedBy}`}>
                    {resolvedSource.quality.toUpperCase()}
                  </Tag>
                ) : null}
              </div>
              <div className="text-dim truncate-1 mt-0.5 text-[11px] md:text-[11.5px]">
                {currentTrack ? artistsToString(currentTrack.artists) : '点击列表曲目即可播放'}
                {currentTrack?.album ? <span className="opacity-70 hidden sm:inline"> · {currentTrack.album}</span> : null}
              </div>
            </div>
          </div>

          {/* 中间：桌面端主控制区与进度条（移动端精简到全屏中展示） */}
          <div className="hidden md:flex flex-[1.6] max-w-[580px] flex-col items-center justify-center gap-1.5">
            {/* 控制按钮组 */}
            <div className="flex items-center gap-2.5">
              {/* 播放模式切换 */}
              <IconButton
                size="sm"
                label={mode === 'single-loop' ? '单曲循环' : mode === 'shuffle' ? '随机播放' : '列表循环'}
                onClick={cycleMode}
                className="text-white/70 hover:text-white transition-colors"
              >
                {mode === 'single-loop' ? (
                  <IconRepeatOne size={15} />
                ) : mode === 'shuffle' ? (
                  <IconShuffle size={15} />
                ) : (
                  <IconRepeat size={15} />
                )}
              </IconButton>

              {/* 上一首 */}
              <IconButton
                size="sm"
                label="上一首"
                onClick={prev}
                disabled={queue.length === 0}
                className="text-white/80 hover:text-white transition-transform active:scale-95"
              >
                <IconPrev size={16} />
              </IconButton>

              {/* 核心播放/暂停大圆纽扣 */}
              <button
                type="button"
                aria-label={isPlaying ? '暂停' : '播放'}
                onClick={togglePlay}
                disabled={isLoading && !currentTrack}
                className="relative flex size-10 items-center justify-center rounded-full text-white shadow-lg transition-transform duration-200 ease-spring hover:scale-105 active:scale-95 focus:outline-none cursor-pointer"
                style={{
                  background: 'linear-gradient(135deg, var(--accent), color-mix(in srgb, var(--accent) 70%, #9061f9))',
                  boxShadow: '0 4px 16px -2px var(--accent-soft)',
                }}
              >
                {isLoading ? (
                  <IconSpinner size={18} />
                ) : isPlaying ? (
                  <IconPause size={18} />
                ) : (
                  <span className="ml-0.5">
                    <IconPlay size={18} />
                  </span>
                )}
              </button>

              {/* 下一首 */}
              <IconButton
                size="sm"
                label="下一首"
                onClick={next}
                disabled={queue.length === 0}
                className="text-white/80 hover:text-white transition-transform active:scale-95"
              >
                <IconNext size={16} />
              </IconButton>

              {/* 倍速切换小胶囊 */}
              <button
                type="button"
                onClick={cycleSpeed}
                className="text-faint hover:text-white rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold tracking-wider transition-colors hover:bg-white/10 cursor-pointer"
                title="切换播放倍速"
              >
                {playbackRate}x
              </button>
            </div>

            {/* 精密滑轨进度条 */}
            <div className="flex w-full items-center gap-2.5 px-2">
              <span className="tnum text-faint w-9 shrink-0 text-right text-[11px] font-medium text-white/50">
                {formatDuration(effectiveTime * 1000)}
              </span>

              {/* 进度条轨道 */}
              <div className="group relative flex h-4 flex-1 cursor-pointer items-center">
                {/* 背景槽 */}
                <div className="absolute inset-x-0 h-1 rounded-full bg-white/15 overflow-hidden transition-all duration-200 group-hover:h-1.5">
                  {/* 缓冲进度条 */}
                  <div
                    className="absolute inset-y-0 left-0 bg-white/25 rounded-full transition-all duration-300"
                    style={{ width: `${bufferedPercent}%` }}
                  />
                  {/* 已播放进度条 */}
                  <div
                    className="absolute inset-y-0 left-0 rounded-full transition-all duration-75"
                    style={{
                      width: `${progressPercent}%`,
                      background: 'linear-gradient(90deg, var(--accent), color-mix(in srgb, var(--accent) 80%, #9061f9))',
                    }}
                  />
                </div>

                {/* 隐藏原生滑块，仅作为透明交互层捕获拖拽事件 */}
                <input
                  type="range"
                  min={0}
                  max={duration || 100}
                  step={0.5}
                  value={effectiveTime}
                  onChange={onSeekChange}
                  onMouseUp={onSeekEnd}
                  onTouchEnd={onSeekEnd}
                  aria-label="播放进度"
                  className="absolute inset-0 size-full cursor-pointer opacity-0"
                />

                {/* 拖拽小圆点光标 */}
                <div
                  className="pointer-events-none absolute size-2.5 rounded-full bg-white shadow-md transition-transform duration-100 group-hover:scale-125"
                  style={{
                    left: `calc(${progressPercent}% - 5px)`,
                  }}
                />
              </div>

              <span className="tnum text-faint w-9 shrink-0 text-left text-[11px] font-medium text-white/50">
                {formatDuration(duration * 1000)}
              </span>
            </div>
          </div>

          {/* 右侧桌面端：辅助功能（下载 / 音量 / 播放列表展开） */}
          <div className="hidden md:flex flex-1 items-center justify-end gap-2.5">
            {/* 下载当前播放曲目 */}
            {currentTrack && onRequestDownload ? (
              <IconButton
                size="sm"
                label="下载当前播放的歌曲"
                onClick={() => onRequestDownload([currentTrack])}
                className="text-white/70 hover:text-white transition-colors"
              >
                <IconDownload size={16} />
              </IconButton>
            ) : null}

            {/* 音量控制 */}
            <div className="flex items-center gap-1.5 group/vol">
              <IconButton
                size="sm"
                label={muted ? '恢复声音' : '静音'}
                onClick={toggleMute}
                className="text-white/70 hover:text-white transition-colors"
              >
                {muted || volume === 0 ? <IconVolumeMute size={16} /> : <IconVolume size={16} />}
              </IconButton>
              <div className="relative flex w-16 items-center">
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={muted ? 0 : volume}
                  onChange={(e) => setVolume(Number(e.target.value))}
                  aria-label="音量调节"
                  className="h-1 w-full cursor-pointer appearance-none rounded-full bg-white/20 accent-[var(--accent)] transition-all hover:bg-white/30"
                />
              </div>
            </div>

            {/* 播放队列抽屉入口 */}
            <button
              type="button"
              onClick={() => setDrawerOpen((v) => !v)}
              aria-label="查看播放队列"
              className={cx(
                'relative flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium transition-all duration-200 cursor-pointer',
                drawerOpen
                  ? 'bg-[var(--accent)] text-white shadow-sm'
                  : 'bg-white/10 text-white/80 hover:bg-white/15 hover:text-white',
              )}
            >
              <IconListMusic size={15} />
              <span className="tnum text-[11px] font-bold">{queue.length}</span>
            </button>
          </div>

          {/* 移动端专属 Mini 播放器触控键 */}
          <div className="flex md:hidden shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
            <IconButton
              size="sm"
              label={isPlaying ? '暂停' : '播放'}
              onClick={togglePlay}
            >
              {isLoading ? (
                <IconSpinner size={16} />
              ) : isPlaying ? (
                <IconPause size={17} />
              ) : (
                <IconPlay size={17} />
              )}
            </IconButton>

            <IconButton
              size="sm"
              label="下一首"
              onClick={next}
              disabled={queue.length === 0}
              className="text-dim"
            >
              <IconNext size={16} />
            </IconButton>

            <IconButton
              size="sm"
              label="播放列表"
              onClick={() => setDrawerOpen((v) => !v)}
              className={cx('text-dim', drawerOpen && 'text-[var(--accent)]')}
            >
              <IconListMusic size={16} />
            </IconButton>
          </div>
        </div>
      </div>
    </>
  );
}

/**
 * 播放队列浮层抽屉组件
 */
export interface PlaylistDrawerProps {
  queue: Track[];
  currentIndex: number;
  onSelect: (track: Track) => void;
  onRemove: (index: number) => void;
  onClear: () => void;
  onClose: () => void;
}

export function PlaylistDrawer({
  queue,
  currentIndex,
  onSelect,
  onRemove,
  onClear,
  onClose,
}: PlaylistDrawerProps): React.ReactElement {
  const containerRef = useRef<HTMLDivElement>(null);

  // 点击外部自动关闭
  useEffect(() => {
    const onClickOutside = (e: MouseEvent): void => {
      const bar = document.getElementById('fm-player-bar');
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node) &&
        (!bar || !bar.contains(e.target as Node))
      ) {
        onClose();
      }
    };
    window.addEventListener('mousedown', onClickOutside);
    return () => window.removeEventListener('mousedown', onClickOutside);
  }, [onClose]);

  return (
    <div
      ref={containerRef}
      className="glass fixed bottom-[calc(8.85rem+env(safe-area-inset-bottom,0px))] md:bottom-[86px] left-1/2 -translate-x-1/2 sm:left-auto sm:translate-x-0 sm:right-6 md:right-8 z-50 flex w-[92vw] sm:w-[390px] max-w-[420px] max-h-[calc(100dvh-10.35rem)] sm:max-h-[520px] flex-col rounded-[22px] p-3.5 shadow-2xl animate-fade-up pointer-events-auto select-none"
      style={{
        background: 'var(--panel-bg)',
        backdropFilter: 'blur(30px) saturate(190%)',
        WebkitBackdropFilter: 'blur(30px) saturate(190%)',
        boxShadow: '0 24px 60px -12px rgba(0, 0, 0, 0.55), 0 0 0 1px var(--glass-border-strong)',
      }}
    >
      {/* 抽屉标题与操作栏 */}
      <div className="flex items-center justify-between pb-2.5 border-b hairline px-1">
        <div className="flex items-center gap-2">
          <span className="text-[14px] font-bold">播放队列</span>
          <span className="tnum rounded-full bg-[var(--glass-bg-hover)] px-2 py-0.5 text-[11px] font-semibold text-dim">
            {queue.length} 首
          </span>
        </div>
        <div className="flex items-center gap-1">
          {queue.length > 0 ? (
            <button
              type="button"
              onClick={onClear}
              className="text-faint hover:text-[var(--danger)] flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] transition-colors"
            >
              <IconTrash size={13} />
              <span>清空</span>
            </button>
          ) : null}
          <IconButton size="sm" label="关闭抽屉" onClick={onClose}>
            <IconClose size={15} />
          </IconButton>
        </div>
      </div>

      {/* 队列歌曲滚动列表 */}
      <div className="min-h-0 flex-1 overflow-y-auto py-1 pb-3 space-y-0.5 pr-0.5">
        {queue.length === 0 ? (
          <div className="py-12 text-center text-faint text-[12.5px]">
            播放队列为空，请在搜索页或歌单中点播歌曲
          </div>
        ) : (
          queue.map((track, idx) => {
            const isCur = idx === currentIndex;
            const meta = PLATFORMS[track.platform];

            return (
              <div
                key={trackKey(track) + '-' + idx}
                onClick={() => onSelect(track)}
                className={cx(
                  'group flex items-center justify-between gap-2.5 rounded-[12px] px-2.5 py-2 cursor-pointer transition-all duration-150',
                  isCur
                    ? 'bg-[var(--glass-bg-active)] font-medium shadow-xs'
                    : 'text-dim hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                {/* 序号 / 正在播放波形动画 */}
                <div className="flex w-5 shrink-0 items-center justify-center">
                  {isCur ? (
                    <EqualizerBars />
                  ) : (
                    <span className="tnum text-faint text-[11px] sm:group-hover:hidden">{idx + 1}</span>
                  )}
                  {!isCur ? (
                    <span className="hidden sm:group-hover:inline-block">
                      <IconPlay size={12} />
                    </span>
                  ) : null}
                </div>

                {/* 歌曲与歌手 */}
                <div className="min-w-0 flex-1">
                  <div className={cx('truncate-1 text-[13px] leading-tight', isCur && 'text-[var(--text-primary)]')}>
                    {track.title}
                  </div>
                  <div className="text-faint truncate-1 mt-0.5 text-[11px]">
                    {artistsToString(track.artists)}
                  </div>
                </div>

                {/* 平台短标 */}
                {meta ? (
                  <Tag color={meta.color}>
                    {meta.short}
                  </Tag>
                ) : null}

                {/* 时长与删除 */}
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="tnum text-faint text-[11px] sm:group-hover:hidden">
                    {formatDuration(track.durationMs)}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemove(idx);
                    }}
                    className="text-faint hover:text-[var(--danger)] p-1 sm:hidden sm:group-hover:block transition-colors"
                    aria-label="从队列移除"
                  >
                    <IconClose size={12} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/**
 * 正在播放时的三柱动态跳动音频波形动画
 */
function EqualizerBars(): React.ReactElement {
  return (
    <div className="flex items-end gap-0.5 h-3">
      <span className="w-0.5 rounded-full bg-[var(--accent)] animate-[bounce_0.6s_infinite_ease-in-out]" />
      <span className="w-0.5 rounded-full bg-[var(--accent)] animate-[bounce_0.8s_infinite_ease-in-out_0.2s]" />
      <span className="w-0.5 rounded-full bg-[var(--accent)] animate-[bounce_0.7s_infinite_ease-in-out_0.4s]" />
    </div>
  );
}
