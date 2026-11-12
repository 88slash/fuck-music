import { useState, useMemo } from 'react';
import type { Playlist, Track } from '@fm/shared';
import { PLATFORMS, trackKey } from '@fm/shared';
import { Button, Modal, Tag, useToast, cx } from '../ui/base.tsx';
import { IconCheck, IconDownload, IconLibrary, IconPlay, IconPlus } from '../ui/icons.tsx';
import { TrackList, SelectionBar } from '../ui/TrackList.tsx';
import { usePlayer } from '../lib/player-context.tsx';
import { saveLocalPlaylist } from '../lib/local-library.ts';
import { InspectDialog } from './InspectDialog.tsx';

export interface CollectionDetailModalProps {
  collection: Playlist | null;
  kind?: 'album' | 'playlist' | 'artist';
  open: boolean;
  onClose: () => void;
  onDownloadTracks: (tracks: Track[], name?: string) => void;
  onAddToPlaylist?: (tracks: Track[]) => void;
  onSavedToLibrary?: () => void;
}

export function CollectionDetailModal({
  collection,
  kind = 'album',
  open,
  onClose,
  onDownloadTracks,
  onAddToPlaylist,
  onSavedToLibrary,
}: CollectionDetailModalProps): React.ReactElement | null {
  const { play } = usePlayer();
  const toast = useToast();

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [isSaved, setIsSaved] = useState(false);
  const [inspecting, setInspecting] = useState<Track | null>(null);

  const tracks = collection?.tracks ?? [];
  const meta = collection ? PLATFORMS[collection.platform] : null;

  const kindLabel = kind === 'album' ? '专辑' : kind === 'artist' ? '歌手热门' : '歌单';

  const selectedTracks = useMemo(
    () => tracks.filter((t) => selected.has(trackKey(t))),
    [tracks, selected],
  );

  if (!collection) return null;

  const handlePlayAll = (): void => {
    if (tracks.length > 0) {
      void play(tracks[0]!, tracks);
      toast.info(`开始播放「${collection.name}」`, `共 ${tracks.length} 首`);
    }
  };

  const handleSaveToLibrary = async (): Promise<void> => {
    if (saving || isSaved) return;
    setSaving(true);
    try {
      await saveLocalPlaylist(collection, {
        kind: 'url',
        detail: `${collection.platform}:${kind}:${collection.id}`,
      });
      setIsSaved(true);
      toast.ok(`已存入本地歌单库`, `可在「歌单」页面随时查看「${collection.name}」`);
      onSavedToLibrary?.();
    } catch (err) {
      toast.error('存入歌单库失败', err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDownload = (): void => {
    if (selectedTracks.length > 0) {
      onDownloadTracks(selectedTracks, `${collection.name} (已选 ${selectedTracks.length} 首)`);
    } else {
      onDownloadTracks(tracks, collection.name);
    }
  };

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={`${kindLabel}详情`}
        size="lg"
      >
        <div className="flex flex-col gap-4">
          {/* 头部信息卡片：封面 + 专辑名称 + 独立操作组 */}
          <div className="flex flex-col sm:flex-row items-start gap-3 sm:gap-4 p-3 rounded-[16px] bg-[var(--glass-bg)] border hairline">
            {collection.cover ? (
              <img
                src={collection.cover}
                alt={collection.name}
                referrerPolicy="no-referrer"
                className="size-18 sm:size-28 shrink-0 rounded-[12px] object-cover shadow-md"
              />
            ) : (
              <div
                className="flex size-18 sm:size-28 shrink-0 items-center justify-center rounded-[12px] text-white/80"
                style={{
                  background: meta
                    ? `linear-gradient(135deg, ${meta.color}, #1e1b4b)`
                    : 'linear-gradient(135deg, #4f46e5, #0f172a)',
                }}
              >
                <span className="text-[22px] sm:text-[28px] font-bold">{collection.name.slice(0, 1)}</span>
              </div>
            )}

            <div className="min-w-0 flex-1 flex flex-col justify-between self-stretch">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[17px] sm:text-[19px] font-bold text-normal tracking-tight line-clamp-1">
                    {collection.name}
                  </h2>
                  {meta ? <Tag color={meta.color}>{meta.name}</Tag> : null}
                  <span className="rounded-full bg-[var(--glass-bg-hover)] px-2 py-0.5 text-[11px] font-medium text-dim">
                    {kindLabel}
                  </span>
                </div>

                <p className="text-faint mt-1 text-[13px]">
                  {collection.creator ? <span>{collection.creator} · </span> : null}
                  <span className="font-semibold text-normal">{tracks.length}</span> 首歌曲
                </p>

                {collection.description ? (
                  <p className="text-faint mt-1.5 line-clamp-2 text-[11.5px] leading-relaxed opacity-80">
                    {collection.description}
                  </p>
                ) : null}
              </div>

              {/* 核心操作按钮：播放全部 / 导入到歌单 / 下载（完全独立） */}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  icon={<IconPlay size={14} />}
                  onClick={handlePlayAll}
                  disabled={tracks.length === 0}
                >
                  播放全部
                </Button>

                <Button
                  size="sm"
                  variant="glass"
                  icon={isSaved ? <IconCheck size={14} className="text-[var(--accent)]" /> : <IconLibrary size={14} />}
                  onClick={() => void handleSaveToLibrary()}
                  loading={saving}
                  disabled={isSaved}
                  title={isSaved ? '已保存到本地歌单库' : '保存该专辑到本地歌单，方便日后随时收听'}
                >
                  {isSaved ? '已存入歌单' : '导入到歌单'}
                </Button>

                <Button
                  size="sm"
                  variant="glass"
                  icon={<IconDownload size={14} />}
                  onClick={handleDownload}
                  disabled={tracks.length === 0}
                  title={selected.size > 0 ? `下载选中的 ${selected.size} 首` : '下载专辑全部歌曲'}
                >
                  {selected.size > 0 ? `下载已选 (${selected.size})` : '下载专辑'}
                </Button>
              </div>
            </div>
          </div>

          {/* 多选批量操作栏 */}
          {selected.size > 0 ? (
            <SelectionBar
              total={tracks.length}
              selected={selected.size}
              onSelectAll={() => setSelected(new Set(tracks.map((t) => trackKey(t))))}
              onClear={() => setSelected(new Set())}
              actions={
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<IconDownload size={13} />}
                    onClick={handleDownload}
                  >
                    下载选中的 {selected.size} 首
                  </Button>
                  {onAddToPlaylist ? (
                    <Button
                      size="sm"
                      icon={<IconPlus size={13} />}
                      onClick={() => onAddToPlaylist(selectedTracks)}
                    >
                      加入歌单
                    </Button>
                  ) : null}
                </div>
              }
            />
          ) : null}

          {/* 歌曲列表 */}
          <div className="min-h-0 flex-1">
            <TrackList
              tracks={tracks}
              selected={selected}
              onSelectedChange={setSelected}
              onDownload={(t) => onDownloadTracks([t], `${t.title} - ${collection.name}`)}
              onInspect={setInspecting}
              onAdd={onAddToPlaylist ? (t) => onAddToPlaylist([t]) : undefined}
              showIndex={true}
              showPlatform={false}
            />
          </div>
        </div>
      </Modal>

      {/* 音质详情诊断弹窗 */}
      <InspectDialog track={inspecting} onClose={() => setInspecting(null)} />
    </>
  );
}
