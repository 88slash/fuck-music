import { useEffect, useState } from 'react';
import type { AppSettings, PlatformId, Quality, SourcePlugin } from '@fm/shared';
import { PLATFORMS, PLATFORM_ORDER, QUALITY_ORDER } from '@fm/shared';
import { api, ApiError } from '../lib/api.ts';
import { useApp } from '../lib/app-context.tsx';
import {
  Button,
  Card,
  Chip,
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
import { IconFolder, IconPlugin, IconPlus, IconTrash } from '../ui/icons.tsx';

/**
 * 设置页。
 *
 * 排序按「用户最可能需要改的」来：下载行为 → 音质与匹配 → 平台 Cookie → 音源插件 → 环境。
 * Cookie 和音源插件这两块直接决定能下到多少歌，所以给了足够的说明篇幅，
 * 而不是丢一个输入框让用户自己猜。
 */

export function SettingsView(): React.ReactElement {
  const { settings, patchSettings, health, refreshHealth, theme, setTheme, profiles } = useApp();
  const toast = useToast();

  const [draft, setDraft] = useState<Partial<AppSettings>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft({});
  }, [settings]);

  if (!settings) return <Loading label="读取设置" />;

  const value = <K extends keyof AppSettings>(key: K): AppSettings[K] =>
    (draft[key] !== undefined ? draft[key] : settings[key]) as AppSettings[K];

  const set = <K extends keyof AppSettings>(key: K, v: AppSettings[K]): void => {
    setDraft((d) => ({ ...d, [key]: v }));
  };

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
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        <div className="mx-auto max-w-2xl space-y-3">
          {/* ---- 下载 ---- */}
          <Card>
            <SectionTitle hint="文件放哪、怎么命名、遇到重名怎么办。">下载</SectionTitle>

            <div className="space-y-3">
              <Labeled label="下载目录">
                <Input
                  value={value('downloadDir')}
                  onChange={(e) => set('downloadDir', e.target.value)}
                  leading={<IconFolder size={14} />}
                  placeholder="~/Music/fuck-music"
                  aria-label="下载目录"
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

          {/* ---- Cookie ---- */}
          <CookieSection settings={settings} draft={draft} setDraft={setDraft} />

          {/* ---- 音源插件 ---- */}
          <PluginSection />

          {/* ---- 环境 ---- */}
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

          <div className="flex justify-end gap-2 pb-2">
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

      {/* 有改动才出现的保存条，避免一直占位置 */}
      {dirty ? (
        <div className="glass-strong animate-fade-up mt-2 flex shrink-0 items-center justify-between gap-3 rounded-[14px] px-4 py-2.5">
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
            <div key={p} className="rounded-[11px] border hairline">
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

  const remove = async (id: string, name: string): Promise<void> => {
    if (!window.confirm(`删除音源插件「${name}」？`)) return;
    await api.deletePlugin(id).catch(() => toast.error('删除失败'));
    await load();
  };

  return (
    <Card>
      <SectionTitle
        hint="内置解析拿不到音源时会走这里。项目本身不附带任何音源，插件由你自己提供，用途和合规性也由你负责。"
        action={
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
        }
      >
        音源插件
      </SectionTitle>

      {plugins.length === 0 ? (
        <div className="text-faint px-1 py-3 text-[12px] leading-relaxed">
          还没有插件。酷狗、QQ 音乐这类平台的音频接口带签名校验，内置逻辑拿不到，
          配一个自己的解析服务就能补上。点右上角添加，里面有几个现成模板。
        </div>
      ) : (
        <div className="space-y-1">
          {plugins.map((p) => (
            <div key={p.id} className="flex items-center gap-2.5 rounded-[11px] border px-3 py-2.5 hairline">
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
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate-1 text-[12.5px]">{p.name}</span>
                  <Tag>{p.kind === 'http' ? 'HTTP' : '脚本'}</Tag>
                  <Tag>优先级 {p.priority}</Tag>
                  {!p.enabled ? <Tag color="var(--text-tertiary)">已停用</Tag> : null}
                </div>
                <div className="text-faint mt-0.5 text-[11px]">
                  {p.platforms?.length
                    ? p.platforms.map((x) => PLATFORMS[x].short).join('、')
                    : '所有平台'}
                  {p.health
                    ? ` · 上次检测${p.health.ok ? '通过' : `失败：${p.health.message ?? ''}`}`
                    : ' · 还没检测过'}
                </div>
              </div>
              <Button size="sm" loading={testing === p.id} onClick={() => void test(p.id)}>
                测试
              </Button>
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
              <IconButton size="sm" label="删除" onClick={() => void remove(p.id, p.name)}>
                <IconTrash size={13} />
              </IconButton>
            </div>
          ))}
        </div>
      )}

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
    </Card>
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
