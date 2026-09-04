import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { AudioSource, Quality, Track } from '@fm/shared';
import { trackKey } from '@fm/shared';
import { api, ApiError } from './api.ts';
import { useToast } from '../ui/base.tsx';

export type PlayMode = 'list-loop' | 'single-loop' | 'shuffle';

export interface PlayerContextValue {
  currentTrack: Track | null;
  resolvedSource: AudioSource | null;
  queue: Track[];
  currentIndex: number;
  isPlaying: boolean;
  isLoading: boolean;
  currentTime: number;
  duration: number;
  buffered: number;
  volume: number;
  muted: boolean;
  mode: PlayMode;
  playbackRate: number;
  error: string | null;

  play: (track: Track, newQueue?: Track[], quality?: Quality) => Promise<void>;
  playLocalFile: (title: string, artists: string[], localPath: string) => Promise<void>;
  togglePlay: () => void;
  next: () => void;
  prev: () => void;
  seek: (seconds: number) => void;
  setVolume: (val: number) => void;
  toggleMute: () => void;
  setMode: (mode: PlayMode) => void;
  setPlaybackRate: (rate: number) => void;
  addToQueue: (tracks: Track | Track[]) => void;
  removeFromQueue: (index: number) => void;
  clearQueue: () => void;
}

const PlayerContext = createContext<PlayerContextValue | null>(null);

export function usePlayer(): PlayerContextValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer 必须在 PlayerProvider 内部使用');
  return ctx;
}

const STORAGE_KEY_VOLUME = 'fm-player-volume';
const STORAGE_KEY_MODE = 'fm-player-mode';

