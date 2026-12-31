import { useEffect, useState } from 'react';
import type { AppSettings, PlatformId, Quality, SourcePlugin } from '@fm/shared';
import { PLATFORMS, PLATFORM_ORDER, QUALITY_ORDER } from '@fm/shared';
import { api, ApiError } from '../lib/api.ts';
import { useApp } from '../lib/app-context.tsx';
import {
  Button,
  Card,
  Chip,
  ConfirmModal,
  Dot,
  IconButton,
  Input,
  Loading,
  Modal,
  SectionTitle,
  Select,
  Tag,
  Textarea,
  Toggle,
  useToast,
  cx,
} from '../ui/base.tsx';
import { DirPickerInput } from '../ui/DirPickerInput.tsx';
import {
  IconFolder,
  IconGripVertical,
  IconImport,
  IconLock,
  IconPlugin,
  IconPlus,
  IconRefresh,
  IconSort,
  IconTrash,
} from '../ui/icons.tsx';
import { useAuth } from '../lib/auth-context.tsx';
import { getStoredDirName, storeDownloadDirHandle, clearStoredDownloadDirHandle } from '../lib/dir-handle.ts';
import { getLastSyncRev, getSyncKey, setSyncKey, syncPlaylistsNow } from '../lib/sync.ts';

/**
 * 设置页。
 *
 * 排序按「用户最可能需要改的」来：下载行为 → 音质与匹配 → 平台 Cookie → 音源插件 → 环境。
 * Cookie 和音源插件这两块直接决定能下到多少歌，所以给了足够的说明篇幅，
 * 而不是丢一个输入框让用户自己猜。
 */

