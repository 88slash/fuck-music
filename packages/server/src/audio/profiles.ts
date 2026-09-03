import type { ConvertProfile, TargetFormat } from '@fm/shared';
import { BUILTIN_PROFILES } from '@fm/shared';
import { JsonStore } from '../core/store.js';
import { Errors } from '../core/errors.js';
import { log } from '../core/logger.js';

const logger = log.child('profiles');

/**
 * 转码预设管理。
 * 内置预设写在 shared 里（前端也要展示），用户自定义的存在这里。
 * 内置的不可删改，想调就基于它「另存为」一份新的。
 */

const store = new JsonStore<ConvertProfile[]>('profiles', () => []);

export function listProfiles(): ConvertProfile[] {
  return [...BUILTIN_PROFILES, ...store.get()];
}

export function getProfile(id: string): ConvertProfile {
  const found = listProfiles().find((p) => p.id === id);
  if (!found) {
    throw Errors.notFound(
      `没有 id 为 ${id} 的转码预设`,
      `可用的预设：${listProfiles().map((p) => p.id).join(', ')}`,
    );
  }
  return found;
}

const FORMATS: TargetFormat[] = ['mp3', 'aac', 'm4a', 'flac', 'wav', 'ogg', 'opus'];
const SAMPLE_RATES = [22050, 32000, 44100, 48000, 88200, 96000];

export function saveProfile(input: Partial<ConvertProfile>): ConvertProfile {
  if (!input.name?.trim()) throw Errors.badRequest('预设需要一个名字');
  if (!input.format || !FORMATS.includes(input.format)) {
    throw Errors.badRequest(`格式必须是这些之一：${FORMATS.join(' / ')}`);
  }
  if (input.id && BUILTIN_PROFILES.some((p) => p.id === input.id)) {
    throw Errors.badRequest(
      '内置预设不能修改',
      '把它另存为一份新预设即可：改个名字再提交就会新建。',
    );
  }

  const bitrate = input.bitrateKbps;
  if (bitrate !== undefined && (bitrate < 32 || bitrate > 512)) {
    throw Errors.badRequest('码率需要在 32 到 512 kbps 之间');
  }
  if (input.sampleRate !== undefined && !SAMPLE_RATES.includes(input.sampleRate)) {
    throw Errors.badRequest(`采样率只支持 ${SAMPLE_RATES.join(' / ')}`);
  }

  const id = input.id ?? `custom-${Date.now().toString(36)}`;
  const profile: ConvertProfile = {
    id,
    name: input.name.trim(),
    description: input.description?.trim() || '自定义预设',
    format: input.format,
    ...(bitrate !== undefined ? { bitrateKbps: bitrate } : {}),
    ...(input.vbrQuality !== undefined ? { vbrQuality: input.vbrQuality } : {}),
    ...(input.sampleRate !== undefined ? { sampleRate: input.sampleRate } : {}),
    ...(input.channels !== undefined ? { channels: input.channels } : {}),
    normalize: input.normalize ?? 'off',
    ...(input.id3Version ? { id3Version: input.id3Version } : {}),
    legacyFilenameSafe: input.legacyFilenameSafe ?? false,
    embedCover: input.embedCover ?? true,
    builtin: false,
  };

  store.update((list) => {
    const idx = list.findIndex((p) => p.id === id);
    if (idx >= 0) {
      const next = [...list];
      next[idx] = profile;
      return next;
    }
    return [...list, profile];
  });

  logger.info(`保存转码预设「${profile.name}」`);
  return profile;
}

export function deleteProfile(id: string): boolean {
  if (BUILTIN_PROFILES.some((p) => p.id === id)) {
    throw Errors.badRequest('内置预设不能删除');
  }
  const before = store.get().length;
  store.update((list) => list.filter((p) => p.id !== id));
  return store.get().length < before;
}

/**
 * 把预设翻译成一句人话直接显示在 UI 上，
 * 比让用户去读 bitrateKbps / sampleRate 这些字段友好得多。
 */
export function describeProfile(p: ConvertProfile): string {
  const parts: string[] = [p.format.toUpperCase()];

  if (p.format === 'mp3' && p.vbrQuality !== undefined) parts.push(`VBR V${p.vbrQuality}`);
  else if (p.bitrateKbps) parts.push(`${p.bitrateKbps}kbps CBR`);
  else if (p.format === 'flac' || p.format === 'wav') parts.push('无损');

  if (p.sampleRate) parts.push(`${(p.sampleRate / 1000).toFixed(1).replace('.0', '')}kHz`);
  if (p.channels === 1) parts.push('单声道');
  if (p.normalize === 'loudnorm') parts.push('音量归一化');
  else if (p.normalize === 'peak') parts.push('动态归一');
  if (p.format === 'mp3') parts.push(`ID3v2.${p.id3Version ?? '3'}`);
  if (p.embedCover === false) parts.push('无封面');
  if (p.legacyFilenameSafe) parts.push('文件名兼容模式');

  return parts.join(' · ');
}
