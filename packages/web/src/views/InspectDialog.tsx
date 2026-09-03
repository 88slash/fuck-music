import { useEffect, useState } from 'react';
import type { Quality, Track } from '@fm/shared';
import { PLATFORMS, artistsToString, formatBytes, formatDuration } from '@fm/shared';
import { api, ApiError } from '../lib/api.ts';
import { Button, Dot, Loading, Modal, Tag } from '../ui/base.tsx';

/**
 * 「这首歌到底能不能下」诊断面板。
 *
 * 后端解析音源时会把每一步都记进 trail，这里把它原样摊开。
 * 用户遇到下不了的歌时，第一反应是「为什么」——
 * 与其让他去猜或者翻日志，不如直接把尝试路径摆出来。
 */

export function InspectDialog({
  track,
  onClose,
}: {
  track: Track | null;
  onClose: () => void;
}): React.ReactElement {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.resolvePreview>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [quality, setQuality] = useState<Quality>('320k');
  const [lyrics, setLyrics] = useState<string | null>(null);

  useEffect(() => {
    if (!track) {
      setResult(null);
      setError(null);
      setLyrics(null);
      return;
    }

    let alive = true;
    setLoading(true);
    setResult(null);
    setError(null);

    void api
      .resolvePreview(track, quality)
      .then((r) => {
        if (alive) setResult(r);
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof ApiError ? `${err.message}${err.hint ? `\n${err.hint}` : ''}` : String(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    // 歌词是顺带信息，失败就不显示，不打扰主流程
    void api
      .lyrics(track.platform, track.id, track.title)
      .then((r) => {
        if (alive) setLyrics(r.lyrics);
      })
      .catch(() => {});

    return () => {
      alive = false;
    };
  }, [track, quality]);

  if (!track) return <Modal open={false} onClose={onClose} title="" children={null} />;

  const meta = PLATFORMS[track.platform];

  return (
    <Modal
      open
      onClose={onClose}
      wide
      title="音源诊断"
      footer={
        <>
          <div className="mr-auto flex gap-1.5">
            {(['128k', '320k', 'flac'] as Quality[]).map((q) => (
              <Button
                key={q}
                size="sm"
                variant={quality === q ? 'primary' : 'glass'}
                onClick={() => setQuality(q)}
              >
                {q === 'flac' ? '无损' : q}
              </Button>
            ))}
          </div>
          <Button onClick={onClose}>关闭</Button>
        </>
      }
    >
      {/* 曲目头部 */}
      <div className="mb-4 flex items-start gap-3">
        {track.cover ? (
          <img
            src={track.cover}
            alt=""
            referrerPolicy="no-referrer"
            className="size-14 shrink-0 rounded-[10px] object-cover"
            style={{ background: 'var(--glass-bg)' }}
          />
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate-1 text-[14px] font-medium">{track.title}</span>
            <Tag color={meta.color}>{meta.short}</Tag>
            {track.vip ? <Tag color="var(--warn)">VIP</Tag> : null}
            {track.unavailable ? <Tag color="var(--danger)">无版权</Tag> : null}
          </div>
          <div className="text-dim mt-0.5 text-[12px]">
            {artistsToString(track.artists)}
            {track.album ? ` · ${track.album}` : ''}
          </div>
          <div className="text-faint tnum mt-0.5 text-[11.5px]">
            {formatDuration(track.durationMs)} · ID {track.id}
          </div>
        </div>
      </div>

      {loading ? (
        <Loading label={`正在按 ${quality} 试解析`} />
      ) : error ? (
        <div className="text-[12.5px] whitespace-pre-line" style={{ color: 'var(--danger)' }}>
          {error}
        </div>
      ) : result ? (
        <div className="space-y-4">
          {/* 结论 */}
          <div
            className="flex items-start gap-2.5 rounded-[12px] border px-3.5 py-3"
            style={{
              background: result.found ? 'rgb(74 222 128 / 0.08)' : 'rgb(251 191 36 / 0.08)',
              borderColor: result.found ? 'rgb(74 222 128 / 0.24)' : 'rgb(251 191 36 / 0.24)',
            }}
          >
            <span className="mt-1.5">
              <Dot color={result.found ? 'var(--ok)' : 'var(--warn)'} />
            </span>
            <div className="min-w-0 flex-1">
              {result.found && result.source ? (
                <>
                  <div className="text-[13px]">
                    能下：{result.source.quality} / {result.source.format.toUpperCase()}
                    {result.source.size ? ` · 约 ${formatBytes(result.source.size)}` : ''}
                  </div>
                  <div className="text-dim mt-1 text-[11.5px]">
                    解析方式 {result.source.resolvedBy} · 来自 {result.source.urlHost}
                  </div>
                  {result.source.matchedFrom ? (
                    <div className="text-dim mt-1 text-[11.5px]">
                      跨平台匹配到 {PLATFORMS[result.source.matchedFrom.platform].name}「
                      {result.source.matchedFrom.artists.join('/')} - {result.source.matchedFrom.title}」，
                      相似度 {(result.source.matchedFrom.score * 100).toFixed(0)}%
                    </div>
                  ) : null}
                  <div className="text-faint mt-1.5 text-[11px] leading-relaxed">
                    注意：这里只验证了能拿到地址。实际下载时还会用 ffprobe 校验时长，
                    如果平台给的是试听片段，会自动换下一个音源。
                  </div>
                </>
              ) : (
                <>
                  <div className="text-[13px]">当前所有途径都没拿到音源</div>
                  <div className="text-dim mt-1 text-[11.5px] leading-relaxed">
                    可以试：填该平台的 Cookie、在设置里加音源插件、或者把更多平台加进跨平台匹配列表。
                  </div>
                </>
              )}
            </div>
          </div>

          {/* 尝试路径 */}
          <div>
            <div className="text-faint mb-2 text-[11.5px] font-medium tracking-wide">尝试路径</div>
            <ol className="space-y-1">
              {result.trail.map((step, i) => (
                <li key={i} className="flex gap-2.5 text-[12px]">
                  <span className="text-faint tnum shrink-0 tabular-nums">{i + 1}.</span>
                  <span className="text-dim min-w-0 flex-1 leading-relaxed">{step}</span>
                </li>
              ))}
            </ol>
          </div>

          {/* 歌词 */}
          {lyrics ? (
            <div>
              <div className="text-faint mb-2 text-[11.5px] font-medium tracking-wide">
                歌词（下载时会写进文件）
              </div>
              <pre
                className="max-h-40 overflow-y-auto rounded-[10px] p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap"
                style={{ background: 'var(--glass-bg)', color: 'var(--text-secondary)' }}
              >
                {lyrics.slice(0, 1200)}
              </pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