export function SettingsView(): React.ReactElement {
  const { settings, patchSettings, health, refreshHealth, theme, setTheme, profiles } = useApp();
  const { logout } = useAuth();
  const toast = useToast();

  const [draft, setDraft] = useState<Partial<AppSettings>>({});
  const [saving, setSaving] = useState(false);

  const [localDirName, setLocalDirName] = useState(() => getStoredDirName());
  const [syncKeyInput, setSyncKeyInput] = useState(() => getSyncKey());
  const [syncing, setSyncing] = useState(false);
  const [syncRev, setSyncRev] = useState(() => getLastSyncRev());

  useEffect(() => {
    setDraft({});
  }, [settings]);

  const value = <K extends keyof AppSettings>(key: K): AppSettings[K] =>
    (draft[key] !== undefined ? draft[key] : settings ? settings[key] : ('' as any)) as AppSettings[K];

  const set = <K extends keyof AppSettings>(key: K, v: AppSettings[K]): void => {
    setDraft((d) => ({ ...d, [key]: v }));
  };

  const rawDl = value('downloadDir') || '';
  const currentDlDir = localDirName || (rawDl.includes('/app/data') ? '' : rawDl);

  if (!settings) return <Loading label="读取设置" />;

  const dirty = Object.keys(draft).length > 0;

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      await patchSettings(draft);
      setDraft({});
      toast.ok('设置已保存');
      void refreshHealth();
    } catch (err) {
      const e = err instanceof ApiError ? err : null;
      toast.error(e?.message ?? '保存失败', e?.hint);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        <div className="mx-auto max-w-6xl px-1">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start">
            {/* 左列：下载设置、音质匹配、外观 */}
            <div className="space-y-4">
              {/* ---- 下载 ---- */}
              <Card>
                <SectionTitle hint="文件放哪、怎么命名、遇到重名怎么办。">下载</SectionTitle>

                <div className="space-y-3">
                  <Labeled label="下载目录" hint="点击右侧「点击选择」直接唤起电脑本地文件夹选择器。留空时下载歌曲将先弹出选择电脑路径。">
                    <DirPickerInput
                      value={currentDlDir}
                      mode="readwrite"
                      onChange={(next) => {
                        setLocalDirName(next);
                        if (!next) void clearStoredDownloadDirHandle();
                        set('downloadDir', next);
                      }}
                      onHandleSelected={(handle) => {
                        void storeDownloadDirHandle(handle);
                        setLocalDirName(handle.name);
                        set('downloadDir', handle.name);
                      }}
                      onSelectCallback={(name) => {
                        setLocalDirName(name);
                        set('downloadDir', name);
                      }}
                      placeholder="留空（未配置时下载歌曲将先弹出选择电脑路径）"
                      ariaLabel="下载目录"
                    />
                  </Labeled>

                  <Labeled
                    label="文件名模板"
                    hint="可用：{artist} {title} {album} {index} {platform} {quality} {playlist}"
                  >
                    <Input
                      value={value('filenameTemplate')}
                      onChange={(e) => set('filenameTemplate', e.target.value)}
                      placeholder="{artist} - {title}"
                      aria-label="文件名模板"
                      className="font-mono"
                    />
                  </Labeled>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <Labeled label="同名文件已存在时">
                      <Select
                        value={value('onExisting')}
                        onChange={(v) => set('onExisting', v)}
                        ariaLabel="同名处理"
                        options={[
                          { value: 'skip', label: '跳过（默认）' },
                          { value: 'overwrite', label: '覆盖' },
                          { value: 'rename', label: '加序号另存' },
                        ]}
                      />
                    </Labeled>
                    <Labeled label="同时下载数">
                      <Select
                        value={String(value('downloadConcurrency'))}
                        onChange={(v) => set('downloadConcurrency', Number(v))}
                        ariaLabel="同时下载数"
                        options={[1, 2, 3, 4, 6, 8, 12].map((n) => ({ value: String(n), label: `${n} 个` }))}
                      />
                    </Labeled>
                  </div>

                  <div className="border-t pt-1 hairline">
                    <Toggle
                      checked={value('groupByPlaylist')}
                      onChange={(v) => set('groupByPlaylist', v)}
                      label="按歌单建子目录"
                      hint="每个歌单一个文件夹。拷到 U 盘时车机能按文件夹分组浏览。"
                    />
                    <Toggle
                      checked={value('writeTags')}
                      onChange={(v) => set('writeTags', v)}
                      label="写入歌名、歌手、封面、歌词"
                      hint="MP3 用 ID3v2.3，其它格式用 ffmpeg 的容器元数据。不重新编码，音质无损失。"
                    />
                    <Toggle
                      checked={value('verifyIntegrity')}
                      onChange={(v) => set('verifyIntegrity', v)}
                      label="校验下载完整性"
                      hint="下完用 ffprobe 比对时长。有些平台对未登录用户只给十几秒的试听片段，靠这一步能挡住，并自动换下一个音源重试。强烈建议开着。"
                    />
                    <Toggle
                      checked={value('saveLyrics')}
                      onChange={(v) => set('saveLyrics', v)}
                      label="额外保存 .lrc 歌词文件"
                      hint="除了写进音频文件，再单独存一份同名 .lrc。部分播放器只读外挂歌词。"
                    />
                    <Toggle
                      checked={value('saveCoverFile')}
                      onChange={(v) => set('saveCoverFile', v)}
                      label="额外保存封面图"
                      hint="同名 .jpg。有些老设备不读内嵌封面，只认同目录下的图片。"
                    />
                  </div>
                </div>
              </Card>

              {/* ---- 音质与匹配 ---- */}
              <Card>
                <SectionTitle hint="想要什么音质，以及本平台拿不到时去哪儿找。">音质与跨平台匹配</SectionTitle>

                <Labeled label="首选音质" hint="拿不到会自动往下降级，不会因为选高了直接失败。">
                  <div className="flex flex-wrap gap-1.5">
                    {QUALITY_ORDER.map((q) => (
                      <Chip
                        key={q}
                        active={value('preferredQuality') === q}
                        onClick={() => set('preferredQuality', q as Quality)}
                      >
                        {q === 'flac' ? '无损 FLAC' : q === 'hires' ? 'Hi-Res' : q}
                      </Chip>
                    ))}
                  </div>
                </Labeled>

                <div className="mt-3">
                  <Labeled
                    label="跨平台匹配顺序"
                    hint="Spotify / Apple Music / 粘贴文本导入的歌没有音源，会按这个顺序去搜同一首歌。点击切换启用。"
                  >
                    <div className="flex flex-wrap gap-1.5">
                      {PLATFORM_ORDER.filter((p) => PLATFORMS[p].canResolveAudio).map((p) => {
                        const list = value('matchPlatforms');
                        const idx = list.indexOf(p);
                        const on = idx >= 0;
                        return (
                          <Chip
                            key={p}
                            active={on}
                            accent={PLATFORMS[p].color}
                            title={PLATFORMS[p].note}
                            onClick={() =>
                              set(
                                'matchPlatforms',
                                on ? list.filter((x) => x !== p) : [...list, p],
                              )
                            }
                          >
                            {on ? `${idx + 1}. ` : ''}
                            {PLATFORMS[p].short}
                          </Chip>
                        );
                      })}
                    </div>
                  </Labeled>
                </div>

                <div className="mt-3">
                  <Labeled
                    label={`匹配严格度 ${Math.round(value('matchThreshold') * 100)}%`}
                    hint="调高更保险但会漏掉一些，调低能匹配上更多但可能下错版本。默认 72% 是实测比较稳的值。"
                  >
                    <input
                      type="range"
                      min={40}
                      max={95}
                      step={1}
                      value={Math.round(value('matchThreshold') * 100)}
                      onChange={(e) => set('matchThreshold', Number(e.target.value) / 100)}
                      className="w-full accent-[var(--accent)]"
                      aria-label="匹配严格度"
                    />
                  </Labeled>
                </div>

                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <Labeled label="下载失败重试次数">
                    <Select
                      value={String(value('retries'))}
                      onChange={(v) => set('retries', Number(v))}
                      ariaLabel="重试次数"
                      options={[0, 1, 2, 3, 5].map((n) => ({ value: String(n), label: `${n} 次` }))}
                    />
                  </Labeled>
                  <Labeled label="下载完自动转码">
                    <Select
                      value={value('autoConvertProfileId') ?? ''}
                      onChange={(v) => set('autoConvertProfileId', v || null)}
                      ariaLabel="自动转码预设"
                      options={[
                        { value: '', label: '不转码' },
                        ...profiles.map((p) => ({ value: p.id, label: p.name })),
                      ]}
                    />
                  </Labeled>
                </div>
              </Card>

              {/* ---- 外观 ---- */}
              <Card>
                <SectionTitle>外观</SectionTitle>
                <Labeled label="主题">
                  <div className="flex gap-1.5">
                    {(
                      [
                        ['system', '跟随系统'],
                        ['dark', '深色'],
                        ['light', '浅色'],
                      ] as ['system' | 'dark' | 'light', string][]
                    ).map(([t, label]) => (
                      <Chip key={t} active={theme === t} onClick={() => setTheme(t)}>
                        {label}
                      </Chip>
                    ))}
                  </div>
                </Labeled>
                <p className="text-faint mt-2 text-[11.5px] leading-relaxed">
                  界面的强调色会跟随当前选中的音乐平台变化。
                </p>
              </Card>

              {/* ---- 多端歌单同步 ---- */}
              <Card>
                <SectionTitle hint="与门禁密码无关。填同一个自定义同步码的手机、电脑与浏览器将自动双向同步歌单。">
                  多端歌单同步
                </SectionTitle>
                <div className="space-y-3">
                  <Labeled
                    label="同步码（留空表示仅本地保存）"
                    hint={
                      syncRev > 0
                        ? `当前已连接云端同步空间（版本 rev ${syncRev}）`
                        : '至少 4 位字符，仅存 SHA-256 空间哈希，互不串数据'
                    }
                  >
                    <Input
                      value={syncKeyInput}
                      onChange={(e) => setSyncKeyInput(e.target.value)}
                      placeholder="例如：my-music-space-2026"
                      aria-label="歌单同步码"
                      className="font-mono"
                    />
                  </Labeled>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      loading={syncing}
                      icon={<IconRefresh size={14} />}
                      onClick={async () => {
                        const key = syncKeyInput.trim();
                        if (key.length < 4) {
                          toast.error('同步码至少需要 4 个字符');
                          return;
                        }
                        setSyncing(true);
                        try {
                          setSyncKey(key);
                          const res = await syncPlaylistsNow(key);
                          setSyncRev(res.rev);
                          toast.ok('歌单同步完成', `当前共 ${res.activeCount} 个歌单（rev ${res.rev}）`);
                        } catch (err) {
                          toast.error(err instanceof Error ? err.message : '同步失败');
                        } finally {
                          setSyncing(false);
                        }
                      }}
                    >
                      保存并立即同步
                    </Button>
                    {syncKeyInput.trim() ? (
                      <Button
                        size="sm"
                        onClick={() => {
                          setSyncKey('');
                          setSyncKeyInput('');
                          setSyncRev(0);
                          toast.info('已关闭云端同步', '本地歌单仍保留在当前浏览器');
                        }}
                      >
                        关闭同步
                      </Button>
                    ) : null}
                  </div>
                </div>
              </Card>

              {/* ---- 访问与安全 ---- */}
              <Card>
                <SectionTitle hint="保护当前网站访问安全，输入授权密码即可解除锁定。">访问安全</SectionTitle>
                <div className="flex flex-wrap items-center justify-between gap-3 py-1">
                  <div className="min-w-[160px] flex-1">
                    <div className="text-[13px] font-medium text-normal">站点访问保护</div>
                    <div className="text-dim mt-0.5 text-[12px]">已通过密码授权并保存在本地设备</div>
                  </div>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={logout}
                    icon={<IconLock size={14} />}
                    className="shrink-0"
                  >
                    锁定网站并退出
                  </Button>
                </div>
              </Card>
            </div>

            {/* 右列：音源插件、平台 Cookie、环境依赖 */}
            <div className="space-y-4">
              {/* ---- 音源插件 ---- */}
              <PluginSection />

              {/* ---- Cookie ---- */}
              <CookieSection settings={settings} draft={draft} setDraft={setDraft} />

              {/* ---- 环境与外部依赖 ---- */}
              <Card>
                <SectionTitle hint="转码依赖 ffmpeg，YouTube 依赖 yt-dlp，Spotify 需要自己申请凭据。">
                  环境与外部依赖
                </SectionTitle>

                <div className="space-y-2.5">
                  <StatusRow
                    label="ffmpeg"
                    ok={health?.ffmpeg.available === true}
                    detail={
                      health?.ffmpeg.available
                        ? `${health.ffmpeg.version}（${health.ffmpeg.source === 'bundled' ? '随包附带' : health.ffmpeg.source === 'system' ? '系统安装' : '手动指定'}）${health.ffmpeg.encoders.mp3 ? '' : ' · 缺 libmp3lame，MP3 预设不可用'}`
                        : '转码功能不可用。macOS 装法：brew install ffmpeg'
                    }
                  />
                  <StatusRow
                    label="yt-dlp"
                    ok={health?.ytDlp.available === true}
                    detail={
                      health?.ytDlp.available
                        ? '已就绪，YouTube 平台可用'
                        : '未安装，YouTube 平台不可用。装法：brew install yt-dlp'
                    }
                  />
                  <StatusRow
                    label="Spotify 凭据"
                    ok={health?.spotify.configured === true}
                    detail={
                      health?.spotify.configured
                        ? '已配置，可以搜索和导入 Spotify 歌单'
                        : '未配置。去 developer.spotify.com/dashboard 建个免费应用，把 Client ID / Secret 填在下面。'
                    }
                  />
                </div>

                <div className="mt-4 space-y-3 border-t pt-3.5 hairline">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Labeled label="Spotify Client ID">
                      <Input
                        value={draft.credentials?.spotifyClientId ?? settings.credentials.spotifyClientId ?? ''}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            credentials: { ...d.credentials, spotifyClientId: e.target.value },
                          }))
                        }
                        placeholder="从 Spotify Dashboard 复制"
                        aria-label="Spotify Client ID"
                        className="font-mono"
                      />
                    </Labeled>
                    <Labeled label="Spotify Client Secret">
                      <Input
                        type="password"
                        value={draft.credentials?.spotifyClientSecret ?? settings.credentials.spotifyClientSecret ?? ''}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            credentials: { ...d.credentials, spotifyClientSecret: e.target.value },
                          }))
                        }
                        placeholder="留空表示不修改"
                        aria-label="Spotify Client Secret"
                        className="font-mono"
                      />
                    </Labeled>
                  </div>

                  <Labeled label="网络代理" hint="访问 Spotify / Apple Music / YouTube 通常需要。留空则直连。">
                    <Input
                      value={value('proxy') ?? ''}
                      onChange={(e) => set('proxy', e.target.value || null)}
                      placeholder="http://127.0.0.1:7890"
                      aria-label="代理"
                      className="font-mono"
                    />
                  </Labeled>

                  <Labeled label="ffmpeg 路径" hint="留空自动探测：先找系统 PATH，再用随包附带的。">
                    <Input
                      value={value('ffmpegPath') ?? ''}
                      onChange={(e) => set('ffmpegPath', e.target.value || null)}
                      placeholder="/opt/homebrew/bin/ffmpeg"
                      aria-label="ffmpeg 路径"
                      className="font-mono"
                    />
                  </Labeled>
                </div>
              </Card>

              {/* 缓存管理操作区 */}
              <div className="flex justify-end pt-1">
                <Button
                  onClick={() => {
                    void api
                      .clearCache()
                      .then(() => toast.ok('已清空匹配缓存'))
                      .catch(() => toast.error('清空失败'));
                  }}
                >
                  清空匹配缓存
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 有改动才出现的保存条，避免一直占位置 */}
      {dirty ? (
        <div className="mx-auto w-full max-w-6xl pt-2">
          <div className="glass-strong animate-fade-up flex shrink-0 items-center justify-between gap-3 rounded-[14px] px-4 py-2.5 border border-[var(--glass-border-strong)]">
            <span className="text-[12.5px]">
              有 {Object.keys(draft).length} 项改动还没保存
            </span>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => setDraft({})}>
                放弃
              </Button>
              <Button size="sm" variant="primary" loading={saving} onClick={() => void save()}>
                保存
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 小组件
 * ------------------------------------------------------------------ */

function Labeled({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div>
      <div className="mb-1.5 text-[12.5px]">{label}</div>
      {children}
      {hint ? <p className="text-faint mt-1.5 text-[11px] leading-relaxed">{hint}</p> : null}
    </div>
  );
}

function StatusRow({
  label,
  ok,
  detail,
}: {
  label: string;
  ok: boolean;
  detail: string;
}): React.ReactElement {
  return (
    <div className="flex items-start gap-2.5">
      <span className="mt-1.5">
        <Dot color={ok ? 'var(--ok)' : 'var(--warn)'} />
      </span>
      <div className="min-w-0 flex-1">
        <span className="text-[12.5px]">{label}</span>
        <p className="text-faint mt-0.5 text-[11.5px] leading-relaxed">{detail}</p>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Cookie
 * ------------------------------------------------------------------ */

const COOKIE_HOW_TO: Partial<Record<PlatformId, string>> = {
  netease: '浏览器登录 music.163.com，F12 打开控制台 → Application → Cookies，把 MUSIC_U 那一条的值复制过来（写成 MUSIC_U=xxx）。',
  qq: '浏览器登录 y.qq.com，从 Cookies 里取 uin 和 qqmusic_key 两条，拼成 uin=xxx; qqmusic_key=xxx。',
  kuwo: '浏览器登录 kuwo.cn，复制整条 Cookie。填了之后才能下到完整版而不是十几秒试听。',
  kugou: '浏览器登录 kugou.com，复制整条 Cookie（至少要有 kg_mid）。',
  bilibili: '浏览器登录 bilibili.com，复制整条 Cookie（关键是 SESSDATA）。填了风控会宽松很多。',
};

function CookieSection({
  settings,
  draft,
  setDraft,
}: {
  settings: AppSettings;
  draft: Partial<AppSettings>;
  setDraft: React.Dispatch<React.SetStateAction<Partial<AppSettings>>>;
}): React.ReactElement {
  const [expanded, setExpanded] = useState<PlatformId | null>(null);

  const platforms = PLATFORM_ORDER.filter(
    (p) => PLATFORMS[p].audioSupport === 'cookie' || COOKIE_HOW_TO[p],
  );

  return (
    <Card>
      <SectionTitle hint="填自己账号的 Cookie，就能下到账号本来有权限的音质。项目不碰你的密码，也不上传 Cookie —— 它只存在本机的 data/settings.json 里。">
        平台 Cookie
      </SectionTitle>

      <div className="space-y-1">
        {platforms.map((p) => {
          const meta = PLATFORMS[p];
          const current = draft.cookies?.[p] ?? settings.cookies[p] ?? '';
          const configured = Boolean(current);
          const open = expanded === p;

          return (
            <div key={p} className="rounded-[14px] border hairline">
              <button
                type="button"
                onClick={() => setExpanded(open ? null : p)}
                className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left"
              >
                <Dot color={configured ? 'var(--ok)' : 'var(--text-tertiary)'} />
                <Tag color={meta.color}>{meta.short}</Tag>
                <span className="flex-1 text-[12.5px]">{meta.name}</span>
                <span className="text-faint text-[11px]">
                  {configured ? '已填' : meta.audioSupport === 'cookie' ? '需要填' : '可选'}
                </span>
              </button>

              {open ? (
                <div className="space-y-2 px-3 pb-3">
                  <Textarea
                    rows={3}
                    value={current}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        cookies: { ...settings.cookies, ...d.cookies, [p]: e.target.value },
                      }))
                    }
                    placeholder="粘贴 Cookie，留空表示不修改"
                    aria-label={`${meta.name} Cookie`}
                  />
                  <p className="text-faint text-[11px] leading-relaxed">{COOKIE_HOW_TO[p]}</p>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------ *
 * 音源插件
 * ------------------------------------------------------------------ */

function PluginSection(): React.ReactElement {
  const toast = useToast();
  const [plugins, setPlugins] = useState<SourcePlugin[]>([]);
  const [templates, setTemplates] = useState<{ name: string; description: string; preset: Omit<SourcePlugin, 'id'> }[]>([]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<SourcePlugin | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [importUrlOpen, setImportUrlOpen] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const load = async (): Promise<void> => {
    const res = await api.plugins().catch(() => null);
    if (res) {
      setPlugins(res.plugins);
      setTemplates(res.templates);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const [testingAll, setTestingAll] = useState(false);

  const testAll = async (): Promise<void> => {
    const targets = plugins.filter((p) => p.enabled);
    if (!targets.length) {
      toast.info('当前没有启用的音源插件');
      return;
    }
    setTestingAll(true);
    let okCount = 0;
    try {
      await Promise.all(
        targets.map(async (p) => {
          try {
            const res = await api.testPlugin(p.id);
            if (res.ok) okCount++;
          } catch {
            // ignore
          }
        }),
      );
      await load();
      toast.ok('一键检测完成', `共 ${targets.length} 个已启用音源，${okCount} 个连通可用`);
    } catch {
      toast.error('检测失败');
    } finally {
      setTestingAll(false);
    }
  };

  const test = async (id: string): Promise<void> => {
    setTesting(id);
    try {
      const res = await api.testPlugin(id);
      if (res.ok) toast.ok('插件可用', `${res.message}（${res.latencyMs}ms）`);
      else toast.error('插件不可用', res.message);
      await load();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '测试失败');
    } finally {
      setTesting(null);
    }
  };

  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const confirmRemove = async (): Promise<void> => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deletePlugin(deleteTarget.id);
      toast.ok('已删除音源插件');
      setDeleteTarget(null);
      await load();
    } catch {
      toast.error('删除失败');
    } finally {
      setDeleting(false);
    }
  };

  const updateFromUrl = async (p: SourcePlugin): Promise<void> => {
    if (!p.sourceUrl) return;
    setUpdatingId(p.id);
    try {
      await api.importPluginFromUrl(p.sourceUrl);
      toast.ok('更新完成', `已重新拉取「${p.name}」`);
      await load();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '更新失败');
    } finally {
      setUpdatingId(null);
    }
  };

  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [sorting, setSorting] = useState(false);

  const handleDrop = async (targetId: string): Promise<void> => {
    if (!draggedId || draggedId === targetId) return;
    const oldIdx = plugins.findIndex((x) => x.id === draggedId);
    const newIdx = plugins.findIndex((x) => x.id === targetId);
    if (oldIdx < 0 || newIdx < 0) return;

    const next = [...plugins];
    const [moved] = next.splice(oldIdx, 1);
    next.splice(newIdx, 0, moved!);

    setPlugins(next);
    setDraggedId(null);
    setDragOverId(null);

    try {
      const res = await api.reorderPlugins(next.map((x) => x.id));
      setPlugins(res.plugins);
      toast.ok('已调整优先级');
    } catch {
      toast.error('调整优先级失败');
      void load();
    }
  };

  const autoSort = async (): Promise<void> => {
    if (plugins.length <= 1) return;
    setSorting(true);
    try {
      const next = [...plugins].sort((a, b) => {
        // 1. 启用的排在前面
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;

        // 2. 健康状态判断：连通成功的排最前，未检测的排中间，失败的排最后
        const statusScore = (p: SourcePlugin) => {
          if (!p.health) return 1;
          return p.health.ok ? 0 : 2;
        };
        const scoreA = statusScore(a);
        const scoreB = statusScore(b);
        if (scoreA !== scoreB) return scoreA - scoreB;

        // 3. 同为正常可用状态时，按延迟 (latencyMs) 从小到大升序排序
        const latA = a.health?.latencyMs ?? 999999;
        const latB = b.health?.latencyMs ?? 999999;
        if (latA !== latB) return latA - latB;

        return a.priority - b.priority;
      });

      setPlugins(next);
      const res = await api.reorderPlugins(next.map((x) => x.id));
      setPlugins(res.plugins);
      toast.ok('一键排序完成', '已根据延迟由低到高自动优化优先级');
    } catch {
      toast.error('排序失败');
      void load();
    } finally {
      setSorting(false);
    }
  };

  return (
    <>
      <Card>
        <SectionTitle
          hint="内置解析拿不到音源时会走这里。原生兼容洛雪音乐（LX Music）自定义源脚本，支持在线一键导入或手动添加。"
        action={
          <div className="flex flex-wrap items-center gap-1 sm:gap-1.5 [&>button:not(:last-child)]:px-2.5 sm:[&>button:not(:last-child)]:px-3">
            {plugins.length > 0 ? (
              <Button
                size="sm"
                variant="ghost"
                loading={testingAll}
                onClick={() => void testAll()}
                title="一键检测所有启用的音源插件连通性"
              >
                <IconRefresh size={13} className={testingAll ? 'animate-spin' : ''} />
                <span>一键检测</span>
              </Button>
            ) : null}
            {plugins.length > 1 ? (
              <Button
                size="sm"
                variant="ghost"
                loading={sorting}
                onClick={() => void autoSort()}
                title="根据延迟由低到高自动优化排序优先级"
              >
                <IconSort size={13} />
                <span>一键排序</span>
              </Button>
            ) : null}
            <Button
              size="sm"
              onClick={() => setImportUrlOpen(true)}
            >
              <IconImport size={13} />
              <span>在线导入</span>
            </Button>
            <IconButton
              size="sm"
              label="添加插件"
              onClick={() => {
                setEditing(null);
                setEditorOpen(true);
              }}
            >
              <IconPlus size={14} />
            </IconButton>
          </div>
        }
      >
        音源插件
      </SectionTitle>

      {plugins.length === 0 ? (
        <div className="text-faint px-1 py-3 text-[12px] leading-relaxed">
          还没有音源插件。支持一键在线导入网络上的洛雪音乐（LX Music）自定义源（如六音、Huibq、ikun等），
          或通过自建 HTTP 服务扩展解析。点上方「在线导入」即可粘贴音源链接使用。
        </div>
      ) : (
        <div className="space-y-1">
          {plugins.map((p) => (
            <div
              key={p.id}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData('text/plain', p.id);
                setDraggedId(p.id);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                if (dragOverId !== p.id) setDragOverId(p.id);
              }}
              onDragLeave={() => {
                if (dragOverId === p.id) setDragOverId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                void handleDrop(p.id);
              }}
              onDragEnd={() => {
                setDraggedId(null);
                setDragOverId(null);
              }}
              className={cx(
                'flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-2.5 rounded-[14px] border px-3 py-2.5 hairline transition-all duration-200',
                draggedId === p.id && 'opacity-40 scale-[0.98] border-dashed border-white/30',
                dragOverId === p.id && draggedId !== p.id && 'border-[var(--accent)] bg-[var(--accent)]/10 translate-y-0.5',
              )}
            >
              <div className="flex min-w-0 flex-1 items-start sm:items-center gap-2.5">
                <div
                  className="cursor-grab active:cursor-grabbing text-faint hover:text-[var(--text-primary)] transition-colors select-none -ml-1 mt-0.5 sm:mt-0 p-1 rounded hover:bg-[var(--glass-bg-hover)] shrink-0"
                  title="按住拖动可调整优先级"
                >
                  <IconGripVertical size={14} />
                </div>

                <div className="mt-1.5 sm:mt-0 shrink-0">
                  <Dot
                    color={
                      !p.enabled
                        ? 'var(--text-tertiary)'
                        : p.health?.ok === true
                          ? 'var(--ok)'
                          : p.health?.ok === false
                            ? 'var(--danger)'
                            : 'var(--warn)'
                    }
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="truncate-1 text-[12.5px] font-medium">{p.name}</span>
                    {p.version ? <Tag>{p.version.startsWith('v') ? p.version : `v${p.version}`}</Tag> : null}
                    <Tag>{p.kind === 'http' ? 'HTTP' : '脚本'}</Tag>
                    <Tag>优先级 {p.priority}</Tag>
                    {p.health?.latencyMs !== undefined ? (
                      <Tag
                        color={
                          !p.health.ok
                            ? 'var(--danger)'
                            : p.health.latencyMs < 800
                              ? 'var(--ok)'
                              : p.health.latencyMs < 2500
                                ? 'var(--warn)'
                                : 'var(--danger)'
                        }
                        title={`检测响应延迟: ${p.health.latencyMs}ms`}
                      >
                        {p.health.latencyMs < 1000
                          ? `${p.health.latencyMs}ms`
                          : `${(p.health.latencyMs / 1000).toFixed(1)}s`}
                      </Tag>
                    ) : null}
                    {!p.enabled ? <Tag color="var(--text-tertiary)">已停用</Tag> : null}
                  </div>
                  <div className="text-faint mt-0.5 text-[11px] break-words">
                    {p.author ? `作者 @${p.author} · ` : ''}
                    {p.platforms?.length
                      ? p.platforms.map((x) => PLATFORMS[x].short).join('、')
                      : '所有平台'}
                    {p.health
                      ? ` · 上次检测${p.health.ok ? '通过' : `失败：${p.health.message ?? ''}`}${
                          p.health.latencyMs !== undefined ? ` (${p.health.latencyMs}ms)` : ''
                        }`
                      : ' · 还没检测过'}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center justify-end gap-1.5 border-t border-[var(--glass-border)] pt-2 sm:border-0 sm:pt-0">
                <Button size="sm" loading={testing === p.id} onClick={() => void test(p.id)}>
                  测试
                </Button>
                {p.sourceUrl ? (
                  <IconButton
                    size="sm"
                    label="从源链接更新"
                    loading={updatingId === p.id}
                    onClick={() => void updateFromUrl(p)}
                  >
                    <IconRefresh size={13} />
                  </IconButton>
                ) : null}
                <IconButton
                  size="sm"
                  label="编辑"
                  onClick={() => {
                    setEditing(p);
                    setEditorOpen(true);
                  }}
                >
                  <IconPlugin size={13} />
                </IconButton>
                <IconButton size="sm" label="删除" onClick={() => setDeleteTarget({ id: p.id, name: p.name })}>
                  <IconTrash size={13} />
                </IconButton>
              </div>
            </div>
          ))}
        </div>
      )}

      </Card>

      <PluginEditor
        open={editorOpen}
        initial={editing}
        templates={templates}
        onClose={() => setEditorOpen(false)}
        onSaved={() => {
          setEditorOpen(false);
          void load();
        }}
      />

      <ImportUrlModal
        open={importUrlOpen}
        onClose={() => setImportUrlOpen(false)}
        onSuccess={() => {
          setImportUrlOpen(false);
          void load();
        }}
      />

      <ConfirmModal
        open={Boolean(deleteTarget)}
        danger
        title="删除音源插件"
        confirmText="确认删除"
        loading={deleting}
        message={
          deleteTarget ? (
            <p>
              确定要删除音源插件「<span className="font-semibold text-white">{deleteTarget.name}</span>」吗？
            </p>
          ) : null
        }
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        onConfirm={confirmRemove}
      />
    </>
  );
}

function ImportUrlModal({
  open,
  onClose,
  onSuccess,
}: {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}): React.ReactElement {
  const toast = useToast();
  type ImportMode = 'preset' | 'url' | 'code';
  const [mode, setMode] = useState<ImportMode>('preset');

  // 1. 预设模式状态
  const [proxyPrefix, setProxyPrefix] = useState('https://ghproxy.net/');
  const [selectedSourceId, setSelectedSourceId] = useState('huibq');
  const [url, setUrl] = useState(
    'https://ghproxy.net/raw.githubusercontent.com/pdone/lx-music-source/main/huibq/latest.js',
  );

  // 2. 自定义在线链接模式状态
  const [customUrl, setCustomUrl] = useState('');

  // 3. 自定义代码/本地文件模式状态
  const [code, setCode] = useState('');
  const [customName, setCustomName] = useState('');
  const [customVersion, setCustomVersion] = useState('');
  const [customAuthor, setCustomAuthor] = useState('');
  const [customDesc, setCustomDesc] = useState('');

  const [busy, setBusy] = useState(false);

  const sources = [
    {
      id: 'huibq',
      name: 'Huibq音源 (推荐)',
      file: 'huibq/latest.js',
      path: 'raw.githubusercontent.com/pdone/lx-music-source/main/huibq/latest.js',
      desc: '推荐 · 持续活跃维护，多平台极速解析',
    },
    {
      id: 'sixyin',
      name: '六音音源',
      file: 'sixyin/latest.js',
      path: 'raw.githubusercontent.com/pdone/lx-music-source/main/sixyin/latest.js',
      desc: '老牌音源，接口视其远程服务器可用性',
    },
    {
      id: 'ikun',
      name: 'ikun音源',
      file: 'ikun/latest.js',
      path: 'raw.githubusercontent.com/pdone/lx-music-source/main/ikun/latest.js',
      desc: '备用 · 响应快，支持高码率解析',
    },
    {
      id: 'juhe',
      name: '聚合API音源',
      file: 'juhe/latest.js',
      path: 'raw.githubusercontent.com/pdone/lx-music-source/main/juhe/latest.js',
      desc: '备用 · 多线路容灾备份',
    },
  ];

  const proxyOptions = [
    { label: 'ghproxy.net (推荐加速)', value: 'https://ghproxy.net/' },
    { label: 'ghproxy.cn (备用加速 1)', value: 'https://ghproxy.cn/' },
    { label: 'ghp.ci (备用加速 2)', value: 'https://ghp.ci/' },
    { label: 'GitHub 原始链接 (免代理)', value: 'https://' },
  ];

  const applyPreset = (sourceId: string, proxy: string = proxyPrefix) => {
    setSelectedSourceId(sourceId);
    setProxyPrefix(proxy);
    const item = sources.find((s) => s.id === sourceId);
    if (item) {
      setUrl(`${proxy}${item.path}`);
    }
  };

  // 从脚本内容自动解析元数据
  const parseScriptMetadata = (content: string, defaultName?: string) => {
    const nameMatch = /@name\s+([^\r\n*]+)/.exec(content);
    const verMatch = /@version\s+([^\r\n*]+)/.exec(content);
    const authorMatch = /@author\s+([^\r\n*]+)/.exec(content);
    const descMatch = /@description\s+([^\r\n*]+)/.exec(content);
    if (nameMatch?.[1]?.trim()) setCustomName(nameMatch[1].trim());
    else if (defaultName) setCustomName(defaultName);
    if (verMatch?.[1]?.trim()) setCustomVersion(verMatch[1].trim());
    if (authorMatch?.[1]?.trim()) setCustomAuthor(authorMatch[1].trim());
    if (descMatch?.[1]?.trim()) setCustomDesc(descMatch[1].trim());
  };

  // 处理本地文件上传读取
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = String(event.target?.result || '');
      setCode(content);
      const fallback = file.name.replace(/\.js$/i, '');
      parseScriptMetadata(content, fallback);
      toast.ok('已读取本地脚本', file.name);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleImport = async (): Promise<void> => {
    setBusy(true);
    try {
      if (mode === 'code') {
        const scriptContent = code.trim();
        if (!scriptContent) {
          toast.error('请输入或选择音源脚本代码');
          return;
        }
        const name = customName.trim() || '自定义音源';
        const res = await api.savePlugin({
          name,
          enabled: true,
          kind: 'script',
          script: scriptContent,
          version: customVersion.trim() || 'v1.0.0',
          author: customAuthor.trim() || '自定义',
          description: customDesc.trim() || '',
          priority: 10,
        });
        toast.ok('导入成功', `已添加「${res.plugin.name}」自定义音源`);
        onSuccess();
        return;
      }

      const targetUrl = (mode === 'url' ? customUrl : url).trim();
      if (!targetUrl) {
        toast.error('请输入音源链接');
        return;
      }

      let pluginName = '';
      try {
        const res = await api.importPluginFromUrl(targetUrl);
        pluginName = res.plugin.name;
      } catch (err) {
        const msg = (err as Error).message || '';
        if (msg.includes('没有这个接口') || msg.includes('404')) {
          const resp = await fetch(targetUrl);
          if (!resp.ok) {
            throw new Error(`无法拉取脚本 (HTTP ${resp.status})，后端服务需重启`);
          }
          const text = await resp.text();
          const nameMatch = /@name\s+([^\r\n*]+)/.exec(text);
          const verMatch = /@version\s+([^\r\n*]+)/.exec(text);
          const authorMatch = /@author\s+([^\r\n*]+)/.exec(text);
          const descMatch = /@description\s+([^\r\n*]+)/.exec(text);
          const lastSeg = targetUrl.split('/').filter(Boolean).pop()?.replace(/\.js$/i, '') || 'custom';

          const res = await api.savePlugin({
            name: nameMatch?.[1]?.trim() || `音源-${lastSeg}`,
            enabled: true,
            kind: 'script',
            script: text,
            sourceUrl: targetUrl,
            version: verMatch?.[1]?.trim(),
            author: authorMatch?.[1]?.trim(),
            description: descMatch?.[1]?.trim(),
            priority: 10,
          });
          pluginName = res.plugin.name;
        } else {
          throw err;
        }
      }

      toast.ok('导入成功', `已添加「${pluginName}」音源插件`);
      onSuccess();
    } catch (err) {
      const e = err instanceof ApiError ? err : null;
      toast.error('导入失败', e?.message ?? (err as Error).message ?? '无法拉取此脚本');
    } finally {
      setBusy(false);
    }
  };

  const currentSource = sources.find((s) => url.includes(s.file));

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="导入音源脚本"
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={
              mode === 'preset'
                ? !url.trim()
                : mode === 'url'
                  ? !customUrl.trim()
                  : !code.trim()
            }
            onClick={() => void handleImport()}
          >
            开始导入
          </Button>
        </>
      }
    >
      <div className="space-y-3.5">
        {/* 顶部模式切换选项卡 */}
        <div className="grid grid-cols-3 gap-1 rounded-[12px] bg-[var(--surface)] p-1">
          {[
            { id: 'preset', label: '常用推荐源' },
            { id: 'url', label: '自定义网络链接' },
            { id: 'code', label: '本地文件 / 源码' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setMode(tab.id as ImportMode)}
              className={cx(
                'truncate-1 rounded-[8px] px-1 py-1.5 text-center text-[11px] sm:text-[12px] font-medium transition-all',
                mode === tab.id
                  ? 'bg-[var(--panel-bg)] text-accent shadow-sm'
                  : 'text-dim hover:text-normal',
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* 模式 1: 常用推荐源 */}
        {mode === 'preset' ? (
          <div className="space-y-3">
            <div className="text-faint text-[12px] leading-relaxed">
              选择经过测试验证的常用洛雪音源，支持切换国内 CDN 加速节点以便顺利拉取。
            </div>

            <div>
              <div className="text-faint mb-1.5 flex items-center justify-between gap-2 text-[11.5px]">
                <span className="shrink-0">1. 选择音源预设</span>
                {currentSource ? (
                  <span className="text-accent truncate-1 min-w-0 font-medium">目标：{currentSource.file}</span>
                ) : null}
              </div>
              <div className="grid grid-cols-2 gap-2">
                {sources.map((s) => {
                  const active = currentSource?.id === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => applyPreset(s.id)}
                      className={cx(
                        'flex min-w-0 flex-col items-start overflow-hidden rounded-[11px] border p-2.5 text-left transition-all duration-150',
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--glass-border)] bg-[var(--panel-bg)] hover:border-[var(--glass-border-strong)]',
                      )}
                    >
                      <div className="flex w-full min-w-0 items-center justify-between gap-1">
                        <span
                          className={cx(
                            'truncate-1 text-[12.5px] font-medium',
                            active ? 'text-[var(--accent)]' : 'text-[var(--text-primary)]',
                          )}
                        >
                          {s.name}
                        </span>
                        <span className="text-faint shrink-0 font-mono text-[10px]">
                          {s.file.split('/')[0]}
                        </span>
                      </div>
                      <span className="text-faint mt-1 w-full truncate-1 text-[11px]">{s.desc}</span>
                    </button>
                  );
                })}

                {/* 自定义快捷跳转卡片 */}
                <button
                  type="button"
                  onClick={() => setMode('url')}
                  className="flex min-w-0 flex-col items-start justify-center overflow-hidden rounded-[11px] border border-dashed border-[var(--glass-border)] bg-[var(--surface)] p-2.5 text-left transition-all hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]"
                >
                  <span className="w-full truncate-1 text-[12.5px] font-medium text-accent">+ 自定义网络链接</span>
                  <span className="text-faint mt-0.5 w-full truncate-1 text-[11px]">粘贴第三方任意音源链接</span>
                </button>
              </div>
            </div>

            <div>
              <div className="text-faint mb-1 text-[11.5px]">2. 加速线路（国内访问困难时可切换）</div>
              <div className="flex flex-wrap gap-1.5">
                {proxyOptions.map((opt) => (
                  <Chip
                    key={opt.value}
                    active={proxyPrefix === opt.value}
                    onClick={() => {
                      applyPreset(selectedSourceId, opt.value);
                    }}
                  >
                    {opt.label}
                  </Chip>
                ))}
              </div>
            </div>

            <div>
              <div className="text-faint mb-1.5 flex items-center justify-between text-[11.5px]">
                <span>3. 完整音源脚本链接</span>
                {url ? (
                  <button
                    type="button"
                    onClick={() => setUrl('')}
                    className="text-accent text-[11px] hover:underline"
                  >
                    清空
                  </button>
                ) : null}
              </div>
              <Textarea
                rows={2}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://..."
                className="break-all font-mono text-[11.5px]"
                aria-label="音源在线链接"
              />
            </div>
          </div>
        ) : null}

        {/* 模式 2: 自定义在线链接 */}
        {mode === 'url' ? (
          <div className="space-y-3">
            <div className="text-faint text-[12px] leading-relaxed">
              输入任意第三方的自定义音源脚本在线链接（通常以 <code>.js</code> 结尾）。系统将实时抓取并自动提取名称、作者与版本信息。
            </div>

            <div>
              <div className="text-faint mb-1.5 flex items-center justify-between text-[11.5px]">
                <span>音源脚本在线链接 (URL)</span>
                {customUrl ? (
                  <button
                    type="button"
                    onClick={() => setCustomUrl('')}
                    className="text-accent text-[11px] hover:underline"
                  >
                    清空
                  </button>
                ) : null}
              </div>
              <Textarea
                rows={3}
                value={customUrl}
                onChange={(e) => setCustomUrl(e.target.value)}
                placeholder="https://example.com/my-source.js 或 https://raw.githubusercontent.com/..."
                className="break-all font-mono text-[12px]"
                aria-label="自定义音源在线链接"
              />
            </div>

            <div>
              <div className="text-faint mb-1 text-[11px]">若是 GitHub raw 链接，可点击一键加上加速前缀：</div>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: '使用 ghproxy.net 加速', prefix: 'https://ghproxy.net/' },
                  { label: '使用 ghproxy.cn 加速', prefix: 'https://ghproxy.cn/' },
                ].map((item) => (
                  <Button
                    key={item.prefix}
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      let cur = customUrl.trim();
                      cur = cur.replace(/^https?:\/\/(?:ghproxy\.(?:net|cn)|ghp\.ci)\//i, '');
                      if (!cur.startsWith('http')) cur = `https://${cur}`;
                      setCustomUrl(`${item.prefix}${cur.replace(/^https?:\/\//, '')}`);
                    }}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        ) : null}

        {/* 模式 3: 自定义本地文件 / 源码 */}
        {mode === 'code' ? (
          <div className="space-y-3">
            <div className="text-faint text-[12px] leading-relaxed">
              可直接上传本地电脑上的 <code>.js</code> 脚本文件，或直接在下方粘贴脚本源代码。系统会自动解析头部元数据并保存在本地插件库。
            </div>

            <div>
              <label className="flex cursor-pointer flex-col items-center justify-center rounded-[12px] border border-dashed border-[var(--glass-border-strong)] bg-[var(--surface)] p-3 text-center transition-all hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]">
                <input
                  type="file"
                  accept=".js,text/javascript,application/javascript,text/plain"
                  className="hidden"
                  onChange={handleFileUpload}
                />
                <div className="flex items-center gap-2 text-[12.5px] font-medium text-accent">
                  <IconFolder size={15} />
                  <span>点击选择本地 .js 脚本文件</span>
                </div>
                <span className="text-faint mt-1 text-[11px]">支持直接导入群文件或本地编写的音源插件</span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-2">
              <div>
                <div className="text-faint mb-1 text-[11px]">插件名称</div>
                <Input
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="例如：我的自定义音源"
                  aria-label="插件名称"
                />
              </div>
              <div>
                <div className="text-faint mb-1 text-[11px]">版本 / 作者</div>
                <div className="flex gap-1.5">
                  <Input
                    value={customVersion}
                    onChange={(e) => setCustomVersion(e.target.value)}
                    placeholder="v1.0.0"
                    aria-label="版本"
                    className="w-1/2"
                  />
                  <Input
                    value={customAuthor}
                    onChange={(e) => setCustomAuthor(e.target.value)}
                    placeholder="作者"
                    aria-label="作者"
                    className="w-1/2"
                  />
                </div>
              </div>
            </div>

            <div>
              <div className="text-faint mb-1 flex items-center justify-between text-[11px]">
                <span>脚本代码内容（JavaScript）</span>
                {code ? (
                  <span className="text-faint font-mono text-[10.5px]">
                    已输入 {(code.length / 1024).toFixed(1)} KB
                  </span>
                ) : null}
              </div>
              <Textarea
                rows={5}
                value={code}
                onChange={(e) => {
                  setCode(e.target.value);
                  parseScriptMetadata(e.target.value);
                }}
                placeholder="// 在此粘贴完整的洛雪音源脚本代码 (/*! @name ... */) ..."
                className="font-mono text-[11px]"
                aria-label="音源脚本源码"
              />
            </div>
          </div>
        ) : null}

        <div
          className="rounded-[11px] border hairline px-3 py-2 text-[11.5px] leading-relaxed text-faint"
          style={{ background: 'var(--panel-bg)' }}
        >
          提示：导入成功后，在插件列表点击「测试」可验证连通性。如果测试失败，可更换上方的加速线路重新导入。
        </div>
      </div>
    </Modal>
  );
}

