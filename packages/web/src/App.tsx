import { useCallback, useEffect, useState } from 'react';
import type { PlaylistSummary, Track } from '@fm/shared';
import { api, ApiError } from './lib/api.ts';
import { useApp } from './lib/app-context.tsx';
import { summarize, useTaskStream } from './lib/tasks.ts';
import { Button, Dot, IconButton, Input, Modal, Tag, useToast, cx } from './ui/base.tsx';
import {
  IconConvert,
  IconImport,
  IconLibrary,
  IconMoon,
  IconPlus,
  IconSearch,
  IconSettings,
  IconSun,
} from './ui/icons.tsx';
import { SearchView } from './views/SearchView.tsx';
import { ImportView } from './views/ImportView.tsx';
import { LibraryView } from './views/LibraryView.tsx';
import { ConvertView } from './views/ConvertView.tsx';
import { SettingsView } from './views/SettingsView.tsx';
import { TaskDock } from './views/TaskDock.tsx';

/**
 * 应用外壳。
 *
 * 布局只有三层：顶部一行导航、中间内容、底部任务条。
 * 没有侧边栏、没有多级菜单 —— 五个页面用一排文字标签就够，
 * 多加一层导航只会让「搜歌、导入、下载」这条主路径变长。
 */

type Tab = 'search' | 'import' | 'library' | 'convert' | 'settings';

const TABS: { id: Tab; label: string; icon: React.ReactElement }[] = [
  { id: 'search', label: '搜索', icon: <IconSearch size={15} /> },
  { id: 'import', label: '导入', icon: <IconImport size={15} /> },
  { id: 'library', label: '歌单', icon: <IconLibrary size={15} /> },
  { id: 'convert', label: '转换', icon: <IconConvert size={15} /> },
  { id: 'settings', label: '设置', icon: <IconSettings size={15} /> },
];

export function App(): React.ReactElement {
  const { theme, setTheme, health, settings } = useApp();
  const toast = useToast();
  const taskState = useTaskStream();

  const [tab, setTab] = useState<Tab>('search');
  const [dockOpen, setDockOpen] = useState(false);
  const [libraryToken, setLibraryToken] = useState(0);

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
        setTab('search');
        return;
      }
      if (typing) return;

      // 数字键 1-5 切页面
      const idx = Number(e.key);
      if (idx >= 1 && idx <= TABS.length) {
        setTab(TABS[idx - 1]!.id);
        return;
      }
      if (e.key === '`') setDockOpen((v) => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /* ---------------- 下载入口 ---------------- */

  const requestDownload = useCallback(
    (tracks: Track[], name?: string, playlistName?: string) => {
      if (!tracks.length) {
        toast.error('没有选中任何歌曲');
        return;
      }
      // 单首直接下，不弹窗打断；多首才确认一下参数
      if (tracks.length === 1) {
        void api
          .download({
            tracks,
            ...(name ? { name } : {}),
            ...(playlistName ? { playlistName } : {}),
          })
          .then(() => {
            toast.ok('已加入下载队列', tracks[0]!.title);
            setDockOpen(true);
          })
          .catch((err: unknown) => {
            const e = err instanceof ApiError ? err : null;
            toast.error(e?.message ?? '加入队列失败', e?.hint);
          });
        return;
      }
      setPendingDownload({ tracks, ...(name ? { name } : {}), ...(playlistName ? { playlistName } : {}) });
    },
    [toast],
  );

  /* ---------------- 渲染 ---------------- */

  return (
    <div className="relative flex h-full flex-col">
      {/* 背景光斑：玻璃效果的前提 */}
      <div className="aurora" aria-hidden="true">
        <i />
      </div>

      {/*
        整体限宽并居中。
        超宽屏上不限宽的话，一行「歌名 …… 时长」会横跨两千多像素，
        眼睛得来回扫。1600 是列表读起来还舒服的上限。
      */}
      {/* 顶栏 */}
      <header className="relative z-10 mx-auto flex w-full max-w-[1600px] shrink-0 items-center gap-3 px-4 pt-3 pb-2">
        <div className="flex items-center gap-2">
          <span
            className="flex size-7 items-center justify-center rounded-[9px] text-[13px] font-bold"
            style={{ background: 'var(--accent)', color: 'white' }}
          >
            ♪
          </span>
          <span className="hidden text-[13.5px] font-semibold tracking-tight sm:block">fuck-music</span>
        </div>

        <nav className="glass ml-1 flex items-center gap-0.5 rounded-[13px] p-1" aria-label="主导航">
          {TABS.map((t, i) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              title={`${t.label}（快捷键 ${i + 1}）`}
              className={cx(
                'flex h-7 items-center gap-1.5 rounded-[9px] px-2.5 text-[12.5px] font-medium transition-all duration-150',
                tab === t.id ? '' : 'text-dim hover:[color:var(--text-primary)]',
              )}
              style={
                tab === t.id
                  ? { background: 'var(--accent-soft)', color: 'var(--accent)' }
                  : undefined
              }
            >
              {t.icon}
              <span className="hidden sm:block">{t.label}</span>
            </button>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          {/* 环境警告：只在真的缺东西时出现 */}
          {health && !health.ffmpeg.available ? (
            <button type="button" onClick={() => setTab('settings')}>
              <Tag color="var(--warn)" title="转码功能需要 ffmpeg">
                缺 ffmpeg
              </Tag>
            </button>
          ) : null}

          {settings?.proxy ? <Tag title={`走代理 ${settings.proxy}`}>代理</Tag> : null}

          {/* 有任务在跑时顶栏也给个入口，不用去底部找 */}
          {summary.hasActivity ? (
            <button
              type="button"
              onClick={() => setDockOpen(true)}
              className="glass flex h-7 items-center gap-1.5 rounded-[9px] px-2.5 text-[12px]"
            >
              <Dot color="var(--accent)" pulse />
              <span className="tnum">{summary.percent}%</span>
            </button>
          ) : null}

          <IconButton
            size="sm"
            label={theme === 'light' ? '切换到深色' : '切换到浅色'}
            onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
          >
            {theme === 'light' ? <IconMoon size={15} /> : <IconSun size={15} />}
          </IconButton>
        </div>
      </header>

      {/* 内容 */}
      <main className="relative z-10 mx-auto min-h-0 w-full max-w-[1600px] flex-1 px-4 pb-2">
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
        ) : (
          <SettingsView />
        )}
      </main>

      {/* 任务条 */}
      <div className="relative z-10 mx-auto w-full max-w-[1600px] px-4 pb-3">
        <TaskDock state={taskState} expanded={dockOpen} onToggle={setDockOpen} />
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
    setBusy(true);
    try {
      const res = await api.download({
        tracks: request.tracks,
        ...(request.name ? { name: request.name } : {}),
        ...(request.playlistName ? { playlistName: request.playlistName } : {}),
        quality,
        crossPlatform,
        autoConvertProfileId: convertId || null,
      });
      toast.ok('已加入下载队列', `${res.total} 首，进度看底部任务条`);
      onStarted();
    } catch (err) {
      const e = err instanceof ApiError ? err : null;
      toast.error(e?.message ?? '加入队列失败', e?.hint);
    } finally {
      setBusy(false);
    }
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
            className="glass h-9 w-full cursor-pointer rounded-[11px] px-3 text-[13px] outline-none"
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