export function PlayerProvider({ children }: { children: ReactNode }): React.ReactElement {
  const toast = useToast();
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [resolvedSource, setResolvedSource] = useState<AudioSource | null>(null);
  const [queue, setQueue] = useState<Track[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(-1);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const [volume, setVolumeState] = useState<number>(() => {
    const saved = localStorage.getItem(STORAGE_KEY_VOLUME);
    return saved !== null ? Math.min(1, Math.max(0, Number(saved))) : 0.85;
  });
  const [muted, setMuted] = useState(false);
  const [mode, setModeState] = useState<PlayMode>(() => {
    const saved = localStorage.getItem(STORAGE_KEY_MODE);
    if (saved === 'single-loop' || saved === 'shuffle' || saved === 'list-loop') return saved;
    return 'list-loop';
  });
  const [playbackRate, setPlaybackRateState] = useState(1.0);

  // 初始化单例 Audio
  useEffect(() => {
    const audio = new Audio();
    audio.preload = 'metadata';
    audio.volume = volume;
    audioRef.current = audio;

    const onTimeUpdate = (): void => {
      setCurrentTime(audio.currentTime);
      if (audio.buffered.length > 0) {
        const lastBuffered = audio.buffered.end(audio.buffered.length - 1);
        setBuffered(lastBuffered);
      }
    };

    const onLoadedMetadata = (): void => {
      setDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
    };

    const onPlay = (): void => setIsPlaying(true);
    const onPause = (): void => setIsPlaying(false);
    const onWaiting = (): void => setIsLoading(true);
    const onPlaying = (): void => setIsLoading(false);
    const onCanPlay = (): void => setIsLoading(false);

    const onError = (): void => {
      setIsLoading(false);
      setIsPlaying(false);
      const mediaErr = audio.error;
      const msg = mediaErr?.message || '音频流解码或加载失败';
      setError(msg);
      toast.error('播放失败', msg);
    };

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('waiting', onWaiting);
    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('canplay', onCanPlay);
    audio.addEventListener('error', onError);

    return () => {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('waiting', onWaiting);
      audio.removeEventListener('playing', onPlaying);
      audio.removeEventListener('canplay', onCanPlay);
      audio.removeEventListener('error', onError);
    };
  }, [toast]);

  // 音量更新同步
  const setVolume = useCallback((val: number) => {
    const clamped = Math.min(1, Math.max(0, val));
    setVolumeState(clamped);
    if (audioRef.current) audioRef.current.volume = clamped;
    localStorage.setItem(STORAGE_KEY_VOLUME, String(clamped));
    if (clamped > 0 && muted) setMuted(false);
  }, [muted]);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      if (audioRef.current) audioRef.current.muted = next;
      return next;
    });
  }, []);

  const setMode = useCallback((m: PlayMode) => {
    setModeState(m);
    localStorage.setItem(STORAGE_KEY_MODE, m);
  }, []);

  const setPlaybackRate = useCallback((rate: number) => {
    setPlaybackRateState(rate);
    if (audioRef.current) audioRef.current.playbackRate = rate;
  }, []);

  // 核心播放实现
  const play = useCallback(
    async (track: Track, newQueue?: Track[], quality?: Quality): Promise<void> => {
      const audio = audioRef.current;
      if (!audio) return;

      setError(null);
      setIsLoading(true);
      setCurrentTrack(track);

      // 维护播放队列
      let nextQueue = queue;
      if (newQueue && newQueue.length > 0) {
        nextQueue = newQueue;
        setQueue(nextQueue);
      } else {
        const found = nextQueue.some((t) => trackKey(t) === trackKey(track));
        if (!found) {
          nextQueue = [...nextQueue, track];
          setQueue(nextQueue);
        }
      }

      const idx = nextQueue.findIndex((t) => trackKey(t) === trackKey(track));
      setCurrentIndex(idx >= 0 ? idx : 0);

      // 本地已下载直接取文件流
      const localPath = track.extra?.localPath;
      if (typeof localPath === 'string' && localPath.trim()) {
        const streamUrl = api.localAudioStreamUrl(localPath);
        setResolvedSource({
          url: streamUrl,
          quality: '320k',
          format: localPath.split('.').pop() || 'mp3',
          resolvedBy: '本地下载文件',
        });
        audio.src = streamUrl;
        audio.playbackRate = playbackRate;
        try {
          await audio.play();
        } catch (e) {
          loggerSilent(e);
        }
        setIsLoading(false);
        return;
      }

      // 否则向后端申请四层音源解析与代理流
      try {
        const res = await api.resolvePlayAudio(track, quality);
        setResolvedSource(res.source);
        audio.src = res.streamUrl;
        audio.playbackRate = playbackRate;
        await audio.play();
      } catch (err) {
        const e = err instanceof ApiError ? err : null;
        const msg = e?.message ?? '未能解析到可播放的音源';
        setError(msg);
        toast.error('无法播放这首歌', e?.hint ?? msg);
      } finally {
        setIsLoading(false);
      }
    },
    [queue, playbackRate, toast],
  );

  const playLocalFile = useCallback(
    async (title: string, artists: string[], localPath: string): Promise<void> => {
      const track: Track = {
        id: localPath,
        platform: 'local',
        title,
        artists,
        extra: { localPath },
      };
      await play(track);
    },
    [play],
  );

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!currentTrack) {
      if (queue.length > 0) void play(queue[0]!);
      return;
    }

    if (isPlaying) {
      audio.pause();
    } else {
      audio.play().catch(loggerSilent);
    }
  }, [currentTrack, isPlaying, queue, play]);

  // 切歌逻辑（支持单曲循环/随机播放/列表循环）
  const next = useCallback(() => {
    if (!queue.length) return;
    if (mode === 'shuffle') {
      const remaining = queue.filter((_, i) => i !== currentIndex);
      const pick = remaining.length > 0 ? remaining[Math.floor(Math.random() * remaining.length)]! : queue[0]!;
      void play(pick);
      return;
    }
    const nextIdx = (currentIndex + 1) % queue.length;
    void play(queue[nextIdx]!);
  }, [queue, mode, currentIndex, play]);

  const prev = useCallback(() => {
    if (!queue.length) return;
    const audio = audioRef.current;
    // 如果播放已过 3 秒，回到歌曲开头
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    if (mode === 'shuffle') {
      const pick = queue[Math.floor(Math.random() * queue.length)]!;
      void play(pick);
      return;
    }
    const prevIdx = (currentIndex - 1 + queue.length) % queue.length;
    void play(queue[prevIdx]!);
  }, [queue, mode, currentIndex, play]);

  const seek = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const clamped = Math.max(0, Math.min(seconds, audio.duration || seconds));
    audio.currentTime = clamped;
    setCurrentTime(clamped);
  }, []);

  const addToQueue = useCallback((tracks: Track | Track[]) => {
    const list = Array.isArray(tracks) ? tracks : [tracks];
    if (!list.length) return;
    setQueue((prev) => {
      const existingKeys = new Set(prev.map((t) => trackKey(t)));
      const incoming = list.filter((t) => !existingKeys.has(trackKey(t)));
      return [...prev, ...incoming];
    });
  }, []);

  const removeFromQueue = useCallback(
    (index: number) => {
      setQueue((prev) => {
        const nextQ = prev.filter((_, i) => i !== index);
        if (index === currentIndex) {
          if (nextQ.length > 0) {
            const newIdx = index < nextQ.length ? index : 0;
            void play(nextQ[newIdx]!);
          } else {
            audioRef.current?.pause();
            setCurrentTrack(null);
            setCurrentIndex(-1);
          }
        } else if (index < currentIndex) {
          setCurrentIndex((c) => c - 1);
        }
        return nextQ;
      });
    },
    [currentIndex, play],
  );

  const clearQueue = useCallback(() => {
    audioRef.current?.pause();
    if (audioRef.current) audioRef.current.removeAttribute('src');
    setCurrentTrack(null);
    setResolvedSource(null);
    setQueue([]);
    setCurrentIndex(-1);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  }, []);

  // 歌曲自然播完事件
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onEnded = (): void => {
      if (mode === 'single-loop') {
        audio.currentTime = 0;
        audio.play().catch(loggerSilent);
      } else {
        next();
      }
    };

    audio.addEventListener('ended', onEnded);
    return () => audio.removeEventListener('ended', onEnded);
  }, [mode, next]);

  // 系统级 MediaSession 联动
  useEffect(() => {
    if (!('mediaSession' in navigator) || !currentTrack) return;

    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentTrack.title,
      artist: currentTrack.artists.join(' / '),
      album: currentTrack.album || '',
      artwork: currentTrack.cover
        ? [{ src: currentTrack.cover, sizes: '512x512', type: 'image/jpeg' }]
        : [],
    });

    navigator.mediaSession.setActionHandler('play', togglePlay);
    navigator.mediaSession.setActionHandler('pause', togglePlay);
    navigator.mediaSession.setActionHandler('previoustrack', prev);
    navigator.mediaSession.setActionHandler('nexttrack', next);
    navigator.mediaSession.setActionHandler('seekto', (details) => {
      if (details.seekTime !== undefined) seek(details.seekTime);
    });

    return () => {
      navigator.mediaSession.setActionHandler('play', null);
      navigator.mediaSession.setActionHandler('pause', null);
      navigator.mediaSession.setActionHandler('previoustrack', null);
      navigator.mediaSession.setActionHandler('nexttrack', null);
      navigator.mediaSession.setActionHandler('seekto', null);
    };
  }, [currentTrack, togglePlay, prev, next, seek]);

  return (
    <PlayerContext.Provider
      value={{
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
        error,
        play,
        playLocalFile,
        togglePlay,
        next,
        prev,
        seek,
        setVolume,
        toggleMute,
        setMode,
        setPlaybackRate,
        addToQueue,
        removeFromQueue,
        clearQueue,
      }}
    >
      {children}
    </PlayerContext.Provider>
  );
}

function loggerSilent(_err: unknown): void {
  // 忽略播放中断类非关键异常
}
