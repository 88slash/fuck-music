import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlatformId, Playlist, Track } from '@fm/shared';
import { PLATFORMS, trackKey } from '@fm/shared';
import { api, ApiError } from '../lib/api.ts';
import { useApp } from '../lib/app-context.tsx';
import {
  Button,
  Card,
  Chip,
  ErrorNote,
  Input,
  SectionTitle,
  Select,
  Tag,
  Textarea,
  useToast,
  cx,
} from '../ui/base.tsx';
import { IconDownload, IconFolder, IconImport, IconSpinner } from '../ui/icons.tsx';
import { SelectionBar, TrackList } from '../ui/TrackList.tsx';

/**
 * 导入页。三条通道，一屏之内全放下：
 *   1. 粘贴链接 —— 主路径，边打字边识别，认出来就直接告诉你是什么
 *   2. 粘贴文本 —— 任何地方复制来的歌名列表
 *   3. 导入文件 —— JSON / CSV / M3U / TXT
 * 导入完成后就地预览曲目，勾选后一键下载，不用跳去别的页面。
 */

type Tab = 'link' | 'text' | 'file';

export function ImportView({
  onDownloadTracks,
  onImported,
}: {
  onDownloadTracks: (tracks: Track[], name?: string, playlistName?: string) => void;
  onImported: () => void;
}): React.ReactElement {
  const { platformOrder, platforms, settings } = useApp();
  const toast = useToast();

  const matchPlatformNames = (settings?.matchPlatforms ?? [])
    .map((p) => PLATFORMS[p].name)
    .join('、');

  const [tab, setTab] = useState<Tab>('link');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const [preview, setPreview] = useState<Playlist | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  /* ---------------- 链接导入 ---------------- */

  const [link, setLink] = useState('');
  const [identified, setIdentified] = useState<Awaited<ReturnType<typeof api.identify>> | null>(null);
  const identifyTimer = useRef<number | undefined>(undefined);
  const identifyAbort = useRef<AbortController | null>(null);

  /** 边打字边识别：抖 500ms 再问，避免每敲一个字符都发请求 */
  useEffect(() => {
    const value = link.trim();
    setIdentified(null);
    if (identifyTimer.current) window.clearTimeout(identifyTimer.current);
    identifyAbort.current?.abort();

    if (!value || !/^https?:\/\//i.test(value)) return;

    identifyTimer.current = window.setTimeout(() => {
      const ctrl = new AbortController();
      identifyAbort.current = ctrl;
      void api
        .identify(value, ctrl.signal)
        .then(setIdentified)
        .catch(() => {});
    }, 500);

    return () => {
      if (identifyTimer.current) window.clearTimeout(identifyTimer.current);
    };
  }, [link]);

  const runImport = useCallback(
    async (input: string, platform?: PlatformId) => {
      setBusy(true);
      setError(null);
      try {
        const res = await api.import(input, { ...(platform ? { platform } : {}), save: true });
        setPreview(res.playlist);
        setSkipped(res.skipped ?? []);
        setSelected(new Set(res.playlist.tracks.map((t) => trackKey(t))));
        toast.ok(`导入「${res.playlist.name}」`, `${res.playlist.tracks.length} 首，已存入歌单库`);
        onImported();
      } catch (err) {
        setPreview(null);
        setError(err instanceof ApiError ? err : new ApiError('UNKNOWN', String(err), 0));
      } finally {
        setBusy(false);
      }
    },
    [toast, onImported],
  );

  /* ---------------- 文本导入 ---------------- */

  const [text, setText] = useState('');
  const [order, setOrder] = useState<'auto' | 'artist-title' | 'title-artist'>('auto');
  const [textName, setTextName] = useState('');

  const runTextImport = async (save: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.importText(text, {
        order,
        ...(textName.trim() ? { name: textName.trim() } : {}),
        save,
      });
      setPreview(res.playlist);
      setSkipped(res.skipped);
      setSelected(new Set(res.playlist.tracks.map((t) => trackKey(t))));
      if (save) {
        toast.ok(`解析出 ${res.playlist.tracks.length} 首，已存入歌单库`);
        onImported();
      }
    } catch (err) {
      setPreview(null);
      setError(err instanceof ApiError ? err : new ApiError('UNKNOWN', String(err), 0));
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- 文件导入 ---------------- */

  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleFile = async (file: File): Promise<void> => {
    if (file.size > 8 * 1024 * 1024) {
      toast.error('文件太大', '请控制在 8MB 以内。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const content = await file.text();
      const res = await api.importFile(file.name, content, true);
      setPreview(res.playlist);
      setSkipped(res.skipped ?? []);
      setSelected(new Set(res.playlist.tracks.map((t) => trackKey(t))));
      toast.ok(`从 ${file.name} 导入 ${res.playlist.tracks.length} 首`);
      onImported();
    } catch (err) {
      setPreview(null);
      setError(err instanceof ApiError ? err : new ApiError('UNKNOWN', String(err), 0));
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- 下载 ---------------- */

  const selectedTracks = preview?.tracks.filter((t) => selected.has(trackKey(t))) ?? [];

  const downloadSelected = (): void => {
    if (!preview || !selectedTracks.length) return;
    onDownloadTracks(selectedTracks, `${preview.name}（${selectedTracks.length} 首）`, preview.name);
  };

  /* ---------------- 渲染 ---------------- */

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* 通道切换 */}
      <div className="flex shrink-0 gap-1.5">
        {(
          [
            ['link', '粘贴链接'],
            ['text', '粘贴文本'],
            ['file', '导入文件'],
          ] as [Tab, string][]
        ).map(([t, label]) => (
          <Chip key={t} active={tab === t} onClick={() => setTab(t)}>
            {label}
          </Chip>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="space-y-3">
          {/* ---- 链接 ---- */}
          {tab === 'link' ? (
            <Card>
              <SectionTitle hint="网易云 / QQ音乐 / 酷我 / 酷狗 / B站收藏夹 / Spotify / Apple Music / YouTube 的歌单、专辑、歌手页链接都可以。短链会自动展开。">
                粘贴分享链接
              </SectionTitle>
              <div className="flex gap-2">
                <Input
                  className="flex-1"
                  value={link}
                  onChange={(e) => setLink(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && link.trim() && !busy) void runImport(link.trim());
                  }}
                  placeholder="https://music.163.com/playlist?id=…"
                  leading={<IconImport size={16} />}
                  aria-label="分享链接"
                />
                <Button
                  variant="primary"
                  loading={busy}
                  disabled={!link.trim()}
                  onClick={() => void runImport(link.trim())}
                >
                  导入
                </Button>
              </div>

              {/* 识别结果：认出来了就明确说是什么，认不出也说清楚 */}
              {identified ? (
                <div className="mt-2.5 flex items-center gap-2 text-[12px]">
                  {identified.recognized ? (
                    <>
                      <Tag color={identified.platform.color}>{identified.platform.name}</Tag>
                      <span className="text-dim">识别为{identified.typeLabel}</span>
                      <span className="text-faint truncate-1 font-mono text-[11px]">
                        {identified.ref.id}
                      </span>
                    </>
                  ) : (
                    <span className="text-faint">{identified.reason}</span>
                  )}
                </div>
              ) : link.trim() && /^https?:\/\//i.test(link) ? (
                <div className="text-faint mt-2.5 flex items-center gap-1.5 text-[12px]">
                  <IconSpinner size={12} /> 识别中
                </div>
              ) : null}

              {/* 按平台直接填歌单 ID 的快捷入口 */}
              <div className="mt-4 border-t pt-3.5 hairline">
                <div className="text-faint mb-2 text-[11.5px]">或者直接填歌单 ID</div>
                <div className="flex flex-wrap gap-1.5">
                  {platformOrder
                    .filter((id) => (platforms.find((p) => p.id === id) ?? PLATFORMS[id]).canImportPlaylist)
                    .map((id) => {
                      const m = platforms.find((p) => p.id === id) ?? PLATFORMS[id];
                      return (
                        <Chip
                          key={id}
                          active={false}
                          accent={m.color}
                          onClick={() => {
                            const raw = window.prompt(`输入${m.name}的歌单 ID`);
                            if (raw?.trim()) void runImport(raw.trim(), id);
                          }}
                        >
                          {m.short}
                        </Chip>
                      );
                    })}
                </div>
              </div>
            </Card>
          ) : null}

          {/* ---- 文本 ---- */}
          {tab === 'text' ? (
            <Card>
              <SectionTitle hint="每行一首。支持「歌手 - 歌名」、《歌名》- 歌手、CSV / TSV、以及从音乐 App 复制的分享文案。">
                粘贴歌名列表
              </SectionTitle>
              <Textarea
                rows={9}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={'周杰伦 - 晴天\n五月天 - 倔强\n《告白气球》- 周杰伦\n林俊杰\t不为谁而作的歌\t新地球'}
                aria-label="歌名列表"
              />
              <div className="mt-3 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Select
                    value={order}
                    onChange={setOrder}
                    ariaLabel="字段顺序"
                    options={[
                      { value: 'auto', label: '自动判断顺序' },
                      { value: 'artist-title', label: '歌手在前' },
                      { value: 'title-artist', label: '歌名在前' },
                    ]}
                  />
                  <Input
                    className="min-w-0 flex-1 sm:flex-none sm:w-44"
                    value={textName}
                    onChange={(e) => setTextName(e.target.value)}
                    placeholder="歌单名（可留空）"
                    aria-label="歌单名"
                  />
                </div>
                <div className="flex justify-end gap-2 sm:ml-auto">
                  <Button disabled={!text.trim() || busy} onClick={() => void runTextImport(false)}>
                    只预览
                  </Button>
                  <Button
                    variant="primary"
                    loading={busy}
                    disabled={!text.trim()}
                    onClick={() => void runTextImport(true)}
                  >
                    解析并保存
                  </Button>
                </div>
              </div>
              <p className="text-faint mt-2.5 text-[11.5px] leading-relaxed">
                文本导入的歌没有平台 ID，下载时会自动去
                {matchPlatformNames || '各平台'}
                找同一首歌，按标题、歌手、时长打分，分数不够不会乱下。
              </p>
            </Card>
          ) : null}

          {/* ---- 文件 ---- */}
          {tab === 'file' ? (
            <Card>
              <SectionTitle hint="支持本项目导出的 JSON、CSV / TSV 表格、M3U 播放列表、以及纯文本。按内容判断格式，不看扩展名。">
                导入文件
              </SectionTitle>
              <div
                role="button"
                tabIndex={0}
                onClick={() => fileInput.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') fileInput.current?.click();
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  const f = e.dataTransfer.files[0];
                  if (f) void handleFile(f);
                }}
                className={cx(
                  'flex cursor-pointer flex-col items-center justify-center gap-2.5 rounded-[14px] border border-dashed py-12 transition-colors',
                  dragging ? '' : 'hairline',
                )}
                style={dragging ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' } : undefined}
              >
                <span className="text-faint">
                  {busy ? <IconSpinner size={26} /> : <IconFolder size={26} />}
                </span>
                <span className="text-[13px]">{dragging ? '松手导入' : '点击选择，或把文件拖进来'}</span>
                <span className="text-faint text-[11.5px]">.json · .csv · .tsv · .m3u · .m3u8 · .txt</span>
              </div>
              <input
                ref={fileInput}
                type="file"
                accept=".json,.csv,.tsv,.m3u,.m3u8,.txt,text/*,application/json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFile(f);
                  e.target.value = '';
                }}
              />
            </Card>
          ) : null}

          {/* ---- 错误 ---- */}
          {error ? <ErrorNote error={error} onDismiss={() => setError(null)} /> : null}

          {/* ---- 预览 ---- */}
          {preview ? (
            <Card padded={false}>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 hairline">
                <div className="flex min-w-0 items-center gap-2.5">
                  {preview.cover ? (
                    <img
                      src={preview.cover}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="size-10 shrink-0 rounded-[8px] object-cover"
                    />
                  ) : null}
                  <div className="min-w-0">
                    <div className="truncate-1 text-[13.5px] font-medium">{preview.name}</div>
                    <div className="text-faint mt-0.5 text-[11.5px]">
                      {preview.tracks.length} 首
                      {preview.creator ? ` · ${preview.creator}` : ''}
                      {skipped.length ? ` · 跳过 ${skipped.length} 行` : ''}
                    </div>
                  </div>
                </div>
                <Button
                  variant="primary"
                  icon={<IconDownload size={14} />}
                  disabled={!selectedTracks.length}
                  onClick={downloadSelected}
                >
                  下载选中 {selectedTracks.length}
                </Button>
              </div>

              <div className="px-2 pb-2">
                <div className="px-1.5">
                  <SelectionBar
                    total={preview.tracks.length}
                    selected={selected.size}
                    onSelectAll={() => setSelected(new Set(preview.tracks.map((t) => trackKey(t))))}
                    onClear={() => setSelected(new Set())}
                  />
                </div>
                <div className="max-h-[42vh] overflow-y-auto">
                  <TrackList
                    tracks={preview.tracks}
                    selected={selected}
                    onSelectedChange={setSelected}
                    onDownload={(t) => onDownloadTracks([t], undefined, preview.name)}
                    showPlatform={preview.platform === 'local'}
                  />
                </div>
              </div>

              {/* 没解析出来的行要给用户看，不能默默丢掉 */}
              {skipped.length ? (
                <details className="border-t px-4 py-3 hairline">
                  <summary className="text-faint cursor-pointer text-[12px]">
                    有 {skipped.length} 行没解析出来，点开看看
                  </summary>
                  <pre
                    className="mt-2 max-h-32 overflow-y-auto rounded-[9px] p-2.5 font-mono text-[11px] whitespace-pre-wrap"
                    style={{ background: 'var(--glass-bg)', color: 'var(--text-secondary)' }}
                  >
                    {skipped.join('\n')}
                  </pre>
                </details>
              ) : null}
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
