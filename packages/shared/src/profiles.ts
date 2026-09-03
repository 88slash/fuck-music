import type { ConvertProfile } from './types.js';

/**
 * 内置转码预设。
 *
 * 「老车」相关的几个预设针对的是车机常见的三类毛病：
 *   1. 只认 MP3 / WAV，不认 flac / m4a / opus；
 *   2. 只读 ID3v2.3，遇到 v2.4 显示空白或乱码；
 *   3. 解码器上限低，48kHz / 320k VBR 会卡顿或直接跳过，44.1kHz CBR 最稳。
 * 另外部分老机对内嵌大图封面敏感，会导致读取超时，所以给了不带封面的档位。
 */
export const BUILTIN_PROFILES: ConvertProfile[] = [
  {
    id: 'car-mp3-128',
    name: '老车 MP3 128k',
    description: '最保守：44.1kHz 立体声 CBR 128k，ID3v2.3，不嵌封面。兼容性最好，适合十年以上的车机和 U 盘播放器。',
    format: 'mp3',
    bitrateKbps: 128,
    sampleRate: 44100,
    channels: 2,
    normalize: 'loudnorm',
    id3Version: '3',
    legacyFilenameSafe: true,
    embedCover: false,
    builtin: true,
  },
  {
    id: 'car-mp3-192',
    name: '老车 MP3 192k',
    description: '兼容与音质的平衡点：44.1kHz 立体声 CBR 192k，ID3v2.3，嵌入封面。多数车机可正常显示歌名与专辑图。',
    format: 'mp3',
    bitrateKbps: 192,
    sampleRate: 44100,
    channels: 2,
    normalize: 'loudnorm',
    id3Version: '3',
    legacyFilenameSafe: true,
    embedCover: true,
    builtin: true,
  },
  {
    id: 'car-mp3-320',
    name: '车载 MP3 320k',
    description: '44.1kHz 立体声 CBR 320k，ID3v2.3。较新的车机与安卓大屏适用，音质接近无损听感。',
    format: 'mp3',
    bitrateKbps: 320,
    sampleRate: 44100,
    channels: 2,
    normalize: 'off',
    id3Version: '3',
    legacyFilenameSafe: true,
    embedCover: true,
    builtin: true,
  },
  {
    id: 'usb-mp3-mono-96',
    name: 'U 盘单声道 96k',
    description: '单声道 96k，体积极小。适合有声书、播客，或容量很小的 U 盘 / SD 卡。',
    format: 'mp3',
    bitrateKbps: 96,
    sampleRate: 44100,
    channels: 1,
    normalize: 'loudnorm',
    id3Version: '3',
    legacyFilenameSafe: true,
    embedCover: false,
    builtin: true,
  },
  {
    id: 'mp3-v0',
    name: 'MP3 VBR V0',
    description: 'LAME VBR 最高档（约 245kbps），同等体积下听感优于 CBR。播放设备较新时优先选它。',
    format: 'mp3',
    vbrQuality: 0,
    sampleRate: 44100,
    channels: 2,
    normalize: 'off',
    id3Version: '3',
    legacyFilenameSafe: false,
    embedCover: true,
    builtin: true,
  },
  {
    id: 'aac-256',
    name: 'AAC 256k (m4a)',
    description: 'AAC-LC 256k 封装为 m4a。Apple 生态与新款车机的最佳选择。',
    format: 'm4a',
    bitrateKbps: 256,
    sampleRate: 44100,
    channels: 2,
    normalize: 'off',
    legacyFilenameSafe: false,
    embedCover: true,
    builtin: true,
  },
  {
    id: 'flac-16-44',
    name: 'FLAC 16bit/44.1kHz',
    description: '无损压缩，统一重采样到 CD 规格。用于归档，或把 hi-res 降到车机能解的档位。',
    format: 'flac',
    sampleRate: 44100,
    channels: 2,
    normalize: 'off',
    legacyFilenameSafe: false,
    embedCover: true,
    builtin: true,
  },
  {
    id: 'wav-cd',
    name: 'WAV CD 规格',
    description: '16bit/44.1kHz PCM，不压缩。给只认 WAV 的老设备，或需要刻录 CD 的场景。',
    format: 'wav',
    sampleRate: 44100,
    channels: 2,
    normalize: 'off',
    legacyFilenameSafe: true,
    embedCover: false,
    builtin: true,
  },
];

export const DEFAULT_PROFILE_ID = 'car-mp3-192';

export function findProfile(
  profiles: ConvertProfile[],
  id: string | null | undefined,
): ConvertProfile | undefined {
  if (!id) return undefined;
  return profiles.find((p) => p.id === id);
}
