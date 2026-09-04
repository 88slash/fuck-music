import type { AppSettings } from '@fm/shared';

const LOCAL_SETTINGS_KEY = 'fm_local_user_settings';

export const USER_CONFIGURABLE_KEYS: (keyof AppSettings)[] = [
  'downloadDir',
  'convertDir',
  'filenameTemplate',
  'groupByPlaylist',
  'preferredQuality',
  'downloadConcurrency',
  'convertConcurrency',
  'retries',
  'writeTags',
  'verifyIntegrity',
  'saveCoverFile',
  'saveLyrics',
  'onExisting',
  'autoConvertProfileId',
  'theme',
  'matchPlatforms',
  'matchThreshold',
];

/** 从当前浏览器 localStorage 读取自定义配置 */
export function getLocalCustomSettings(): Partial<AppSettings> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(LOCAL_SETTINGS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Partial<AppSettings>;
  } catch (err) {
    console.error('读取本地配置失败', err);
    return {};
  }
}

/** 保存自定义配置到当前浏览器 localStorage */
export function saveLocalCustomSettings(patch: Partial<AppSettings>): Partial<AppSettings> {
  if (typeof localStorage === 'undefined') return patch;
  try {
    const current = getLocalCustomSettings();
    const next: Partial<AppSettings> = { ...current };

    for (const key of USER_CONFIGURABLE_KEYS) {
      if (key in patch) {
        // @ts-expect-error key indexing
        next[key] = patch[key];
      }
    }

    localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(next));
    return next;
  } catch (err) {
    console.error('保存本地配置失败', err);
    return patch;
  }
}
