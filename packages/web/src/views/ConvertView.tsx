import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ConvertProfile } from '@fm/shared';
import { formatBytes, formatDuration } from '@fm/shared';
import { api, ApiError } from '../lib/api.ts';
import { useApp } from '../lib/app-context.tsx';
import {
  Button,
  Card,
  Chip,
  Empty,
  ErrorNote,
  IconButton,
  Input,
  Modal,
  SectionTitle,
  Select,
  SkeletonRows,
  Tag,
  Toggle,
  useToast,
  cx,
} from '../ui/base.tsx';
import { IconConvert, IconFolder, IconPlus, IconRefresh, IconTrash } from '../ui/icons.tsx';
import { DirPickerInput } from '../ui/DirPickerInput.tsx';

/**
 * 转换页。
 *
 * 核心场景就一句话：把一堆文件转成老车机认的格式。
 * 所以流程压到三步 —— 指目录、勾文件、选预设开转。
 * 预设本身用一句人话描述（后端的 describeProfile），不让用户去理解码率采样率那些参数。
 */

interface ScannedFile {
  path: string;
  name: string;
  ext: string;
  sizeBytes: number;
  modifiedAt: number;
}

type FileInfo = {
  durationMs: number;
  bitrateKbps: number;
  sampleRate: number;
  channels: number;
  codec: string;
} | undefined;

