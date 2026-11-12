import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Playlist, PlaylistSummary, Quality, Track } from '@fm/shared';
import { PLATFORMS, QUALITY_ORDER, trackKey } from '@fm/shared';
import { api, ApiError } from '../lib/api.ts';
import { useApp } from '../lib/app-context.tsx';
import {
  Button,
  Card,
  Chip,
  ConfirmModal,
  Empty,
  ErrorNote,
  IconButton,
  Input,
  Loading,
  Modal,
  Select,
  SkeletonRows,
  Tag,
  Toggle,
  useToast,
  cx,
} from '../ui/base.tsx';
import {
  IconClose,
  IconDownload,
  IconEdit,
  IconExport,
  IconLibrary,
  IconPlay,
  IconRefresh,
  IconSearch,
  IconTrash,
} from '../ui/icons.tsx';
import { SelectionBar, TrackList } from '../ui/TrackList.tsx';
import { InspectDialog } from './InspectDialog.tsx';
import { usePlayer } from '../lib/player-context.tsx';
import { ensureDownloadDirOrPrompt } from '../lib/dir-handle.ts';
import { clientTaskManager } from '../lib/tasks.ts';
import { exportLocalPlaylist } from '../lib/local-library.ts';

/**
 * 歌单库。左边列表、右边详情的两栏布局。
 *
 * 「导入后一键下载全部」就落在这里：选中歌单 → 调下载参数 → 开始。
 */

type StoredSummary = PlaylistSummary & {
  savedAt: number;
  updatedAt: number;
  sourceKind: string;
  localKey: string;
};

