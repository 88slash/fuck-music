import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { AppSettings, ConvertProfile, PlatformId, PlatformMeta } from '@fm/shared';
import { PLATFORMS } from '@fm/shared';
import { api, type HealthInfo } from './api.ts';
import { getLocalCustomSettings, saveLocalCustomSettings } from './local-settings.ts';

/**
 * 全局只读上下文：平台能力表、环境自检、设置、转码预设。
 *
 * 这几样都是启动时拉一次、之后很少变的数据。放 Context 而不是每个视图各拉一遍，
 * 免得切换标签页时反复请求同一份东西。
 */

interface AppContextValue {
  platforms: PlatformMeta[];
  platformOrder: PlatformId[];
  health: HealthInfo | null;
  settings: AppSettings | null;
  profiles: (ConvertProfile & { summary?: string })[];
  loading: boolean;
  /** 强调色跟随当前选中的平台 */
  accent: string;
  setAccent: (color: string) => void;
  theme: 'light' | 'dark' | 'system';
  setTheme: (t: 'light' | 'dark' | 'system') => void;
  refreshHealth: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshProfiles: () => Promise<void>;
  patchSettings: (patch: Partial<AppSettings>) => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp 必须在 AppProvider 内使用');
  return ctx;
}

const DEFAULT_ACCENT = PLATFORMS.netease.color;

export function AppProvider({ children }: { children: ReactNode }): React.ReactElement {
  const [platforms, setPlatforms] = useState<PlatformMeta[]>([]);
  const [platformOrder, setPlatformOrder] = useState<PlatformId[]>([]);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [profiles, setProfiles] = useState<(ConvertProfile & { summary?: string })[]>([]);
  const [loading, setLoading] = useState(true);
  const [accent, setAccentState] = useState(DEFAULT_ACCENT);
  const [theme, setThemeState] = useState<'light' | 'dark' | 'system'>('system');

  /* ---------------- 强调色写进 CSS 变量 ---------------- */
  const setAccent = useCallback((color: string) => {
    setAccentState(color || DEFAULT_ACCENT);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--accent', accent);
    // accent-soft 用 color-mix 从 accent 派生，改一处就够
    root.style.setProperty('--accent-soft', `color-mix(in srgb, ${accent} 16%, transparent)`);
  }, [accent]);

  /* ---------------- 主题 ---------------- */
  const setTheme = useCallback((t: 'light' | 'dark' | 'system') => {
    setThemeState(t);
    localStorage.setItem('fm-theme', t);
  }, []);

  useEffect(() => {
    const stored = localStorage.getItem('fm-theme');
    if (stored === 'light' || stored === 'dark' || stored === 'system') setThemeState(stored);
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: light)');
    const apply = (): void => {
      const effective = theme === 'system' ? (media.matches ? 'light' : 'dark') : theme;
      document.documentElement.dataset['theme'] = effective;
    };
    apply();
    // 跟随系统时要监听系统切换
    if (theme === 'system') {
      media.addEventListener('change', apply);
      return () => media.removeEventListener('change', apply);
    }
    return undefined;
  }, [theme]);

  /* ---------------- 数据加载 ---------------- */

  const refreshHealth = useCallback(async () => {
    setHealth(await api.health().catch(() => null));
  }, []);

  const refreshSettings = useCallback(async () => {
    const s = await api.settings().catch(() => null);
    const local = getLocalCustomSettings();
    if (s) {
      // 客户端自定义配置优先于服务端默认配置，确保每台电脑独立
      const merged: AppSettings = { ...s, ...local };
      setSettings(merged);
      const storedTheme = local.theme || localStorage.getItem('fm-theme') || s.theme;
      if (storedTheme) setThemeState(storedTheme);
    } else if (Object.keys(local).length > 0) {
      setSettings((prev) => (prev ? { ...prev, ...local } : null));
    }
  }, []);

  const refreshProfiles = useCallback(async () => {
    const res = await api.profiles().catch(() => null);
    if (res) setProfiles(res.profiles);
  }, []);

  const patchSettings = useCallback(
    async (patch: Partial<AppSettings>) => {
      // 1. 用户自定义配置存入当前浏览器的 localStorage
      saveLocalCustomSettings(patch);

      // 2. 仅服务端的底层配置（如 cookies, credentials, proxy）才同步发往服务器
      const serverPatch: Partial<AppSettings> = {};
      if (patch.cookies) serverPatch.cookies = patch.cookies;
      if (patch.credentials) serverPatch.credentials = patch.credentials;
      if (patch.proxy !== undefined) serverPatch.proxy = patch.proxy;
      if (patch.ffmpegPath !== undefined) serverPatch.ffmpegPath = patch.ffmpegPath;
      if (patch.ytDlpPath !== undefined) serverPatch.ytDlpPath = patch.ytDlpPath;

      if (Object.keys(serverPatch).length > 0) {
        await api.patchSettings(serverPatch).catch((e) => console.warn('同步服务端配置失败', e));
      }

      await refreshSettings();
      if (patch.theme) setTheme(patch.theme);
    },
    [refreshSettings, setTheme],
  );

  useEffect(() => {
    void (async () => {
      const [p] = await Promise.all([
        api.platforms().catch(() => null),
        refreshHealth(),
        refreshSettings(),
        refreshProfiles(),
      ]);
      if (p) {
        setPlatforms(p.platforms);
        setPlatformOrder(p.order);
      } else {
        // 后端没起来也要让界面能渲染，用编译进来的静态表兜底
        setPlatformOrder(Object.keys(PLATFORMS) as PlatformId[]);
        setPlatforms(Object.values(PLATFORMS));
      }
      setLoading(false);
    })();
  }, [refreshHealth, refreshSettings, refreshProfiles]);

  const value = useMemo<AppContextValue>(
    () => ({
      platforms,
      platformOrder,
      health,
      settings,
      profiles,
      loading,
      accent,
      setAccent,
      theme,
      setTheme,
      refreshHealth,
      refreshSettings,
      refreshProfiles,
      patchSettings,
    }),
    [
      platforms,
      platformOrder,
      health,
      settings,
      profiles,
      loading,
      accent,
      setAccent,
      theme,
      setTheme,
      refreshHealth,
      refreshSettings,
      refreshProfiles,
      patchSettings,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

/** 按 id 取平台元信息，取不到就退回静态表 */
export function usePlatform(id: PlatformId): PlatformMeta {
  const { platforms } = useApp();
  return platforms.find((p) => p.id === id) ?? PLATFORMS[id];
}