export function ConvertView({ onOpenDock }: { onOpenDock: () => void }): React.ReactElement {
  const { settings, profiles, refreshProfiles, health } = useApp();
  const toast = useToast();

  const [dir, setDir] = useState('');
  const [files, setFiles] = useState<ScannedFile[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [info, setInfo] = useState<Record<string, FileInfo>>({});
  const [profileId, setProfileId] = useState('car-mp3-192');
  const [outDir, setOutDir] = useState('');
  const [onExisting, setOnExisting] = useState<'skip' | 'overwrite' | 'rename'>('skip');
  const [deleteSource, setDeleteSource] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<ConvertProfile | null>(null);

  /* 用户手动指定或留空输入，不默认填充服务器内部路径 */

  const activeProfile = profiles.find((p) => p.id === profileId);
  const ffmpegOk = health?.ffmpeg.available === true;

  const handleLocalFilesSelected = (selectedFiles: File[], dirName: string) => {
    const audioExts = new Set(['mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'ape', 'dsf', 'dff']);
    const list: ScannedFile[] = selectedFiles
      .filter((f) => {
        const ext = f.name.split('.').pop()?.toLowerCase() || '';
        return audioExts.has(ext);
      })
      .map((f) => {
        const ext = f.name.split('.').pop()?.toLowerCase() || '';
        return {
          path: f.name,
          name: f.name,
          ext,
          sizeBytes: f.size,
          modifiedAt: f.lastModified,
        };
      });

    setFiles(list);
    setSelected(new Set(list.map((f) => f.path)));
    setInfo({});
    setError(null);
    if (list.length > 0) {
      toast.ok(`已选择本地文件夹「${dirName}」`, `找到音频文件 ${list.length} 首`);
    } else {
      toast.info(`文件夹「${dirName}」中未找到支持的音频文件`);
    }
  };

  /* ---------------- 扫描 ---------------- */

  const scan = useCallback(
    async (target: string) => {
      if (!target.trim()) return;
      setScanning(true);
      setError(null);
      try {
        const res = await api.scanDir(target.trim());
        setFiles(res.files);
        setTruncated(res.truncated);
        setSelected(new Set());
        setInfo({});
        if (!res.files.length) toast.info('这个目录里没有音频文件');
      } catch (err) {
        setFiles([]);
        setError(err instanceof ApiError ? err : new ApiError('UNKNOWN', String(err), 0));
      } finally {
        setScanning(false);
      }
    },
    [toast],
  );

  /** 只对选中的文件读规格：几百个文件全探测要等太久 */
  const probeSelected = async (): Promise<void> => {
    const targets = [...selected].filter((p) => info[p] === undefined).slice(0, 200);
    if (!targets.length) {
      toast.info('选中的文件都已经读过规格了');
      return;
    }
    try {
      const res = await api.probeFiles(targets);
      setInfo((prev) => ({ ...prev, ...res.info }));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '读取规格失败');
    }
  };

  /* ---------------- 转码 ---------------- */

  const start = async (): Promise<void> => {
    if (!selected.size) return;
    setBusy(true);
    try {
      const res = await api.convert({
        files: [...selected],
        profileId,
        ...(outDir.trim() ? { outDir: outDir.trim() } : {}),
        onExisting,
        deleteSource,
        name: `${activeProfile?.name ?? profileId} · ${selected.size} 个文件`,
      });
      toast.ok('已加入转码队列', `${res.total} 个文件，进度看底部任务条`);
      setSelected(new Set());
      onOpenDock();
    } catch (err) {
      const e = err instanceof ApiError ? err : null;
      toast.error(e?.message ?? '加入队列失败', e?.hint);
    } finally {
      setBusy(false);
    }
  };

  const convertRecentDownloads = async (): Promise<void> => {
    setBusy(true);
    try {
      const res = await api.convertFromTasks({
        profileId,
        ...(outDir.trim() ? { outDir: outDir.trim() } : {}),
      });
      toast.ok('已加入转码队列', `${res.total} 个刚下载的文件`);
      onOpenDock();
    } catch (err) {
      const e = err instanceof ApiError ? err : null;
      toast.error(e?.message ?? '没有可转的文件', e?.hint);
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- 派生 ---------------- */

  const totalSelectedBytes = useMemo(
    () => files.filter((f) => selected.has(f.path)).reduce((sum, f) => sum + f.sizeBytes, 0),
    [files, selected],
  );

  const extGroups = useMemo(() => {
    const map = new Map<string, number>();
    for (const f of files) map.set(f.ext, (map.get(f.ext) ?? 0) + 1);
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [files]);

  const [extFilter, setExtFilter] = useState<string | null>(null);
  const visibleFiles = extFilter ? files.filter((f) => f.ext === extFilter) : files;

  /* ---------------- 渲染 ---------------- */

  return (
    <div className="flex flex-col lg:flex-row h-full min-h-0 gap-3 overflow-y-auto lg:overflow-visible custom-scrollbar">
      {/* 左：文件选择 */}
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <Card className="shrink-0">
          <SectionTitle
            hint="填一个目录，会递归扫两层。默认指向下载目录，也可以指到 U 盘、音乐库任意位置。"
            action={
              <Button
                size="sm"
                loading={scanning}
                icon={<IconRefresh size={13} />}
                onClick={() => void scan(dir)}
              >
                扫描
              </Button>
            }
          >
            选文件
          </SectionTitle>
          <DirPickerInput
            value={dir}
            onChange={(next) => setDir(next)}
            placeholder="点击右侧选择电脑本地文件夹，或输入路径..."
            ariaLabel="扫描目录"
            onFilesSelected={handleLocalFilesSelected}
          />

          {files.length > 0 ? (
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <Chip active={extFilter === null} onClick={() => setExtFilter(null)}>
                全部 {files.length}
              </Chip>
              {extGroups.map(([ext, n]) => (
                <Chip key={ext} active={extFilter === ext} onClick={() => setExtFilter(ext)}>
                  {ext} {n}
                </Chip>
              ))}
              {truncated ? <Tag color="var(--warn)">已截断，只列出前 2000 个</Tag> : null}
            </div>
          ) : null}
        </Card>

        {error ? <ErrorNote error={error} onDismiss={() => setError(null)} /> : null}

        <div className="min-h-0 flex-1 overflow-y-auto">
          {scanning ? (
            <SkeletonRows rows={8} />
          ) : !files.length ? (
            <Empty
              icon={<IconConvert size={30} />}
              title="先扫一个目录"
              hint="或者直接点右边的「转刚下载的文件」，把这一轮下载的产物全部转一遍。"
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 py-1">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    setSelected(
                      selected.size === visibleFiles.length
                        ? new Set()
                        : new Set(visibleFiles.map((f) => f.path)),
                    )
                  }
                >
                  {selected.size === visibleFiles.length ? '取消全选' : `全选 ${visibleFiles.length}`}
                </Button>
                {selected.size > 0 ? (
                  <>
                    <span className="text-faint text-[12px]">
                      已选 {selected.size} 个 · {formatBytes(totalSelectedBytes)}
                    </span>
                    <Button size="sm" variant="ghost" onClick={() => void probeSelected()}>
                      读取规格
                    </Button>
                  </>
                ) : null}
              </div>

              <div className="flex flex-col">
                {visibleFiles.map((f) => {
                  const isSel = selected.has(f.path);
                  const meta = info[f.path];
                  return (
                    <div
                      key={f.path}
                      role="button"
                      tabIndex={0}
                      onClick={() =>
                        setSelected((prev) => {
                          const next = new Set(prev);
                          if (next.has(f.path)) next.delete(f.path);
                          else next.add(f.path);
                          return next;
                        })
                      }
                      onKeyDown={(e) => {
                        if (e.key === ' ' || e.key === 'Enter') {
                          e.preventDefault();
                          setSelected((prev) => {
                            const next = new Set(prev);
                            if (next.has(f.path)) next.delete(f.path);
                            else next.add(f.path);
                            return next;
                          });
                        }
                      }}
                      className={cx(
                        'glass-row flex items-center gap-3 rounded-[11px] px-2.5 py-2',
                        isSel && 'selected-mark',
                      )}
                      style={{
                        contentVisibility: 'auto',
                        containIntrinsicSize: 'auto 46px',
                        ...(isSel ? { background: 'var(--glass-bg)' } : {}),
                      }}
                    >
                      <span
                        className="inline-flex size-4 shrink-0 items-center justify-center rounded-[5px] border"
                        style={{
                          borderColor: isSel ? 'var(--accent)' : 'var(--glass-border-strong)',
                          background: isSel ? 'var(--accent)' : 'transparent',
                        }}
                      >
                        {isSel ? (
                          <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                            <path
                              d="m2 6.4 2.6 2.6L10 3.6"
                              stroke="white"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        ) : null}
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="truncate-1 text-[12.5px]">{f.name}</div>
                        <div className="text-faint tnum mt-0.5 text-[11px]">
                          {formatBytes(f.sizeBytes)}
                          {meta
                            ? ` · ${formatDuration(meta.durationMs)} · ${meta.codec} ${meta.bitrateKbps}kbps · ${meta.sampleRate}Hz ${meta.channels}ch`
                            : ''}
                        </div>
                      </div>
                      <Tag>{f.ext}</Tag>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>

      {/*
        右：预设与参数。
        高度分配交给 flex，不用固定 vh：只有预设列表是 flex-1 吃掉剩余空间，
        「输出」卡片和底部按钮都 shrink-0。这样不管视口多高，
        主操作按钮和输出设置永远完整可见，列表自己伸缩。
        换成 max-h-[Nvh] 的话，矮屏上照样会把后面的内容挤出滚动区。
      */}
      <div className="flex w-full lg:w-72 shrink-0 flex-col gap-3">
        {!ffmpegOk ? (
          <div
            className="shrink-0 rounded-[13px] border px-3.5 py-3 text-[12px] leading-relaxed"
            style={{ background: 'rgb(251 113 133 / 0.08)', borderColor: 'rgb(251 113 133 / 0.24)' }}
          >
            找不到可用的 ffmpeg，转码不可用。
            <br />
            装一个：<code className="font-mono">brew install ffmpeg</code>
            ，或者在设置里手动指定路径。
          </div>
        ) : null}

        <Card className="flex min-h-0 flex-1 flex-col">
          <SectionTitle
            hint="「老车」开头的三个已按老设备的毛病调好了。"
            action={
              <IconButton
                size="sm"
                label="新建预设"
                onClick={() => {
                  setEditing(null);
                  setEditorOpen(true);
                }}
              >
                <IconPlus size={14} />
              </IconButton>
            }
          >
            目标格式
          </SectionTitle>

          {/* flex-1 + min-h-0：吃掉卡片内的剩余高度，超出部分自己滚 */}
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
            {profiles.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setProfileId(p.id)}
                className={cx(
                  'glass-row block w-full rounded-[11px] px-2.5 py-2 text-left',
                  profileId === p.id && 'selected-mark',
                )}
                style={profileId === p.id ? { background: 'var(--glass-bg)' } : undefined}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate-1 text-[12.5px]">{p.name}</span>
                  {!p.builtin ? (
                    <span
                      className="flex shrink-0 gap-0.5"
                      onClick={(e) => e.stopPropagation()}
                      role="presentation"
                    >
                      <IconButton
                        size="sm"
                        label="编辑"
                        onClick={() => {
                          setEditing(p);
                          setEditorOpen(true);
                        }}
                      >
                        <IconConvert size={12} />
                      </IconButton>
                      <IconButton
                        size="sm"
                        label="删除"
                        onClick={() => {
                          void api
                            .deleteProfile(p.id)
                            .then(() => refreshProfiles())
                            .then(() => toast.ok('已删除预设'))
                            .catch((e: unknown) =>
                              toast.error(e instanceof ApiError ? e.message : '删除失败'),
                            );
                        }}
                      >
                        <IconTrash size={12} />
                      </IconButton>
                    </span>
                  ) : null}
                </span>
                {/*
                  未选中的预设说明压成一行。
                  八个预设每个都摊开两行说明会占掉 540px，把右侧栏后面的
                  「输出」卡片挤出滚动区，用户会看到一个被切一半的开关。
                  只有当前选中的那个需要看全，其余一行足够辨认。
                */}
                <span
                  className={cx(
                    'text-faint mt-0.5 block text-[11px] leading-snug',
                    profileId === p.id ? '' : 'truncate-1',
                  )}
                >
                  {p.summary ?? p.description}
                </span>
              </button>
            ))}
          </div>
        </Card>

        <Card className="shrink-0">
          <SectionTitle>输出</SectionTitle>
          <DirPickerInput
            value={outDir}
            onChange={(next) => setOutDir(next)}
            placeholder="留空用设置里的转码目录"
            ariaLabel="输出目录"
          />
          <div className="mt-3">
            <div className="text-faint mb-1.5 text-[11.5px]">同名文件已存在时</div>
            <Select
              value={onExisting}
              onChange={setOnExisting}
              ariaLabel="同名处理"
              options={[
                { value: 'skip', label: '跳过' },
                { value: 'overwrite', label: '覆盖' },
                { value: 'rename', label: '加序号另存' },
              ]}
            />
          </div>
          <div className="mt-1">
            <Toggle
              checked={deleteSource}
              onChange={setDeleteSource}
              label="转完删除源文件"
              hint="不可撤销。确认转码结果没问题再开。"
            />
          </div>
        </Card>

        {/* 固定操作区 */}
        <div className="shrink-0 space-y-2">
          {activeProfile ? (
            <p className="text-faint px-1 text-[11px] leading-relaxed">
              将转成：{activeProfile.summary ?? activeProfile.description}
            </p>
          ) : null}
          <Button
            variant="primary"
            size="lg"
            className="w-full"
            loading={busy}
            disabled={!selected.size || !ffmpegOk}
            onClick={() => void start()}
          >
            转换选中的 {selected.size} 个
          </Button>
          <Button
            className="w-full"
            disabled={busy || !ffmpegOk}
            onClick={() => void convertRecentDownloads()}
          >
            转刚下载的文件
          </Button>
        </div>
      </div>

      <ProfileEditor
        open={editorOpen}
        initial={editing}
        onClose={() => setEditorOpen(false)}
        onSaved={() => {
          setEditorOpen(false);
          void refreshProfiles();
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 自定义预设编辑
 * ------------------------------------------------------------------ */

function ProfileEditor({
  open,
  initial,
  onClose,
  onSaved,
}: {
  open: boolean;
  initial: ConvertProfile | null;
  onClose: () => void;
  onSaved: () => void;
}): React.ReactElement {
  const toast = useToast();
  const [draft, setDraft] = useState<Partial<ConvertProfile>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft(
      initial
        ? { ...initial }
        : {
            name: '',
            description: '',
            format: 'mp3',
            bitrateKbps: 192,
            sampleRate: 44100,
            channels: 2,
            normalize: 'loudnorm',
            id3Version: '3',
            legacyFilenameSafe: true,
            embedCover: true,
          },
    );
  }, [open, initial]);

  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      // 内置预设不能改，去掉 id 就变成「另存为新预设」
      const payload = { ...draft };
      if (initial?.builtin) delete payload.id;
      await api.saveProfile(payload);
      toast.ok('预设已保存');
      onSaved();
    } catch (err) {
      const e = err instanceof ApiError ? err : null;
      toast.error(e?.message ?? '保存失败', e?.hint);
    } finally {
      setBusy(false);
    }
  };

  const isLossless = draft.format === 'flac' || draft.format === 'wav';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={initial ? `编辑预设「${initial.name}」` : '新建转码预设'}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" loading={busy} disabled={!draft.name?.trim()} onClick={() => void save()}>
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div>
          <div className="text-faint mb-1.5 text-[11.5px]">预设名</div>
          <Input
            value={draft.name ?? ''}
            onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
            placeholder="比如：我的车 MP3"
            aria-label="预设名"
          />
        </div>

        <div>
          <div className="text-faint mb-1.5 text-[11.5px]">说明</div>
          <Input
            value={draft.description ?? ''}
            onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
            placeholder="给自己留个备注"
            aria-label="说明"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <div className="text-faint mb-1.5 text-[11.5px]">格式</div>
            <Select
              value={draft.format ?? 'mp3'}
              onChange={(v) => setDraft((d) => ({ ...d, format: v as ConvertProfile['format'] }))}
              ariaLabel="格式"
              options={[
                { value: 'mp3', label: 'MP3（兼容性最好）' },
                { value: 'm4a', label: 'M4A / AAC' },
                { value: 'aac', label: 'AAC 裸流' },
                { value: 'flac', label: 'FLAC 无损' },
                { value: 'wav', label: 'WAV 无压缩' },
                { value: 'ogg', label: 'OGG Vorbis' },
                { value: 'opus', label: 'Opus' },
              ]}
            />
          </div>
          <div>
            <div className="text-faint mb-1.5 text-[11.5px]">码率</div>
            <Select
              value={String(draft.bitrateKbps ?? 192)}
              onChange={(v) => setDraft((d) => ({ ...d, bitrateKbps: Number(v) }))}
              ariaLabel="码率"
              options={[96, 128, 160, 192, 224, 256, 320].map((b) => ({
                value: String(b),
                label: `${b} kbps`,
              }))}
              className={isLossless ? 'pointer-events-none opacity-40' : ''}
            />
          </div>
          <div>
            <div className="text-faint mb-1.5 text-[11.5px]">采样率</div>
            <Select
              value={String(draft.sampleRate ?? 44100)}
              onChange={(v) => setDraft((d) => ({ ...d, sampleRate: Number(v) }))}
              ariaLabel="采样率"
              options={[
                { value: '44100', label: '44.1 kHz（CD / 车机首选）' },
                { value: '48000', label: '48 kHz' },
                { value: '32000', label: '32 kHz' },
                { value: '22050', label: '22.05 kHz' },
              ]}
            />
          </div>
          <div>
            <div className="text-faint mb-1.5 text-[11.5px]">声道</div>
            <Select
              value={String(draft.channels ?? 2)}
              onChange={(v) => setDraft((d) => ({ ...d, channels: Number(v) as 1 | 2 }))}
              ariaLabel="声道"
              options={[
                { value: '2', label: '立体声' },
                { value: '1', label: '单声道（体积减半）' },
              ]}
            />
          </div>
        </div>

        <div>
          <div className="text-faint mb-1.5 text-[11.5px]">音量归一化</div>
          <Select
            value={draft.normalize ?? 'off'}
            onChange={(v) => setDraft((d) => ({ ...d, normalize: v as ConvertProfile['normalize'] }))}
            ariaLabel="音量归一化"
            options={[
              { value: 'off', label: '关闭（保留原始动态）' },
              { value: 'loudnorm', label: 'EBU R128 到 -16 LUFS（推荐）' },
              { value: 'peak', label: '动态压缩（各首音量更接近）' },
            ]}
          />
          <p className="text-faint mt-1.5 text-[11px] leading-relaxed">
            开了之后一张歌单里不同来源的歌音量会拉齐，在车里不用一直调音量。
          </p>
        </div>

        {draft.format === 'mp3' ? (
          <div>
            <div className="text-faint mb-1.5 text-[11.5px]">ID3 标签版本</div>
            <Select
              value={draft.id3Version ?? '3'}
              onChange={(v) => setDraft((d) => ({ ...d, id3Version: v as '3' | '4' }))}
              ariaLabel="ID3 版本"
              options={[
                { value: '3', label: 'v2.3（老设备只认这个）' },
                { value: '4', label: 'v2.4' },
              ]}
            />
          </div>
        ) : null}

        <div className="border-t pt-1 hairline">
          <Toggle
            checked={draft.embedCover ?? true}
            onChange={(v) => setDraft((d) => ({ ...d, embedCover: v }))}
            label="嵌入封面"
            hint="少数老车机遇到内嵌大图会读取超时甚至跳过整首歌，那种情况就关掉。"
          />
          <Toggle
            checked={draft.legacyFilenameSafe ?? false}
            onChange={(v) => setDraft((d) => ({ ...d, legacyFilenameSafe: v }))}
            label="文件名兼容模式"
            hint="去掉 emoji、全角标点转半角。车机屏幕和 FAT32 U 盘上不会显示成方块。"
          />
        </div>

        {initial?.builtin ? (
          <p className="text-faint text-[11.5px] leading-relaxed">
            这是内置预设，保存会新建一份副本，原预设不受影响。
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