function PluginEditor({
  open,
  initial,
  templates,
  onClose,
  onSaved,
}: {
  open: boolean;
  initial: SourcePlugin | null;
  templates: { name: string; description: string; preset: Omit<SourcePlugin, 'id'> }[];
  onClose: () => void;
  onSaved: () => void;
}): React.ReactElement {
  const toast = useToast();
  const [draft, setDraft] = useState<Partial<SourcePlugin>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft(initial ? { ...initial } : { ...templates[0]?.preset });
  }, [open, initial, templates]);

  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      await api.savePlugin(draft);
      toast.ok('插件已保存', '记得点「测试」确认能用');
      onSaved();
    } catch (err) {
      const e = err instanceof ApiError ? err : null;
      toast.error(e?.message ?? '保存失败', e?.hint);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={initial ? `编辑插件「${initial.name}」` : '添加音源插件'}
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
        {!initial && templates.length ? (
          <div>
            <div className="text-faint mb-1.5 text-[11.5px]">从模板开始</div>
            <div className="flex flex-wrap gap-1.5">
              {templates.map((t) => (
                <Chip
                  key={t.name}
                  active={draft.name === t.preset.name}
                  onClick={() => setDraft({ ...t.preset })}
                  title={t.description}
                >
                  {t.name}
                </Chip>
              ))}
            </div>
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <Labeled label="插件名">
            <Input
              value={draft.name ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              placeholder="我的音源服务"
              aria-label="插件名"
            />
          </Labeled>
          <Labeled label="优先级" hint="数字越小越先尝试">
            <Input
              type="number"
              value={String(draft.priority ?? 10)}
              onChange={(e) => setDraft((d) => ({ ...d, priority: Number(e.target.value) }))}
              aria-label="优先级"
            />
          </Labeled>
        </div>

        <Labeled label="类型">
          <Select
            value={draft.kind ?? 'http'}
            onChange={(v) => setDraft((d) => ({ ...d, kind: v as 'http' | 'script' }))}
            ariaLabel="插件类型"
            options={[
              { value: 'http', label: 'HTTP —— 填 URL 模板和取值路径' },
              { value: 'script', label: '脚本 —— 写一段 JS，可以算签名' },
            ]}
          />
        </Labeled>

        <Labeled label="适用平台" hint="不选表示所有平台都用它。">
          <div className="flex flex-wrap gap-1.5">
            {PLATFORM_ORDER.map((p) => {
              const on = draft.platforms?.includes(p) ?? false;
              return (
                <Chip
                  key={p}
                  active={on}
                  accent={PLATFORMS[p].color}
                  onClick={() =>
                    setDraft((d) => {
                      const list = d.platforms ?? [];
                      return { ...d, platforms: on ? list.filter((x) => x !== p) : [...list, p] };
                    })
                  }
                >
                  {PLATFORMS[p].short}
                </Chip>
              );
            })}
          </div>
        </Labeled>

        {draft.kind === 'script' ? (
          <Labeled
            label="脚本"
            hint="可用变量：track / quality / vars。可用函数：fetchJson / fetchText / md5 / sha1 / base64Encode / base64Decode / console.log。把结果 return 出来（字符串当 URL，或 { url, quality, format, headers }）。运行在受限沙箱里，没有 require、process、文件系统。"
          >
            <Textarea
              rows={12}
              value={draft.script ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, script: e.target.value }))}
              aria-label="脚本"
            />
          </Labeled>
        ) : (
          <>
            <Labeled
              label="URL 模板"
              hint="占位符：{platform} {id} {mid} {hash} {quality} {br} {title} {artist} {keyword}"
            >
              <Input
                value={draft.http?.urlTemplate ?? ''}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    http: { urlPath: 'data.url', ...d.http, urlTemplate: e.target.value },
                  }))
                }
                placeholder="https://example.com/api/url?id={id}&q={quality}"
                aria-label="URL 模板"
                className="font-mono"
              />
            </Labeled>
            <div className="grid gap-3 sm:grid-cols-2">
              <Labeled label="取值路径" hint="响应是 {&quot;data&quot;:{&quot;url&quot;:…}} 就填 data.url">
                <Input
                  value={draft.http?.urlPath ?? ''}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      http: { urlTemplate: '', ...d.http, urlPath: e.target.value },
                    }))
                  }
                  placeholder="data.url"
                  aria-label="取值路径"
                  className="font-mono"
                />
              </Labeled>
              <Labeled label="请求方法">
                <Select
                  value={draft.http?.method ?? 'GET'}
                  onChange={(v) =>
                    setDraft((d) => ({
                      ...d,
                      http: {
                        urlTemplate: '',
                        urlPath: 'data.url',
                        ...d.http,
                        method: v as 'GET' | 'POST',
                      },
                    }))
                  }
                  ariaLabel="请求方法"
                  options={[
                    { value: 'GET', label: 'GET' },
                    { value: 'POST', label: 'POST' },
                  ]}
                />
              </Labeled>
            </div>
          </>
        )}

        <div className="border-t pt-1 hairline">
          <Toggle
            checked={draft.enabled ?? true}
            onChange={(v) => setDraft((d) => ({ ...d, enabled: v }))}
            label="启用"
          />
        </div>

        <div
          className="rounded-[11px] border px-3 py-2.5 text-[11.5px] leading-relaxed"
          style={{ background: 'rgb(251 191 36 / 0.07)', borderColor: 'rgb(251 191 36 / 0.22)' }}
        >
          脚本插件相当于在本机跑一段你自己粘进来的代码，性质等同于安装一个扩展。
          只加载自己看得懂、来源可信的脚本。
        </div>
      </div>
    </Modal>
  );
}