export function LibraryView({
  refreshToken,
  onOpenDock,
}: {
  /** 外部导入完成后加一，触发列表刷新 */
  refreshToken: number;
  onOpenDock: () => void;
}): React.ReactElement {
  const { profiles, settings } = useApp();
  const { play } = usePlayer();
  const toast = useToast();

  const [list, setList] = useState<StoredSummary[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<Playlist | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [filter, setFilter] = useState('');
  const [trackQuery, setTrackQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [inspecting, setInspecting] = useState<Track | null>(null);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [mobileShowDetail, setMobileShowDetail] = useState(false);

  /* ---------------- 列表 ---------------- */

  const loadList = useCallback(async () => {
    setListLoading(true);
    try {
      const res = await api.listPlaylists();
      setList(res.playlists);
      // 首次进来自动选中最近更新的那个，少一次点击
      setActiveKey((prev) => prev ?? res.playlists[0]?.localKey ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError('UNKNOWN', String(err), 0));
    } finally {
      setListLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList, refreshToken]);

  /* ---------------- 详情 ---------------- */

  useEffect(() => {
    if (!activeKey) {
      setDetail(null);
      return;
    }
    let alive = true;
    setDetailLoading(true);
    setSelected(new Set());
    setTrackQuery('');

    void api
      .getPlaylist(activeKey)
      .then((p) => {
        if (alive) setDetail(p);
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof ApiError ? err : new ApiError('UNKNOWN', String(err), 0));
      })
      .finally(() => {
        if (alive) setDetailLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [activeKey]);

  const filteredList = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (p) => p.name.toLowerCase().includes(q) || (p.creator ?? '').toLowerCase().includes(q),
    );
  }, [list, filter]);

  const filteredTracks = useMemo(() => {
    if (!detail) return [];
    const q = trackQuery.trim().toLowerCase();
    if (!q) return detail.tracks;
    return detail.tracks.filter((t) => {
      const matchTitle = t.title.toLowerCase().includes(q);
      const matchArtist = t.artists.some((a) => a.toLowerCase().includes(q));
      const matchAlbum = Boolean(t.album && t.album.toLowerCase().includes(q));
      return matchTitle || matchArtist || matchAlbum;
    });
  }, [detail, trackQuery]);

  const selectedTracks = useMemo(
    () => filteredTracks.filter((t) => selected.has(trackKey(t))),
    [filteredTracks, selected],
  );

  const [deleteTarget, setDeleteTarget] = useState<{ key: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [renameTarget, setRenameTarget] = useState<{ key: string; name: string } | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);

  /* ---------------- 操作 ---------------- */

  const openRename = (key: string, currentName: string): void => {
    setRenameTarget({ key, name: currentName });
    setRenameValue(currentName);
  };

  const confirmRename = async (e?: React.FormEvent): Promise<void> => {
    e?.preventDefault();
    if (!renameTarget) return;
    const newName = renameValue.trim();
    if (!newName) {
      toast.error('歌单名称不能为空');
      return;
    }
    setRenaming(true);
    try {
      await api.renamePlaylist(renameTarget.key, newName);
      toast.ok('歌单已重命名', newName);
      if (activeKey === renameTarget.key) {
        setDetail((prev) => (prev ? { ...prev, name: newName } : prev));
      }
      setRenameTarget(null);
      await loadList();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '重命名失败');
    } finally {
      setRenaming(false);
    }
  };

  const confirmDelete = async (): Promise<void> => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deletePlaylist(deleteTarget.key);
      toast.ok('已删除歌单');
      if (activeKey === deleteTarget.key) setActiveKey(null);
      setDeleteTarget(null);
      await loadList();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '删除失败');
    } finally {
      setDeleting(false);
    }
  };

  const doRefresh = async (key: string): Promise<void> => {
    setWorking(true);
    try {
      const res = await api.refreshPlaylist(key);
      setDetail(res.playlist);
      toast.ok(
        '已回源刷新',
        res.added > 0 ? `新增 ${res.added} 首` : res.added < 0 ? `少了 ${-res.added} 首` : '内容没有变化',
      );
      await loadList();
    } catch (err) {
      const e = err instanceof ApiError ? err : null;
      toast.error(e?.message ?? '刷新失败', e?.hint);
    } finally {
      setWorking(false);
    }
  };

  const doRemoveTracks = async (): Promise<void> => {
    if (!activeKey || !selectedTracks.length) return;
    try {
      const updated = await api.removeTracks(activeKey, selectedTracks.map((t) => trackKey(t)));
      setDetail(updated);
      setSelected(new Set());
      toast.ok(`从歌单里移除 ${selectedTracks.length} 首`);
      await loadList();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '移除失败');
    }
  };

  /* ---------------- 渲染 ---------------- */

  return (
    <div className="flex h-full min-h-0 gap-3">
      {/* 左：歌单列表 */}
      <div className={cx('flex flex-col gap-2 shrink-0', mobileShowDetail ? 'hidden md:flex md:w-60' : 'w-full md:w-60')}>
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="筛选歌单"
          leading={<IconSearch size={14} />}
          aria-label="筛选歌单"
        />
        <div className="min-h-0 flex-1 overflow-y-auto">
          {listLoading ? (
            <SkeletonRows rows={5} />
          ) : filteredList.length === 0 ? (
            <div className="text-faint px-2 py-8 text-center text-[12px] leading-relaxed">
              {list.length === 0 ? '还没有歌单。去「导入」页粘贴一个链接。' : '没有匹配的歌单'}
            </div>
          ) : (
            <div className="space-y-0.5">
              {filteredList.map((p) => {
                const meta = PLATFORMS[p.platform];
                const active = activeKey === p.localKey;
                const itemCover = p.cover || (active && detail?.cover ? detail.cover : undefined);
                return (
                  <button
                    key={p.localKey}
                    type="button"
                    onClick={() => {
                      setActiveKey(p.localKey);
                      setMobileShowDetail(true);
                    }}
                    className={cx(
                      'glass-row group flex w-full items-center gap-2.5 rounded-[10px] px-2 py-2 text-left',
                      active && 'selected-mark',
                    )}
                    style={active ? { background: 'var(--glass-bg)' } : undefined}
                  >
                    {itemCover ? (
                      <img
                        src={itemCover}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="size-8 shrink-0 rounded-[7px] object-cover"
                      />
                    ) : (
                      <span
                        className="flex size-8 shrink-0 items-center justify-center rounded-[7px] text-[11px] font-semibold"
                        style={{
                          background: `color-mix(in srgb, ${meta.color} 18%, transparent)`,
                          color: `color-mix(in srgb, ${meta.color} 70%, white)`,
                        }}
                      >
                        {p.name.slice(0, 1)}
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="truncate-1 block text-[12.5px]">{p.name}</span>
                      <span className="text-faint mt-0.5 flex items-center gap-1.5 text-[11px]">
                        <Tag color={meta.color}>{meta.short}</Tag>
                        {p.trackCount ?? 0} 首
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 右：详情 */}
      <div className={cx('min-w-0 flex-1 flex-col', !mobileShowDetail ? 'hidden md:flex' : 'flex w-full')}>
        {error ? (
          <div className="pb-3">
            <ErrorNote error={error} onDismiss={() => setError(null)} />
          </div>
        ) : null}

        {!activeKey ? (
          <Empty
            icon={<IconLibrary size={30} />}
            title="选一个歌单"
            hint="左边点开任意歌单，就能勾选曲目、一键下载全部，或者导出成 M3U / CSV。"
          />
        ) : detailLoading ? (
          <Loading label="读取歌单" />
        ) : !detail ? (
          <Empty title="读不到这个歌单" />
        ) : (
          <>
            {/* 移动端返回歌单列表按钮 */}
            <div className="md:hidden pb-2.5">
              <button
                type="button"
                onClick={() => setMobileShowDetail(false)}
                className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--accent)] hover:opacity-80 active:scale-95 transition-all"
              >
                <span>← 返回歌单列表</span>
              </button>
            </div>

            {/* 头部 */}
            <Card className="mb-3 shrink-0">
              <div className="flex flex-wrap items-start gap-3">
                {detail.cover ? (
                  <img
                    src={detail.cover}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="size-16 shrink-0 rounded-[11px] object-cover shadow-sm"
                  />
                ) : null}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h2 className="truncate-1 text-[15px] font-semibold">{detail.name}</h2>
                    <IconButton
                      size="sm"
                      label="重命名歌单"
                      className="opacity-60 hover:opacity-100 transition-opacity"
                      onClick={() => openRename(activeKey, detail.name)}
                    >
                      <IconEdit size={13} />
                    </IconButton>
                    <Tag color={PLATFORMS[detail.platform].color}>{PLATFORMS[detail.platform].name}</Tag>
                  </div>
                  <div className="text-faint mt-1 text-[11.5px]">
                    {detail.tracks.length} 首
                    {detail.creator ? ` · ${detail.creator}` : ''}
                    {detail.tracks.filter((t) => t.vip).length
                      ? ` · ${detail.tracks.filter((t) => t.vip).length} 首需会员`
                      : ''}
                    {detail.tracks.filter((t) => t.unavailable).length
                      ? ` · ${detail.tracks.filter((t) => t.unavailable).length} 首无版权`
                      : ''}
                  </div>
                  {detail.description ? (
                    <p className="text-faint mt-1.5 line-clamp-2 text-[11.5px] leading-relaxed">
                      {detail.description}
                    </p>
                  ) : null}
                </div>

                <div className="flex w-full sm:w-auto flex-wrap items-center gap-1.5">
                  <Button
                    icon={<IconPlay size={14} />}
                    onClick={() => {
                      const toPlay = filteredTracks.length > 0 ? filteredTracks : detail.tracks;
                      if (toPlay.length > 0) void play(toPlay[0]!, toPlay);
                    }}
                  >
                    {trackQuery.trim() ? `播放筛选 (${filteredTracks.length})` : '播放全部'}
                  </Button>
                  <Button
                    variant="primary"
                    icon={<IconDownload size={14} />}
                    onClick={() => setDownloadOpen(true)}
                  >
                    下载全部
                  </Button>
                  <IconButton
                    label="重命名歌单"
                    onClick={() => openRename(activeKey, detail.name)}
                  >
                    <IconEdit size={15} />
                  </IconButton>
                  <IconButton
                    label="回源刷新"
                    loading={working}
                    disabled={detail.platform === 'local'}
                    onClick={() => void doRefresh(activeKey)}
                  >
                    <IconRefresh size={15} />
                  </IconButton>
                  <ExportMenu playlist={detail} />
                  <IconButton
                    label="删除歌单"
                    onClick={() => setDeleteTarget({ key: activeKey, name: detail.name })}
                  >
                    <IconTrash size={15} />
                  </IconButton>
                </div>
              </div>
            </Card>

            {/* 固定的批量操作栏：不随长列表滚动，保证选择任意位置曲目时始终可见 */}
            <div className="shrink-0">
              <SelectionBar
                total={filteredTracks.length}
                selected={selectedTracks.length}
                onSelectAll={() => {
                  const next = new Set(selected);
                  for (const t of filteredTracks) {
                    next.add(trackKey(t));
                  }
                  setSelected(next);
                }}
                onClear={() => {
                  if (trackQuery.trim()) {
                    const filterKeys = new Set(filteredTracks.map((t) => trackKey(t)));
                    setSelected(new Set([...selected].filter((k) => !filterKeys.has(k))));
                  } else {
                    setSelected(new Set());
                  }
                }}
                actions={
                  <>
                    <Button
                      size="sm"
                      icon={<IconPlay size={13} />}
                      onClick={() => {
                        const target = selectedTracks.length > 0 ? selectedTracks : filteredTracks;
                        if (target.length > 0) void play(target[0]!, target);
                      }}
                    >
                      {selectedTracks.length > 0 ? `播放选中 (${selectedTracks.length})` : '播放全部'}
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<IconDownload size={13} />}
                      onClick={() => setDownloadOpen(true)}
                    >
                      下载选中
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => void doRemoveTracks()}>
                      从歌单移除
                    </Button>
                  </>
                }
                trailing={
                  detail.tracks.length > 0 ? (
                    <div className="flex items-center gap-2">
                      {trackQuery.trim() ? (
                        <span className="text-faint text-[11.5px] whitespace-nowrap hidden sm:inline">
                          找到 {filteredTracks.length} / {detail.tracks.length} 首
                        </span>
                      ) : null}
                      <Input
                        sizeVariant="sm"
                        value={trackQuery}
                        onChange={(e) => setTrackQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            setTrackQuery('');
                          }
                        }}
                        placeholder="搜索歌名 / 歌手"
                        leading={<IconSearch size={13} />}
                        trailing={
                          trackQuery ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setTrackQuery('');
                              }}
                              className="text-faint hover:text-white transition-colors cursor-pointer"
                              title="清空"
                              aria-label="清空搜索"
                            >
                              <IconClose size={12} />
                            </button>
                          ) : null
                        }
                        className="w-36 sm:w-52 transition-all sm:focus-within:w-60"
                        aria-label="搜索歌单内歌曲"
                      />
                    </div>
                  ) : null
                }
              />
            </div>

            {/* 曲目可滚动列表 */}
            <div className="min-h-0 flex-1 overflow-y-auto">
              <TrackList
                tracks={filteredTracks}
                selected={selected}
                onSelectedChange={setSelected}
                onInspect={setInspecting}
                showPlatform={detail.platform === 'local'}
                emptyState={
                  trackQuery.trim() ? (
                    <div className="text-faint px-4 py-16 text-center text-[12.5px]">
                      <p>未找到关于「{trackQuery.trim()}」的歌曲</p>
                      <button
                        type="button"
                        onClick={() => setTrackQuery('')}
                        className="mt-2 text-[var(--accent)] hover:underline inline-block cursor-pointer"
                      >
                        清空搜索条件
                      </button>
                    </div>
                  ) : undefined
                }
              />
            </div>
          </>
        )}
      </div>

      {/* 下载参数确认 */}
      {detail && activeKey ? (
        <DownloadDialog
          open={downloadOpen}
          onClose={() => setDownloadOpen(false)}
          playlist={detail}
          localKey={activeKey}
          selectedKeys={selected.size ? [...selected] : null}
          profiles={profiles}
          defaultQuality={settings?.preferredQuality ?? '320k'}
          defaultConvertId={settings?.autoConvertProfileId ?? null}
          onStarted={() => {
            setDownloadOpen(false);
            onOpenDock();
          }}
        />
      ) : null}

      <InspectDialog track={inspecting} onClose={() => setInspecting(null)} />

      {/* 删除歌单确认弹窗 */}
      <ConfirmModal
        open={Boolean(deleteTarget)}
        danger
        title="删除歌单"
        confirmText="确认删除"
        loading={deleting}
        message={
          deleteTarget ? (
            <div className="space-y-2">
              <p>
                确定要从本地歌单库移除歌单「<span className="font-semibold text-white">{deleteTarget.name}</span>」吗？
              </p>
              <p className="text-[12px] opacity-75">
                提示：只是从本地歌单库移除，已经下载的本地音频文件不受影响。
              </p>
            </div>
          ) : null
        }
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        onConfirm={confirmDelete}
      />

      {/* 重命名歌单弹窗 */}
      {renameTarget ? (
        <Modal
          open={Boolean(renameTarget)}
          title="重命名歌单"
          onClose={() => {
            if (!renaming) setRenameTarget(null);
          }}
          footer={
            <div className="flex w-full justify-end gap-2">
              <Button
                variant="ghost"
                onClick={() => setRenameTarget(null)}
                disabled={renaming}
              >
                取消
              </Button>
              <Button
                variant="primary"
                loading={renaming}
                disabled={!renameValue.trim() || renameValue.trim() === renameTarget.name}
                onClick={() => void confirmRename()}
              >
                保存
              </Button>
            </div>
          }
        >
          <form onSubmit={(e) => void confirmRename(e)} className="space-y-3">
            <div>
              <label className="text-dim mb-1.5 block text-[12px] font-medium">歌单名称</label>
              <Input
                autoFocus
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                placeholder="请输入新的歌单名称"
                disabled={renaming}
                className="w-full"
              />
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 导出
 * ------------------------------------------------------------------ */

function ExportMenu({ playlist }: { playlist: Playlist | null }): React.ReactElement {
  const [open, setOpen] = useState(false);

  const formats: { id: 'json' | 'csv' | 'm3u' | 'txt'; label: string; hint: string }[] = [
    { id: 'm3u', label: 'M3U 播放列表', hint: '车机、Foobar、VLC 都认' },
    { id: 'csv', label: 'CSV 表格', hint: 'Excel 直接打开，带 BOM 不乱码' },
    { id: 'json', label: 'JSON', hint: '完整数据，可以再导回来' },
    { id: 'txt', label: '纯文本', hint: '每行「歌手 - 歌名」' },
  ];

  const handleExport = (fId: 'json' | 'csv' | 'm3u' | 'txt') => {
    if (!playlist) return;
    const { blob, filename } = exportLocalPlaylist(playlist, fId);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setOpen(false);
  };

  return (
    <>
      <IconButton label="导出" onClick={() => setOpen(true)}>
        <IconExport size={15} />
      </IconButton>
      <Modal open={open} onClose={() => setOpen(false)} title="导出歌单">
        <div className="space-y-1.5">
          {formats.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => handleExport(f.id)}
              className="glass-row flex w-full items-center justify-between gap-3 rounded-[11px] px-3 py-2.5 text-left transition-colors cursor-pointer hover:bg-[var(--glass-bg-hover)]"
            >
              <span>
                <span className="block text-[13px]">{f.label}</span>
                <span className="text-faint text-[11.5px]">{f.hint}</span>
              </span>
              <IconExport size={15} />
            </button>
          ))}
        </div>
      </Modal>
    </>
  );
}

