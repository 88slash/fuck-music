import { useCallback, useEffect, useState } from 'react';
import type { PlaylistSummary, Track } from '@fm/shared';
import { api, ApiError } from './lib/api.ts';
import { useApp } from './lib/app-context.tsx';
import { summarize, useTaskStream } from './lib/tasks.ts';
import { Button, Dot, IconButton, Input, Modal, Tag, useToast, cx } from './ui/base.tsx';
import {
  IconConvert,
  IconDownload,
  IconImport,
  IconLibrary,
  IconLock,
  IconMoon,
  IconPlus,
  IconSearch,
  IconSettings,
  IconSun,
} from './ui/icons.tsx';
import { useAuth } from './lib/auth-context.tsx';
import { SearchView } from './views/SearchView.tsx';
import { ImportView } from './views/ImportView.tsx';
import { LibraryView } from './views/LibraryView.tsx';
import { ConvertView } from './views/ConvertView.tsx';
import { SettingsView } from './views/SettingsView.tsx';
import { TaskPanel } from './views/TaskDock.tsx';
import { PlayerBar } from './ui/PlayerBar.tsx';
import { usePlayer } from './lib/player-context.tsx';
import { BrandLogo } from './ui/BrandLogo.tsx';
import { ensureDownloadDirOrPrompt } from './lib/dir-handle.ts';
import { clientTaskManager } from './lib/tasks.ts';

/**
 * 应用外壳。
 *
 * 布局分为：顶部导航栏（集成任务中心入口与下拉面板）、中间内容展示区。
 * 任务列表已整合到顶部导航栏中，底部不再常驻占位。
 */

type Tab = 'search' | 'import' | 'library' | 'convert' | 'tasks' | 'settings';

const VALID_TABS: Tab[] = ['search', 'import', 'library', 'convert', 'tasks', 'settings'];

