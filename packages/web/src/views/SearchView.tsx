import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Album, Artist, PlatformId, PlaylistSummary, SearchResult, SearchType, Track } from '@fm/shared';
import { AUDIO_SUPPORT_LABEL, PLATFORMS, SEARCH_TYPE_LABEL, formatDuration, trackKey } from '@fm/shared';
import { api, ApiError } from '../lib/api.ts';
import { useApp } from '../lib/app-context.tsx';
import {
  Button,
  Chip,
  Empty,
  ErrorNote,
  Input,
  SkeletonRows,
  Tag,
  useToast,
  cx,
} from '../ui/base.tsx';
import { IconClose, IconDownload, IconPlay, IconSearch } from '../ui/icons.tsx';
import { SelectionBar, TrackList } from '../ui/TrackList.tsx';
import { InspectDialog } from './InspectDialog.tsx';
import { CollectionDetailModal } from './CollectionDetailModal.tsx';
import { usePlayer } from '../lib/player-context.tsx';

/**
 * 搜索页。
 *
 * 布局刻意做成「搜索框 + 一排 chip + 一个列表」三件套：
 * 平台和类型都是 chip，切换即重搜，不需要下拉菜单和确认按钮。
 */

const PAGE_SIZE = 30;

export function SearchView({
  onDownloadTracks,
  onAddToPlaylist,
}: {
  onDownloadTracks: (tracks: Track[], name?: string) => void;
  onAddToPlaylist: (tracks: Track[]) => void;
}): React.ReactElement {
  const { platformOrder, platforms, setAccent, health } = useApp();
  const { play } = usePlayer();
  const toast = useToast();

  const [keyword, setKeyword] = useState('');
  const [platform, setPlatform] = useState<PlatformId>('netease');
  const [type, setType] = useState<SearchType>('track');
  const [page, setPage] = useState(1);

  const [result, setResult] = useState<SearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [inspecting, setInspecting] = useState<Track | null>(null);

  // 专辑/歌单/歌手详情弹窗状态
  const [activeCollection, setActiveCollection] = useState<import('@fm/shared').Playlist | null>(null);
  const [activeCollectionKind, setActiveCollectionKind] = useState<'playlist' | 'album' | 'artist'>('album');

  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const searchedRef = useRef(false);

  const meta = platforms.find((p) => p.id === platform) ?? PLATFORMS[platform];

  /* 强调色跟随平台，整个界面的高光会跟着变 */
  useEffect(() => {
    setAccent(meta.color);
  }, [meta.color, setAccent]);

  /* 平台换了之后当前搜索类型可能不被支持，自动落回单曲 */
  useEffect(() => {
    if (!meta.searchTypes.includes(type) && meta.searchTypes[0]) {
      setType(meta.searchTypes[0]);
    }
  }, [meta, type]);

  /* 进页面自动聚焦，直接开打 */
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const runSearch = useCallback(
    async (kw: string, p: PlatformId, t: SearchType, pageNum: number) => {
      const trimmed = kw.trim();
      if (!trimmed) {
        setResult(null);
        setError(null);
        return;
      }

      // 打字很快时前一个请求还在飞，直接取消，避免旧结果覆盖新结果
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      setLoading(true);
      setError(null);
      searchedRef.current = true;

      try {
        const res = await api.search(
          { keyword: trimmed, platform: p, type: t, page: pageNum, pageSize: PAGE_SIZE },
          ctrl.signal,
        );
        setResult(res);
        setSelected(new Set());
      } catch (err) {
        if ((err as Error).name === 'AbortError') return;
        setResult(null);
        setError(err instanceof ApiError ? err : new ApiError('UNKNOWN', String(err), 0));
      } finally {
        if (abortRef.current === ctrl) setLoading(false);
      }
    },
    [],
  );

  /* 平台或类型变化时立刻重搜（已经搜过一次的话） */
  useEffect(() => {
    if (!searchedRef.current || !keyword.trim()) return;
    setPage(1);
    void runSearch(keyword, platform, type, 1);
    // keyword 变化不触发：那个走回车提交，避免边打字边发请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [platform, type]);

  const submit = (): void => {
    setPage(1);
    void runSearch(keyword, platform, type, 1);
  };

  const goPage = (next: number): void => {
    setPage(next);
    void runSearch(keyword, platform, type, next);
    document.getElementById('search-results')?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  /* ---------------- 选择与批量操作 ---------------- */

  const tracks = result?.tracks ?? [];
  const selectedTracks = useMemo(
    () => tracks.filter((t) => selected.has(trackKey(t))),
    [tracks, selected],
  );

  const downloadSelected = (): void => {
    if (!selectedTracks.length) return;
    onDownloadTracks(selectedTracks, `搜索「${keyword.trim()}」${selectedTracks.length} 首`);
    setSelected(new Set());
  };

  /* ---------------- 打开歌单 / 专辑 / 歌手 ---------------- */

  const [expanding, setExpanding] = useState<string | null>(null);

  const openCollection = async (
    kind: 'playlist' | 'album' | 'artist',
    id: string,
    name: string,
  ): Promise<void> => {
    setExpanding(id);
    try {
      // 纯查看模式：save = false，不直接存库，也不直接弹出全量下载
      const res = await api.importRef({ platform, type: kind, id }, false);
      if (!res.playlist.tracks.length) {
        toast.error('这里面没有取到歌曲');
        return;
      }
      setActiveCollection(res.playlist);
      setActiveCollectionKind(kind);
    } catch (err) {
      const e = err instanceof ApiError ? err : null;
      toast.error(e?.message ?? '打不开', e?.hint);
    } finally {
      setExpanding(null);
    }
  };

  const hasSearched = Boolean(searchedRef.current || loading || result !== null || error !== null);

  const resetToCenter = useCallback(() => {
    abortRef.current?.abort();
    searchedRef.current = false;
    setKeyword('');
    setResult(null);
    setError(null);
    setSelected(new Set());
    inputRef.current?.focus();
  }, []);

  /* ---------------- 渲染 ---------------- */

  return (
    <div className="relative flex h-full min-h-0 flex-col transition-all duration-300 ease-spring">
      {!hasSearched ? (
        /* ---------------- 状态 1: 未搜索时的居中 Hero 态 ---------------- */
        <div className="flex flex-1 flex-col items-center justify-center pb-16 px-4 animate-scale-fade">
          <div className="w-full max-w-2xl space-y-6">
            {/* Hero 标题与说明 */}
            <div className="text-center space-y-2 select-none">
              <h1 className="text-[26px] sm:text-[38px] font-black tracking-tight bg-gradient-to-r from-[var(--text-primary)] via-[var(--accent)] to-[var(--text-primary)] bg-clip-text text-transparent">
                想听什么？
              </h1>
              <p className="text-faint text-[13.5px]">
                输入歌名、歌手或专辑，按回车全网检索并直接解析下载
              </p>
            </div>

            {/* 居中超大搜索框 */}
            <Input
              ref={inputRef}
              sizeVariant="xl"
              glow={true}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
                if (e.key === 'Escape') resetToCenter();
              }}
              placeholder={`在 ${meta.name} 搜索歌名、歌手、专辑…`}
              leading={<IconSearch size={22} className="text-accent" />}
              trailing={
                <div className="flex items-center gap-1.5">
                  {keyword ? (
                    <button
                      type="button"
                      onClick={resetToCenter}
                      title="清空并重置（Esc）"
                      className="flex size-7 items-center justify-center rounded-full text-dim hover:text-normal hover:bg-[var(--glass-bg-hover)] transition-all cursor-pointer"
                    >
                      <IconClose size={14} />
                    </button>
                  ) : null}
                  <Button
                    size="md"
                    variant="primary"
                    onClick={submit}
                    loading={loading}
                    className="rounded-full px-5 font-semibold shadow-sm"
                  >
                    搜索
                  </Button>
                </div>
              }
              aria-label="搜索"
            />

            {/* 居中平台切换 */}
            <div className="flex flex-wrap justify-center gap-2">
              {platformOrder.map((id) => {
                const m = platforms.find((p) => p.id === id) ?? PLATFORMS[id];
                if (!m.canSearch) return null;
                const needsSetup =
                  (id === 'spotify' && !health?.spotify.configured) ||
                  (id === 'youtube' && !health?.ytDlp.available);
                return (
                  <Chip
                    key={id}
                    active={platform === id}
                    accent={m.color}
                    onClick={() => setPlatform(id)}
                    title={`${m.name} · ${AUDIO_SUPPORT_LABEL[m.audioSupport]}${needsSetup ? '（需要先在设置里配置）' : ''}\n${m.note ?? ''}`}
                  >
                    {m.short}
                    {needsSetup ? <span className="opacity-50">·</span> : null}
                  </Chip>
                );
              })}
            </div>

            {/* 居中类型切换 + 平台能力提示 */}
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-0.5">
              <div className="flex gap-1.5">
                {meta.searchTypes.map((t) => (
                  <Chip key={t} active={type === t} onClick={() => setType(t)}>
                    {SEARCH_TYPE_LABEL[t]}
                  </Chip>
                ))}
              </div>
              <Tag
                color={
                  meta.audioSupport === 'builtin'
                    ? 'var(--ok)'
                    : meta.audioSupport === 'cookie'
                      ? 'var(--warn)'
                      : 'var(--text-tertiary)'
                }
                title={meta.note}
              >
                {AUDIO_SUPPORT_LABEL[meta.audioSupport]}
              </Tag>
            </div>

            {meta.audioSupport !== 'builtin' ? (
              <p className="text-faint text-center text-[11.5px] leading-relaxed">{meta.note}</p>
            ) : null}
          </div>
        </div>
      ) : (
        /* ---------------- 状态 2: 搜索后的顶部紧凑态 ---------------- */
        <div className="shrink-0 space-y-3 pb-3 pt-0.5 animate-fade-in">
          <Input
            ref={inputRef}
            sizeVariant="lg"
            glow={true}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit();
              if (e.key === 'Escape') resetToCenter();
            }}
            placeholder={`在${meta.name}搜索歌名、歌手、专辑…`}
            leading={<IconSearch size={18} className="text-accent" />}
            trailing={
              <div className="flex items-center gap-1.5">
                {keyword ? (
                  <button
                    type="button"
                    onClick={resetToCenter}
                    title="返回居中（Esc）"
                    className="flex size-7 items-center justify-center rounded-full text-dim hover:text-normal hover:bg-[var(--glass-bg-hover)] transition-all cursor-pointer"
                  >
                    <IconClose size={14} />
                  </button>
                ) : null}
                <Button size="sm" variant="primary" onClick={submit} loading={loading}>
                  搜索
                </Button>
              </div>
            }
            aria-label="搜索"
          />

          {/* 平台切换 */}
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
            {platformOrder.map((id) => {
              const m = platforms.find((p) => p.id === id) ?? PLATFORMS[id];
              if (!m.canSearch) return null;
              const needsSetup =
                (id === 'spotify' && !health?.spotify.configured) ||
                (id === 'youtube' && !health?.ytDlp.available);
              return (
                <Chip
                  key={id}
                  active={platform === id}
                  accent={m.color}
                  onClick={() => setPlatform(id)}
                  title={`${m.name} · ${AUDIO_SUPPORT_LABEL[m.audioSupport]}${needsSetup ? '（需要先在设置里配置）' : ''}\n${m.note ?? ''}`}
                >
                  {m.short}
                  {needsSetup ? <span className="opacity-50">·</span> : null}
                </Chip>
              );
            })}
          </div>

          {/* 类型切换 + 平台能力提示 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-1.5">
              {meta.searchTypes.map((t) => (
                <Chip key={t} active={type === t} onClick={() => setType(t)}>
                  {SEARCH_TYPE_LABEL[t]}
                </Chip>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <Tag
                color={
                  meta.audioSupport === 'builtin'
                    ? 'var(--ok)'
                    : meta.audioSupport === 'cookie'
                      ? 'var(--warn)'
                      : 'var(--text-tertiary)'
                }
                title={meta.note}
              >
                {AUDIO_SUPPORT_LABEL[meta.audioSupport]}
              </Tag>
              {result ? (
                <span className="text-faint tnum text-[11.5px]">
                  {result.total > 0 ? `约 ${result.total.toLocaleString('zh-CN')} 条` : '无结果'}
                </span>
              ) : null}
            </div>
          </div>

          {meta.audioSupport !== 'builtin' ? (
            <p className="text-faint text-[11.5px] leading-relaxed">{meta.note}</p>
          ) : null}
        </div>
      )}

      {/* 结果区：仅在触发搜索后展现，带有向上淡入微动效 */}
      {hasSearched ? (
        <div id="search-results" className="min-h-0 flex-1 overflow-y-auto animate-fade-up">
        {error ? (
          <div className="pt-2">
            <ErrorNote error={error} onRetry={submit} onDismiss={() => setError(null)} />
          </div>
        ) : loading && !result ? (
          <SkeletonRows rows={8} />
        ) : !result ? (
          <Empty
            icon={<IconSearch size={30} />}
            title="搜点什么"
            hint={`输入歌名、歌手或专辑，回车开始。切换上面的平台标签会在对应平台搜索。\n${meta.note ?? ''}`}
          />
        ) : type === 'track' ? (
          <>
            <SelectionBar
              total={tracks.length}
              selected={selected.size}
              onSelectAll={() => setSelected(new Set(tracks.map((t) => trackKey(t))))}
              onClear={() => setSelected(new Set())}
              actions={
                <>
                  <Button
                    size="sm"
                    icon={<IconPlay size={13} />}
                    onClick={() => {
                      const target = selectedTracks.length > 0 ? selectedTracks : tracks;
                      if (target.length > 0) void play(target[0]!, target);
                    }}
                  >
                    {selectedTracks.length > 0 ? `播放选中 (${selectedTracks.length})` : '播放全部'}
                  </Button>
                  <Button size="sm" variant="primary" icon={<IconDownload size={13} />} onClick={downloadSelected}>
                    下载选中
                  </Button>
                  <Button size="sm" onClick={() => onAddToPlaylist(selectedTracks)}>
                    加入歌单
                  </Button>
                </>
              }
            />
            <TrackList
              tracks={tracks}
              selected={selected}
              onSelectedChange={setSelected}
              onDownload={(t) => onDownloadTracks([t])}
              onInspect={setInspecting}
              onAdd={(t) => onAddToPlaylist([t])}
              showPlatform={false}
              emptyState={
                <Empty title="没找到" hint="换个关键词，或者切到别的平台试试。不同平台的收录差别很大。" />
              }
            />
          </>
        ) : (
          <CollectionGrid
            result={result}
            expanding={expanding}
            onOpen={openCollection}
          />
        )}

        {/* 分页 */}
        {result && (result.hasMore || page > 1) ? (
          <div className="flex items-center justify-center gap-2 py-5">
            <Button size="sm" disabled={page <= 1 || loading} onClick={() => goPage(page - 1)}>
              上一页
            </Button>
            <span className="tnum text-faint px-2 text-[12px]">第 {page} 页</span>
            <Button size="sm" disabled={!result.hasMore || loading} onClick={() => goPage(page + 1)}>
              下一页
            </Button>
          </div>
        ) : null}
      </div>
      ) : null}

      <InspectDialog track={inspecting} onClose={() => setInspecting(null)} />

      <CollectionDetailModal
        collection={activeCollection}
        kind={activeCollectionKind}
        open={activeCollection !== null}
        onClose={() => setActiveCollection(null)}
        onDownloadTracks={onDownloadTracks}
        onAddToPlaylist={onAddToPlaylist}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 歌单 / 专辑 / 歌手的卡片网格
 * ------------------------------------------------------------------ */

function CollectionGrid({
  result,
  expanding,
  onOpen,
}: {
  result: SearchResult;
  expanding: string | null;
  onOpen: (kind: 'playlist' | 'album' | 'artist', id: string, name: string) => void;
}): React.ReactElement {
  const items: {
    id: string;
    name: string;
    sub: string;
    cover?: string;
    count?: number;
    kind: 'playlist' | 'album' | 'artist';
  }[] = [];

  for (const p of result.playlists ?? []) {
    items.push({
      id: p.id,
      name: p.name,
      sub: p.creator ?? '歌单',
      ...(p.cover ? { cover: p.cover } : {}),
      ...(p.trackCount !== undefined ? { count: p.trackCount } : {}),
      kind: 'playlist',
    });
  }
  for (const a of result.albums ?? []) {
    items.push({
      id: a.id,
      name: a.name,
      sub: a.artists.join(' / ') || '专辑',
      ...(a.cover ? { cover: a.cover } : {}),
      ...(a.trackCount !== undefined ? { count: a.trackCount } : {}),
      kind: 'album',
    });
  }
  for (const a of result.artists ?? []) {
    items.push({
      id: a.id,
      name: a.name,
      sub: a.trackCount ? `${a.trackCount} 首` : '歌手',
      ...(a.avatar ? { cover: a.avatar } : {}),
      kind: 'artist',
    });
  }

  if (!items.length) {
    return <Empty title="没找到" hint="换个关键词试试。" />;
  }

  return (
    <div className="grid grid-cols-2 gap-2 py-2 sm:grid-cols-3 lg:grid-cols-4">
      {items.map((it) => (
        <button
          key={`${it.kind}-${it.id}`}
          type="button"
          onClick={() => onOpen(it.kind, it.id, it.name)}
          disabled={expanding !== null}
          className={cx(
            'glass group flex flex-col gap-2 rounded-[13px] p-2.5 text-left transition-all duration-150',
            'hover:[background:var(--glass-bg-hover)] active:scale-[0.99]',
            expanding !== null && expanding !== it.id && 'opacity-40',
          )}
        >
          <div
            className="relative aspect-square w-full overflow-hidden rounded-[9px]"
            style={{ background: 'var(--glass-bg)' }}
          >
            {it.cover ? (
              <img
                src={it.cover}
                alt=""
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                className="size-full object-cover"
              />
            ) : null}
            {expanding === it.id ? (
              <span
                className="absolute inset-0 flex items-center justify-center text-[12px]"
                style={{ background: 'rgb(0 0 0 / 0.55)' }}
              >
                正在读取…
              </span>
            ) : null}
            <span
              className="absolute inset-0 flex items-center justify-center text-[12px] font-medium opacity-0 transition-opacity group-hover:opacity-100 text-white"
              style={{ background: 'rgb(0 0 0 / 0.55)' }}
            >
              查看播放
            </span>
          </div>
          <div className="min-w-0">
            <div className="truncate-1 text-[12.5px]">{it.name}</div>
            <div className="text-faint truncate-1 mt-0.5 text-[11px]">
              {it.sub}
              {it.count !== undefined ? ` · ${it.count} 首` : ''}
            </div>
          </div>
        </button>
      ))}
    </div>
  );
}

/** 供其它视图复用的极简曲目摘要行 */
export function TrackSummaryLine({ track }: { track: Track }): React.ReactElement {
  return (
    <span className="text-[12.5px]">
      {track.artists.join('/')} - {track.title}
      <span className="text-faint tnum ml-1.5 text-[11px]">{formatDuration(track.durationMs)}</span>
    </span>
  );
}

export type { Album, Artist, PlaylistSummary };