/* ------------------------------------------------------------------ *
 * 下载参数
 * ------------------------------------------------------------------ */

function DownloadDialog({
  open,
  onClose,
  playlist,
  localKey,
  selectedKeys,
  profiles,
  defaultQuality,
  defaultConvertId,
  onStarted,
}: {
  open: boolean;
  onClose: () => void;
  playlist: Playlist;
  localKey: string;
  selectedKeys: string[] | null;
  profiles: { id: string; name: string }[];
  defaultQuality: Quality;
  defaultConvertId: string | null;
  onStarted: () => void;
}): React.ReactElement {
  const toast = useToast();
  const [quality, setQuality] = useState<Quality>(defaultQuality);
  const [crossPlatform, setCrossPlatform] = useState(true);
  const [skipUnavailable, setSkipUnavailable] = useState(true);
  const [convertId, setConvertId] = useState<string>(defaultConvertId ?? '');
  const [busy, setBusy] = useState(false);

  const targetCount = selectedKeys
    ? selectedKeys.length
    : skipUnavailable
      ? playlist.tracks.filter((t) => !t.unavailable).length
      : playlist.tracks.length;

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

    const tracksToDownload = selectedKeys
      ? playlist.tracks.filter((t) => selectedKeys.includes(trackKey(t)) || selectedKeys.includes(t.id))
      : skipUnavailable
        ? playlist.tracks.filter((t) => !t.unavailable)
        : playlist.tracks;

    toast.ok(`已加入下载任务 (${tracksToDownload.length} 首)`, '正在下载并保存到本地电脑，可在任务面板查看进度');

    void clientTaskManager
      .startDownloadTasks(tracksToDownload, {
        quality,
        playlistName: playlist.name,
        dirHandle: dirRes.handle,
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={selectedKeys ? `下载选中的 ${selectedKeys.length} 首` : `下载「${playlist.name}」`}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" loading={busy} disabled={targetCount === 0} onClick={() => void start()}>
            开始下载 {targetCount} 首
          </Button>
        </>
      }
    >
      <div className="space-y-1">
        <div className="mb-3">
          <div className="text-faint mb-2 text-[11.5px]">首选音质</div>
          <div className="flex flex-wrap gap-1.5">
            {QUALITY_ORDER.map((q) => (
              <Chip key={q} active={quality === q} onClick={() => setQuality(q)}>
                {q === 'flac' ? '无损' : q === 'hires' ? 'Hi-Res' : q}
              </Chip>
            ))}
          </div>
          <p className="text-faint mt-1.5 text-[11px] leading-relaxed">
            拿不到这个档位会自动往下降，不会因为选高了就直接失败。
          </p>
        </div>

        <Toggle
          checked={crossPlatform}
          onChange={setCrossPlatform}
          label="允许跨平台找音源"
          hint="本平台拿不到时，去别的平台搜同一首歌。按标题、歌手、时长打分，分数不够不会下。"
        />
        <Toggle
          checked={skipUnavailable}
          onChange={setSkipUnavailable}
          label="跳过标记为无版权的曲目"
          hint="这些歌在原平台已下架。关掉的话会尝试跨平台匹配，但成功率低。"
        />

        <div className="border-t pt-3 hairline">
          <div className="text-faint mb-2 text-[11.5px]">下载完自动转码</div>
          <Select
            value={convertId}
            onChange={setConvertId}
            ariaLabel="自动转码预设"
            options={[
              { value: '', label: '不转码，保留原始格式' },
              ...profiles.map((p) => ({ value: p.id, label: p.name })),
            ]}
          />
          <p className="text-faint mt-1.5 text-[11px] leading-relaxed">
            选了预设的话，每首下完会自动排一个转码任务，转好的放在转码输出目录。
          </p>
        </div>
      </div>
    </Modal>
  );
}