function getTabFromUrl(): Tab {
  if (typeof window === 'undefined') return 'search';
  // 1. 优先读取 hash，例如 #/settings 或 #settings
  const hash = window.location.hash.replace(/^#\/?/, '').trim().toLowerCase();
  if (VALID_TABS.includes(hash as Tab)) return hash as Tab;

  // 2. 其次读取 pathname，例如 /settings 或 /convert
  const path = window.location.pathname.replace(/^\/+/, '').split('/')[0]?.trim().toLowerCase();
  if (path && VALID_TABS.includes(path as Tab)) return path as Tab;

  return 'search';
}

const TABS: { id: Tab; label: string; icon: React.ReactElement }[] = [
  { id: 'search', label: '搜索', icon: <IconSearch size={16.5} /> },
  { id: 'import', label: '导入', icon: <IconImport size={16.5} /> },
  { id: 'library', label: '歌单', icon: <IconLibrary size={16.5} /> },
  { id: 'convert', label: '转换', icon: <IconConvert size={16.5} /> },
  { id: 'tasks', label: '任务', icon: <IconDownload size={16.5} /> },
  { id: 'settings', label: '设置', icon: <IconSettings size={16.5} /> },
];

export function App(): React.ReactElement {
  const { theme, setTheme, health, settings } = useApp();
  const { logout } = useAuth();
  const { currentTrack, queue, togglePlay, next, prev } = usePlayer();
  const toast = useToast();
  const taskState = useTaskStream();

  const [tab, setTab] = useState<Tab>(() => getTabFromUrl());
  const [dockOpen, setDockOpen] = useState(false);
  const [libraryToken, setLibraryToken] = useState(0);

  const switchTab = useCallback((nextTab: Tab, replace = false) => {
    setTab(nextTab);
    if (typeof window === 'undefined') return;
    const targetPath = nextTab === 'search' ? '/' : `/${nextTab}`;
    if (window.location.pathname !== targetPath) {
      if (replace) {
        window.history.replaceState(null, '', targetPath);
      } else {
        window.history.pushState(null, '', targetPath);
      }
    }
  }, []);

  useEffect(() => {
    const onLocationChange = (): void => {
      const current = getTabFromUrl();
      setTab(current);
    };
    window.addEventListener('popstate', onLocationChange);
    window.addEventListener('hashchange', onLocationChange);
    return () => {
      window.removeEventListener('popstate', onLocationChange);
      window.removeEventListener('hashchange', onLocationChange);
    };
  }, []);

  /* 下载确认与「加入歌单」两个跨页面的对话框放在外壳层 */
  const [pendingDownload, setPendingDownload] = useState<{ tracks: Track[]; name?: string; playlistName?: string } | null>(null);
  const [pendingAdd, setPendingAdd] = useState<Track[] | null>(null);

  const summary = summarize(taskState.tasks);

  /* ---------------- 快捷键 ---------------- */

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // 在输入框里不抢按键
      const el = e.target as HTMLElement | null;
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        switchTab('search');
        return;
      }
      if (typing) return;

      // 数字键 1-6 切页面
      const idx = Number(e.key);
      if (idx >= 1 && idx <= TABS.length) {
        switchTab(TABS[idx - 1]!.id);
        return;
      }
      if (e.key === '`') {
        setDockOpen((v) => !v);
        return;
      }
      // 空格键切换播放/暂停
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
        return;
      }
      // Cmd/Ctrl + 左右键切歌
      if ((e.metaKey || e.ctrlKey) && e.key === 'ArrowRight') {
        e.preventDefault();
        next();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'ArrowLeft') {
        e.preventDefault();
        prev();
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, next, prev]);

  /* ---------------- 下载入口 ---------------- */

  const requestDownload = useCallback(
    async (tracks: Track[], name?: string, playlistName?: string) => {
      if (!tracks.length) {
        toast.error('没有选中任何歌曲');
        return;
      }
      // 单首直接下载到用户本地电脑：先确保配置了下载目录
      if (tracks.length === 1) {
        const track = tracks[0]!;
        const dirRes = await ensureDownloadDirOrPrompt();
        if (dirRes.canceled) {
          toast.info('已取消下载');
          return;
        }

        setDockOpen(true);
        toast.ok('开始下载', `${track.title}，可在任务面板查看进度`);
        void clientTaskManager.startDownloadTasks([track], {
          quality: settings?.preferredQuality,
          dirHandle: dirRes.handle,
        });
        return;
      }
      setPendingDownload({ tracks, ...(name ? { name } : {}), ...(playlistName ? { playlistName } : {}) });
    },
    [toast, settings],
  );

  /* ---------------- 渲染 ---------------- */

  return (
    <div className="relative flex h-full flex-col">
      {/* 背景光斑：玻璃效果的前提 */}
      <div className="aurora" aria-hidden="true">
        <i />
      </div>

      {/* 顶栏：桌面端居中大胶囊导航 + 移动端极简紧凑栏 */}
      <header className="relative z-40 pointer-events-auto mx-auto flex w-full max-w-[1600px] shrink-0 items-center justify-between gap-3 px-3.5 sm:px-5 pt-3 pb-2">
        {/* 左侧：Logo 与品牌区 */}
        <div className="flex items-center justify-start">
          <BrandLogo
            size="sm"
            onClick={() => switchTab('search')}
          />
        </div>

        {/* 中间：桌面端居中大圆角胶囊导航栏（移动端隐藏，使用吸底导航） */}
        <nav
          className="hidden md:flex glass nav-pill-shadow relative flex-none items-center gap-1.5 rounded-full p-1.5 transition-all duration-200 ease-spring select-none"
          aria-label="主导航"
          onClick={(e) => {
            // 点击到 nav 容器内边距空白处时智能兜底，选中最近的 Tab
            if (e.target === e.currentTarget) {
              const clickX = e.clientX;
              const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
              let closestTab: Tab | null = null;
              let minDistance = Infinity;
              buttons.forEach((btn, idx) => {
                const bRect = btn.getBoundingClientRect();
                const center = bRect.left + bRect.width / 2;
                const dist = Math.abs(clickX - center);
                if (dist < minDistance) {
                  minDistance = dist;
                  closestTab = TABS[idx]?.id ?? null;
                }
              });
              if (closestTab) switchTab(closestTab);
            }
          }}
        >
          {TABS.map((t, i) => {
            const isTasks = t.id === 'tasks';
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => switchTab(t.id)}
                title={`${t.label}（快捷键 ${i + 1}）`}
                className={cx(
                  'group relative flex h-9 items-center rounded-full px-4 text-[13.5px] font-medium transition-all duration-200 cursor-pointer select-none',
                  'before:absolute before:-inset-y-2 before:inset-x-0 before:content-[\'\']',
                  active
                    ? 'bg-[var(--accent-soft)] text-accent shadow-sm font-semibold border border-[var(--accent)]/30'
                    : 'text-dim hover:text-normal hover:bg-[var(--glass-bg-hover)] border border-transparent',
                )}
                style={
                  active
                    ? {
                        boxShadow: '0 2px 14px -2px var(--accent-soft)',
                      }
                    : undefined
                }
              >
                <span className="flex items-center gap-2 pointer-events-none transition-transform duration-100 group-active:scale-95">
                  {t.icon}
                  <span>{t.label}</span>
                  {isTasks && summary.hasActivity ? (
                    <Dot color="var(--accent)" pulse />
                  ) : isTasks && summary.failed > 0 ? (
                    <Dot color="var(--danger)" />
                  ) : null}
                </span>
              </button>
            );
          })}
        </nav>

        {/* 右侧：功能控制区 */}
        <div className="flex items-center justify-end gap-1.5 sm:gap-2.5">
          {health && !health.ffmpeg.available ? (
            <button type="button" onClick={() => switchTab('settings')} className="hidden sm:inline-block">
              <Tag color="var(--warn)" title="转码功能需要 ffmpeg">
                缺 ffmpeg
              </Tag>
            </button>
          ) : null}

          {settings?.proxy ? <Tag className="hidden sm:inline-block" title={`走代理 ${settings.proxy}`}>代理</Tag> : null}

          {/* 顶栏常驻任务指示/快速面板按钮 */}
          <button
            type="button"
            onClick={() => setDockOpen((v) => !v)}
            className={cx(
              'glass flex h-8 sm:h-9 items-center gap-1.5 sm:gap-2 rounded-full px-2.5 sm:px-3.5 text-[12px] sm:text-[13px] font-medium transition-all duration-200 ease-spring hover:-translate-y-0.5 active:scale-95 cursor-pointer',
              dockOpen
                ? 'border-[var(--accent)] text-accent shadow-sm'
                : 'text-dim hover:text-normal hover:bg-[var(--glass-bg-hover)]',
            )}
            title="查看任务列表面板（快捷键 `）"
          >
            <IconDownload size={14} />
            <span className="hidden sm:inline">任务</span>
            {summary.hasActivity ? (
              <>
                <Dot color="var(--accent)" pulse />
                <span className="tnum font-semibold text-accent">{summary.percent}%</span>
              </>
            ) : summary.failed > 0 ? (
              <span className="flex size-4 items-center justify-center rounded-full bg-[var(--danger)] text-[9px] font-bold text-white shadow-xs">
                {summary.failed}
              </span>
            ) : summary.done > 0 ? (
              <span className="text-faint tnum text-[11px]">({summary.done})</span>
            ) : null}
          </button>

          <IconButton
            size="sm"
            label={theme === 'light' ? '切换到深色' : '切换到浅色'}
            onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
          >
            {theme === 'light' ? <IconMoon size={15} /> : <IconSun size={15} />}
          </IconButton>

          <IconButton
            size="sm"
            label="锁定网站并退出"
            onClick={logout}
          >
            <IconLock size={15} />
          </IconButton>
        </div>
      </header>

      {/* 顶部下拉任务面板浮窗 */}
      <TaskPanel
        state={taskState}
        open={dockOpen}
        onClose={() => setDockOpen(false)}
        mode="popover"
      />

      {/* 内容主体：每次切换 Tab 触发顺滑淡入微动效，预留安全高度 */}
      <main
        key={tab}
        className={cx(
          'relative z-10 mx-auto min-h-0 w-full max-w-[1600px] flex-1 px-3 sm:px-4 animate-fade-in transition-all duration-200',
          currentTrack || queue.length > 0 ? 'pb-40 md:pb-24' : 'pb-22 md:pb-4',
        )}
      >
        {tab === 'search' ? (
          <SearchView onDownloadTracks={requestDownload} onAddToPlaylist={setPendingAdd} />
        ) : tab === 'import' ? (
          <ImportView
            onDownloadTracks={requestDownload}
            onImported={() => setLibraryToken((v) => v + 1)}
          />
        ) : tab === 'library' ? (
          <LibraryView refreshToken={libraryToken} onOpenDock={() => setDockOpen(true)} />
        ) : tab === 'convert' ? (
          <ConvertView onOpenDock={() => setDockOpen(true)} />
        ) : tab === 'tasks' ? (
          <div className="h-full py-1">
            <TaskPanel state={taskState} mode="page" />
          </div>
        ) : (
          <SettingsView />
        )}
      </main>

      {/* 移动端专属悬浮全圆角毛玻璃胶囊导航栏 */}
      <div className="md:hidden fixed bottom-[max(0.65rem,env(safe-area-inset-bottom,0px))] left-1/2 -translate-x-1/2 z-40 w-[95%] max-w-[440px] select-none pointer-events-auto animate-fade-up">
        <nav
          className="glass nav-pill-shadow relative flex items-center gap-1 rounded-full border border-[var(--glass-border-strong)] p-1.5 transition-all"
          style={{
            background: 'var(--panel-bg)',
            backdropFilter: 'blur(28px) saturate(190%)',
            WebkitBackdropFilter: 'blur(28px) saturate(190%)',
          }}
          aria-label="移动端底部导航"
        >
          {TABS.map((t) => {
            const isTasks = t.id === 'tasks';
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => switchTab(t.id)}
                title={t.label}
                aria-label={t.label}
                aria-current={active ? 'page' : undefined}
                className={cx(
                  'group relative flex h-10.5 items-center justify-center rounded-full border transition-all duration-300 ease-spring cursor-pointer active:scale-95',
                  active
                    ? 'flex-[1.9] px-3 border-[var(--accent)]/30 bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'flex-1 px-0 border-transparent text-dim hover:text-normal hover:bg-[var(--glass-bg-hover)]',
                )}
                style={
                  active
                    ? {
                        boxShadow: 'inset 0 1px 0 rgb(255 255 255 / 0.16), 0 4px 16px -4px var(--accent-soft)',
                      }
                    : undefined
                }
              >
                <span
                  className={cx(
                    'relative flex size-5 shrink-0 items-center justify-center transition-transform duration-200 ease-spring',
                    active ? 'scale-105' : 'opacity-85 group-hover:opacity-100',
                  )}
                >
                  {t.icon}
                  {isTasks && summary.hasActivity ? (
                    <span className="absolute -top-0.5 -right-1 flex size-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--accent)] opacity-75" />
                      <span className="relative inline-flex rounded-full size-2 bg-[var(--accent)]" />
                    </span>
                  ) : isTasks && summary.failed > 0 ? (
                    <span className="absolute -top-1 -right-1.5 flex size-3.5 items-center justify-center rounded-full bg-[var(--danger)] text-[8.5px] font-bold text-white">
                      {summary.failed}
                    </span>
                  ) : null}
                </span>
                <span
                  className={cx(
                    'grid overflow-hidden transition-[grid-template-columns,opacity,margin] duration-300 ease-spring',
                    active ? 'ml-1.5 grid-cols-[1fr] opacity-100' : 'ml-0 grid-cols-[0fr] opacity-0',
                  )}
                >
                  <span className="min-w-0 whitespace-nowrap text-[12px] font-semibold leading-none tracking-tight">
                    {t.label}
                  </span>
                </span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* 批量下载确认 */}
      <BatchDownloadDialog
        request={pendingDownload}
        onClose={() => setPendingDownload(null)}
        onStarted={() => {
          setPendingDownload(null);
          setDockOpen(true);
        }}
      />

      {/* 加入歌单 */}
      <AddToPlaylistDialog
        tracks={pendingAdd}
        onClose={() => setPendingAdd(null)}
        onDone={() => {
          setPendingAdd(null);
          setLibraryToken((v) => v + 1);
        }}
      />

      {/* 常驻吸底毛玻璃播放器条 */}
      <PlayerBar onRequestDownload={(tracks) => requestDownload(tracks)} />
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 批量下载确认
 * ------------------------------------------------------------------ */

function BatchDownloadDialog({
  request,
  onClose,
  onStarted,
}: {
  request: { tracks: Track[]; name?: string; playlistName?: string } | null;
  onClose: () => void;
  onStarted: () => void;
}): React.ReactElement {
  const { settings, profiles } = useApp();
  const toast = useToast();
  const [quality, setQuality] = useState(settings?.preferredQuality ?? '320k');
  const [crossPlatform, setCrossPlatform] = useState(true);
  const [convertId, setConvertId] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (request && settings) {
      setQuality(settings.preferredQuality);
      setConvertId(settings.autoConvertProfileId ?? '');
    }
  }, [request, settings]);

  if (!request) return <Modal open={false} onClose={onClose} title="" children={null} />;

  const vipCount = request.tracks.filter((t) => t.vip).length;
  const naCount = request.tracks.filter((t) => t.unavailable).length;

  const start = async (): Promise<void> => {
    // 1. 确保已选择本地目录；若未配置，先让用户选择！
    const dirRes = await ensureDownloadDirOrPrompt();
    if (dirRes.canceled) {
      toast.info('已取消选择下载路径');
      return;
    }

    setBusy(true);
    onClose();
    onStarted();

    toast.ok(`已加入下载任务 (${request.tracks.length} 首)`, '正在下载并保存到本地电脑，可在任务面板查看进度');

    void clientTaskManager
      .startDownloadTasks(request.tracks, {
        quality,
        playlistName: request.playlistName,
        dirHandle: dirRes.handle,
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`下载 ${request.tracks.length} 首`}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" loading={busy} onClick={() => void start()}>
            开始
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {vipCount > 0 || naCount > 0 ? (
          <div
            className="rounded-[11px] border px-3 py-2.5 text-[11.5px] leading-relaxed"
            style={{ background: 'rgb(251 191 36 / 0.07)', borderColor: 'rgb(251 191 36 / 0.22)' }}
          >
            其中 {vipCount > 0 ? `${vipCount} 首需要会员` : ''}
            {vipCount > 0 && naCount > 0 ? '，' : ''}
            {naCount > 0 ? `${naCount} 首标记为无版权` : ''}
            。这些会先试跨平台匹配，拿不到完整音频的会明确报失败，不会留下残缺文件。
          </div>
        ) : null}

        <div>
          <div className="text-faint mb-2 text-[11.5px]">首选音质（拿不到会自动降级）</div>
          <div className="flex flex-wrap gap-1.5">
            {(['128k', '192k', '320k', 'flac'] as const).map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => setQuality(q)}
                className={cx(
                  'h-7.5 rounded-full border px-3 text-[12.5px] font-medium transition-all',
                  quality === q ? '' : 'text-dim',
                )}
                style={
                  quality === q
                    ? { background: 'var(--accent-soft)', borderColor: 'var(--accent)', color: 'var(--accent)' }
                    : { borderColor: 'var(--glass-border)' }
                }
              >
                {q === 'flac' ? '无损' : q}
              </button>
            ))}
          </div>
        </div>

        <label className="flex cursor-pointer items-center justify-between gap-4 py-1">
          <span>
            <span className="block text-[13px]">允许跨平台找音源</span>
            <span className="text-faint text-[11px]">本平台拿不到时去别的平台搜同一首歌</span>
          </span>
          <input
            type="checkbox"
            checked={crossPlatform}
            onChange={(e) => setCrossPlatform(e.target.checked)}
            className="size-4 accent-[var(--accent)]"
          />
        </label>

        <div>
          <div className="text-faint mb-1.5 text-[11.5px]">下载完自动转码</div>
          <select
            value={convertId}
            onChange={(e) => setConvertId(e.target.value)}
            aria-label="自动转码预设"
            className="glass h-9 w-full cursor-pointer rounded-full px-4 text-[13px] outline-none"
          >
            <option value="" style={{ background: '#15151c', color: '#f4f4f6' }}>
              不转码
            </option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id} style={{ background: '#15151c', color: '#f4f4f6' }}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ *
 * 加入歌单
 * ------------------------------------------------------------------ */

