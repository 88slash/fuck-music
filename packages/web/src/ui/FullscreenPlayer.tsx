import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import type { Track } from '@fm/shared';
import { PLATFORMS, formatDuration, trackKey, artistsToString } from '@fm/shared';
import { usePlayer, type PlayMode } from '../lib/player-context.tsx';
import { parseLrc, findActiveLyricIndex, type LyricLine } from '../lib/lrc.ts';
import { api } from '../lib/api.ts';
import { IconButton, Tag, cx, useToast } from './base.tsx';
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
  IconMusic,
  IconChevronDown,
  IconSpinner,
} from './icons.tsx';
import { PlaylistDrawer } from './PlayerBar.tsx';

interface FullscreenPlayerProps {
  open: boolean;
  onClose: () => void;
  onRequestDownload?: (tracks: Track[]) => void;
}

export function FullscreenPlayer({
  open,
  onClose,
  onRequestDownload,
}: FullscreenPlayerProps): React.ReactElement | null {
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
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isSeeking, setIsSeeking] = useState(false);
  const [seekVal, setSeekVal] = useState(0);

  // 歌词状态
  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [loadingLyrics, setLoadingLyrics] = useState(false);
  const [lyricsError, setLyricsError] = useState<string | null>(null);

  const isUserScrollingRef = useRef(false);
  const scrollTimerRef = useRef<number | null>(null);
  const lyricContainerRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLDivElement | null)[]>([]);

  // 快捷键监听：Escape 退出，空格播放/暂停
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.code === 'Space') {
        const target = e.target as HTMLElement | null;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, togglePlay]);

  // 拉取当前曲目的动态歌词
  useEffect(() => {
    if (!open || !currentTrack) return;
    let alive = true;
    setLoadingLyrics(true);
    setLyricsError(null);

    api
      .lyrics(
        currentTrack.platform,
        currentTrack.id,
        currentTrack.title,
        artistsToString(currentTrack.artists),
        (currentTrack.extra?.localPath as string) || undefined,
      )
      .then((res) => {
        if (!alive) return;
        if (res.lyrics) {
          const parsed = parseLrc(res.lyrics);
          setLyrics(parsed);
        } else {
          setLyrics([]);
        }
      })
      .catch((err) => {
        if (!alive) return;
        setLyrics([]);
        setLyricsError(err instanceof Error ? err.message : '未能获取歌词');
      })
      .finally(() => {
        if (alive) setLoadingLyrics(false);
      });

    return () => {
      alive = false;
    };
  }, [open, currentTrack?.id, currentTrack?.platform, currentTrack?.title]);

  // 计算当前高亮歌词行
  const activeIndex = useMemo(
    () => findActiveLyricIndex(lyrics, currentTime),
    [lyrics, currentTime],
  );

  // 监听用户滚轮翻查歌词：用户翻阅时暂停自动跟随居中
  const handleLyricsScroll = useCallback(() => {
    isUserScrollingRef.current = true;
    if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = window.setTimeout(() => {
      isUserScrollingRef.current = false;
    }, 3200);
  }, []);

  // 歌词自动平滑滚动居中
  useEffect(() => {
    if (!open || isUserScrollingRef.current || activeIndex < 0) return;
    const el = lineRefs.current[activeIndex];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [open, activeIndex]);

  // 切换循环模式
  const cycleMode = useCallback(() => {
    const nextMode: Record<PlayMode, PlayMode> = {
      'list-loop': 'single-loop',
      'single-loop': 'shuffle',
      shuffle: 'list-loop',
    };
    const target = nextMode[mode];
    setMode(target);
    const label: Record<PlayMode, string> = {
      'list-loop': '列表循环',
      'single-loop': '单曲循环',
      shuffle: '随机播放',
    };
    toast.info(label[target]);
  }, [mode, setMode, toast]);

  // 切换倍速
  const cycleSpeed = useCallback(() => {
    const speeds = [1.0, 1.25, 1.5, 2.0];
    const curIdx = speeds.indexOf(playbackRate);
    const nextIdx = (curIdx + 1) % speeds.length;
    const target = speeds[nextIdx] ?? 1.0;
    setPlaybackRate(target);
    toast.ok(`播放倍速: ${target}x`);
  }, [playbackRate, setPlaybackRate, toast]);

  if (!open) return null;

  const effectiveTime = isSeeking ? seekVal : currentTime;
  const progressPercent = duration > 0 ? (effectiveTime / duration) * 100 : 0;
  const bufferedPercent = duration > 0 ? Math.min(100, (buffered / duration) * 100) : 0;
  const meta = currentTrack ? PLATFORMS[currentTrack.platform] : null;

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex flex-col overflow-hidden bg-[#0a0a0c] text-white select-none animate-fade-in"
      style={{
        animationDuration: '0.35s',
      }}
    >
      {/* 1. Apple Music 动态流光背景层 */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {currentTrack?.cover ? (
          <div
            className="absolute -inset-16 opacity-50 transition-all duration-1000"
            style={{
              backgroundImage: `url(${currentTrack.cover})`,
              backgroundSize: 'cover',
              backgroundPosition: 'center',
              filter: 'blur(100px) saturate(220%)',
              transform: isPlaying ? 'scale(1.2) rotate(1.5deg)' : 'scale(1.05) rotate(0deg)',
              transition: 'transform 12s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.8s ease',
            }}
          />
        ) : null}

        {/* 辅色流光光晕 */}
        <div
          className="absolute inset-0 opacity-40 transition-opacity duration-700"
          style={{
            background: meta
              ? `radial-gradient(circle at 20% 25%, ${meta.color} 0%, transparent 55%), radial-gradient(circle at 80% 75%, color-mix(in srgb, ${meta.color} 60%, #9061f9) 0%, transparent 60%)`
              : 'radial-gradient(circle at 50% 50%, #4f46e5 0%, transparent 60%)',
          }}
        />

        {/* 优雅深邃暗调磨砂罩 */}
        <div className="absolute inset-0 bg-black/40 backdrop-blur-[45px]" />
      </div>

      {/* 2. 顶部导航与收起区 */}
      <header className="relative z-10 flex h-14 sm:h-16 shrink-0 items-center justify-between px-4 sm:px-6 lg:px-12 pt-[env(safe-area-inset-top,0px)]">
        {/* 左侧：收起播放器大胶囊 */}
        <button
          type="button"
          onClick={onClose}
          className="glass group flex h-9.5 items-center gap-2 rounded-full px-3.5 text-[13px] font-medium transition-all duration-200 hover:scale-105 active:scale-95 text-white/80 hover:text-white"
          title="收起全屏播放器 (Esc)"
        >
          <IconChevronDown size={18} className="transition-transform group-hover:translate-y-0.5" />
          <span className="hidden sm:inline">收起</span>
        </button>

        {/* 中间：专辑与音质信息小标 */}
        <div className="flex items-center gap-2 text-center text-[12.5px] font-medium text-white/60 truncate-1 max-w-[50vw]">
          {currentTrack?.album ? (
            <span className="truncate-1">专辑：{currentTrack.album}</span>
          ) : (
            <span>正在播放</span>
          )}
          {resolvedSource ? (
            <span className="tnum rounded-full bg-white/10 px-2 py-0.5 text-[10.5px] text-white/75 font-semibold">
              {resolvedSource.quality.toUpperCase()} · {resolvedSource.format.toUpperCase()}
            </span>
          ) : null}
        </div>

        {/* 右侧：关闭按钮与快捷操作 */}
        <div className="flex items-center gap-2">
          {meta ? (
            <Tag color={meta.color}>
              {meta.name}
            </Tag>
          ) : null}
          <IconButton size="sm" label="收起播放器" onClick={onClose} className="text-white/70 hover:text-white">
            <IconChevronDown size={20} />
          </IconButton>
        </div>
      </header>

      {/* 3. 核心展示区域：左侧大封面与歌曲信息，右侧 Apple Music 动态歌词 */}
      <main className="relative z-10 mx-auto flex w-full max-w-[1400px] min-h-0 flex-1 flex-col lg:flex-row items-center justify-center gap-4 sm:gap-8 lg:gap-16 px-4 sm:px-6 lg:px-12 py-2 overflow-hidden">
        {/* 左栏：拟物大封面 + 歌曲信息 */}
        <section className="flex flex-col items-center lg:items-start text-center lg:text-left shrink-0 w-full max-w-[180px] sm:max-w-[280px] lg:max-w-[440px]">
          {/* 大封面 */}
          <div
            className={cx(
              'relative aspect-square w-full rounded-[20px] sm:rounded-[28px] overflow-hidden transition-all duration-700 select-none ring-1 ring-white/15',
              isPlaying ? 'scale-100' : 'scale-[0.94] opacity-90',
            )}
            style={{
              boxShadow: '0 16px 40px -10px rgba(0, 0, 0, 0.85), 0 0 1px 1px rgba(255, 255, 255, 0.1)',
            }}
          >
            {currentTrack?.cover ? (
              <img
                src={currentTrack.cover}
                alt={currentTrack.title}
                className="size-full object-cover select-none"
                draggable={false}
              />
            ) : (
              <div
                className="flex size-full items-center justify-center text-white/80"
                style={{
                  background: meta
                    ? `linear-gradient(135deg, ${meta.color}, color-mix(in srgb, ${meta.color} 40%, #111))`
                    : 'linear-gradient(135deg, #4f46e5, #0f172a)',
                }}
              >
                <IconMusic size={56} className="sm:size-[72px]" />
              </div>
            )}
          </div>

          {/* 歌曲主标题与艺术家 */}
          <div className="mt-3 sm:mt-6 w-full min-w-0">
            <div className="flex items-center justify-center lg:justify-start gap-2">
              <h1 className="truncate-1 text-[20px] sm:text-[28px] lg:text-[32px] font-black tracking-tight text-white/95">
                {currentTrack?.title || '未在播放'}
              </h1>
              {currentTrack?.vip ? (
                <span className="shrink-0 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-300 border border-amber-500/30">
                  VIP
                </span>
              ) : null}
            </div>

            <p className="truncate-1 mt-1 text-[13.5px] sm:text-[17px] font-medium text-white/70">
              {currentTrack ? artistsToString(currentTrack.artists) : '请从曲库或搜索选择曲目'}
            </p>
          </div>
        </section>

        {/* 右栏：Apple Music 同步动态滚动歌词 */}
        <section
          className="relative flex min-h-0 flex-1 flex-col w-full h-full max-h-[300px] sm:max-h-[440px] lg:max-h-[600px] overflow-hidden"
          style={{
            maskImage: 'linear-gradient(to bottom, transparent 0%, rgba(0, 0, 0, 1) 8%, rgba(0, 0, 1) 92%, transparent 100%)',
            WebkitMaskImage: 'linear-gradient(to bottom, transparent 0%, rgba(0, 0, 0, 1) 8%, rgba(0, 0, 0, 1) 92%, transparent 100%)',
          }}
        >

          {/* 歌词主滚动容器 */}
          <div
            ref={lyricContainerRef}
            onWheel={handleLyricsScroll}
            onTouchMove={handleLyricsScroll}
            className="h-full overflow-y-auto px-2 sm:px-4 lg:px-8 py-16 sm:py-24 space-y-4 sm:space-y-6 lg:space-y-8 custom-scrollbar text-center lg:text-left scroll-smooth"
          >
            {loadingLyrics ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-white/40">
                <IconSpinner size={24} />
                <span className="text-[14px]">正在检索歌词...</span>
              </div>
            ) : lyrics.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-white/40">
                <IconMusic size={32} className="opacity-50" />
                <span className="text-[16px] font-medium">
                  {lyricsError || '纯音乐 / 暂无同步歌词'}
                </span>
                <span className="text-[12px] opacity-60">静心享受旋律之美</span>
              </div>
            ) : (
              lyrics.map((line, idx) => {
                const isActive = idx === activeIndex;
                const isPassed = idx < activeIndex;

                return (
                  <div
                    key={line.id}
                    ref={(el) => {
                      lineRefs.current[idx] = el;
                    }}
                    onClick={() => seek(line.time)}
                    className={cx(
                      'cursor-pointer transition-all duration-300 transform select-none rounded-xl px-2 py-1',
                      isActive
                        ? 'text-[20px] sm:text-[28px] lg:text-[33px] font-black text-white scale-[1.03] origin-center lg:origin-left drop-shadow-[0_4px_16px_rgba(255,255,255,0.25)] opacity-100'
                        : isPassed
                          ? 'text-[15px] sm:text-[21px] lg:text-[24px] font-semibold text-white/30 hover:text-white/70 hover:opacity-80 scale-100'
                          : 'text-[15px] sm:text-[21px] lg:text-[24px] font-semibold text-white/45 hover:text-white/80 hover:opacity-90 scale-100',
                    )}
                  >
                    {line.text || '···'}
                  </div>
                );
              })
            )}
          </div>
        </section>
      </main>

      {/* 4. 底部播放控制条 */}
      <footer className="relative z-10 w-full shrink-0 border-t border-white/10 px-4 sm:px-6 lg:px-12 pt-3 pb-[max(1.2rem,env(safe-area-inset-bottom,0px))]">
        <div className="mx-auto flex w-full max-w-[1240px] flex-col gap-3">
          {/* 进度条与时间显示 */}
          <div className="flex items-center gap-3 w-full">
            <span className="tnum w-11 text-right text-[11.5px] font-medium text-white/60">
              {formatDuration(effectiveTime * 1000)}
            </span>

            <div className="relative flex flex-1 items-center group py-2">
              {/* 缓冲底条 */}
              <div className="absolute inset-x-0 h-1.5 rounded-full bg-white/15 overflow-hidden">
                <div
                  className="h-full bg-white/20 transition-all duration-300"
                  style={{ width: `${bufferedPercent}%` }}
                />
              </div>

              {/* 播放进度高亮条 */}
              <div
                className="pointer-events-none absolute left-0 h-1.5 rounded-full bg-[var(--accent)]"
                style={{ width: `${progressPercent}%` }}
              />

              {/* 原生滑块 input 驱动精确 seek */}
              <input
                type="range"
                min={0}
                max={duration || 100}
                step={0.1}
                value={effectiveTime}
                onMouseDown={() => setIsSeeking(true)}
                onTouchStart={() => setIsSeeking(true)}
                onChange={(e) => setSeekVal(Number(e.target.value))}
                onMouseUp={() => {
                  seek(seekVal);
                  setIsSeeking(false);
                }}
                onTouchEnd={() => {
                  seek(seekVal);
                  setIsSeeking(false);
                }}
                aria-label="全屏播放进度"
                className="relative z-10 h-1.5 w-full cursor-pointer appearance-none bg-transparent opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
              />
            </div>

            <span className="tnum w-11 text-[11.5px] font-medium text-white/60">
              {formatDuration(duration * 1000)}
            </span>
          </div>

          {/* 按钮群组：模式、上一曲、播放/暂停、下一曲、倍速、音量、队列 */}
          <div className="flex items-center justify-between gap-4">
            {/* 左侧：播放模式与倍速 */}
            <div className="flex items-center gap-2">
              <IconButton
                size="md"
                label={
                  mode === 'single-loop'
                    ? '单曲循环'
                    : mode === 'shuffle'
                      ? '随机播放'
                      : '列表循环'
                }
                onClick={cycleMode}
                className="text-white/70 hover:text-white"
              >
                {mode === 'single-loop' ? (
                  <IconRepeatOne size={19} className="text-[var(--accent)]" />
                ) : mode === 'shuffle' ? (
                  <IconShuffle size={19} className="text-[var(--accent)]" />
                ) : (
                  <IconRepeat size={19} />
                )}
              </IconButton>

              <button
                type="button"
                onClick={cycleSpeed}
                className="tnum rounded-full bg-white/10 px-3 py-1 text-[12px] font-bold text-white/80 hover:bg-white/15 hover:text-white transition-colors"
                title="调整播放倍速"
              >
                {playbackRate}x
              </button>
            </div>

            {/* 中间核心控制器：上一曲、大播放/暂停键、下一曲 */}
            <div className="flex items-center gap-5 sm:gap-7">
              <button
                type="button"
                onClick={prev}
                aria-label="上一曲"
                className="flex size-11 items-center justify-center rounded-full text-white/70 hover:text-white hover:bg-white/10 active:bg-white/15 transition-all duration-200 active:scale-90 cursor-pointer"
              >
                <IconPrev size={22} />
              </button>

              <button
                type="button"
                onClick={togglePlay}
                aria-label={isPlaying ? '暂停' : '播放'}
                className="group relative flex size-14 sm:size-15 items-center justify-center rounded-full text-white backdrop-blur-2xl border border-white/30 hover:border-white/50 transition-all duration-300 ease-spring hover:scale-108 active:scale-95 cursor-pointer ring-4 ring-white/10 hover:ring-white/20"
                style={{
                  background: 'radial-gradient(circle at 35% 28%, rgba(255, 255, 255, 0.28), rgba(255, 255, 255, 0.14))',
                  boxShadow: isPlaying
                    ? '0 10px 32px rgba(0, 0, 0, 0.4), 0 0 24px -2px var(--accent-soft), inset 0 1.5px 1.5px rgba(255, 255, 255, 0.55)'
                    : '0 10px 32px rgba(0, 0, 0, 0.4), inset 0 1.5px 1.5px rgba(255, 255, 255, 0.55)',
                }}
              >
                {isLoading ? (
                  <IconSpinner size={24} className="text-white" />
                ) : isPlaying ? (
                  <IconPause size={24} className="drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)]" />
                ) : (
                  <IconPlay size={24} className="ml-1 drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)]" />
                )}
              </button>

              <button
                type="button"
                onClick={next}
                aria-label="下一曲"
                className="flex size-11 items-center justify-center rounded-full text-white/70 hover:text-white hover:bg-white/10 active:bg-white/15 transition-all duration-200 active:scale-90 cursor-pointer"
              >
                <IconNext size={22} />
              </button>
            </div>

            {/* 右侧：音量调节与播放队列入口 */}
            <div className="flex items-center gap-3">
              {/* 音量控制 */}
              <div className="hidden sm:flex items-center gap-2">
                <IconButton
                  size="sm"
                  label={muted ? '恢复声音' : '静音'}
                  onClick={toggleMute}
                  className="text-white/70 hover:text-white"
                >
                  {muted || volume === 0 ? <IconVolumeMute size={18} /> : <IconVolume size={18} />}
                </IconButton>
                <div className="relative flex w-20 items-center">
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={muted ? 0 : volume}
                    onChange={(e) => setVolume(Number(e.target.value))}
                    aria-label="音量调节"
                    className="h-1 w-full cursor-pointer appearance-none rounded-full bg-white/20 accent-[var(--accent)]"
                  />
                </div>
              </div>

              {/* 队列按钮 */}
              <button
                type="button"
                onClick={() => setDrawerOpen(!drawerOpen)}
                aria-label="查看播放队列"
                className={cx(
                  'flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-semibold transition-all',
                  drawerOpen
                    ? 'bg-[var(--accent)] text-white shadow-md'
                    : 'bg-white/10 text-white/80 hover:bg-white/15 hover:text-white',
                )}
              >
                <IconListMusic size={16} />
                <span className="tnum text-[11.5px] font-bold">{queue.length}</span>
              </button>
            </div>
          </div>
        </div>
      </footer>

      {/* 5. 队列抽屉浮层 */}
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
    </div>,
    document.body,
  );
}