function AddToPlaylistDialog({
  tracks,
  onClose,
  onDone,
}: {
  tracks: Track[] | null;
  onClose: () => void;
  onDone: () => void;
}): React.ReactElement {
  const toast = useToast();
  const [list, setList] = useState<(PlaylistSummary & { localKey: string })[]>([]);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!tracks) return;
    void api
      .listPlaylists()
      .then((r) => setList(r.playlists))
      .catch(() => {});
  }, [tracks]);

  if (!tracks) return <Modal open={false} onClose={onClose} title="" children={null} />;

  const addTo = async (key: string): Promise<void> => {
    setBusy(true);
    try {
      const res = await api.addTracks(key, tracks);
      toast.ok(res.added > 0 ? `加入 ${res.added} 首` : '这些歌已经在歌单里了');
      onDone();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '加入失败');
    } finally {
      setBusy(false);
    }
  };

  const createAndAdd = async (): Promise<void> => {
    setBusy(true);
    try {
      const res = await api.createPlaylist(newName.trim() || '新歌单', tracks);
      toast.ok(`已新建「${res.playlist.name}」`, `${tracks.length} 首`);
      setNewName('');
      onDone();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '新建失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={`把 ${tracks.length} 首加入歌单`}>
      <div className="space-y-3">
        <div className="flex gap-2">
          <Input
            className="flex-1"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void createAndAdd();
            }}
            placeholder="新歌单名"
            leading={<IconPlus size={14} />}
            aria-label="新歌单名"
          />
          <Button variant="primary" loading={busy} onClick={() => void createAndAdd()}>
            新建
          </Button>
        </div>

        {list.length > 0 ? (
          <div className="space-y-0.5 border-t pt-2 hairline">
            <div className="text-faint mb-1 px-1 text-[11.5px]">或加入已有歌单</div>
            {list.map((p) => (
              <button
                key={p.localKey}
                type="button"
                disabled={busy}
                onClick={() => void addTo(p.localKey)}
                className="glass-row flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left"
              >
                <span className="min-w-0 flex-1">
                  <span className="truncate-1 block text-[12.5px]">{p.name}</span>
                  <span className="text-faint text-[11px]">{p.trackCount ?? 0} 首</span>
                </span>
                <IconPlus size={14} />
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
