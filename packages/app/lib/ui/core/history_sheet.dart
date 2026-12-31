import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../data/repositories/app_config_repository.dart';
import '../../data/repositories/download_repository.dart';
import '../../data/repositories/history_repository.dart';
import '../../data/repositories/library_repository.dart';
import '../../data/repositories/player_controller.dart';
import '../../domain/models/music_models.dart';
import 'comments_sheet.dart';
import 'liquid_glass.dart';
import 'liquid_glass_kit.dart';
import 'motion_physics.dart';
import 'track_artwork.dart';

/// 移动端/快捷弹窗：烟熏液态玻璃「最近播放历史」抽屉
Future<void> showPlayHistorySheet(
  BuildContext context, {
  required HistoryRepository history,
  required AppConfigRepository config,
  required PlayerController player,
  required LibraryRepository library,
  required DownloadRepository downloads,
}) {
  return showModalBottomSheet<void>(
    context: context,
    backgroundColor: Colors.transparent,
    isScrollControlled: true,
    barrierColor: Colors.black.withValues(alpha: 0.48),
    builder: (_) => DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.78,
      maxChildSize: 0.92,
      minChildSize: 0.48,
      builder: (_, scrollCtrl) => LiquidGlassSurface(
        borderRadius: const BorderRadius.vertical(top: Radius.circular(26)),
        blur: 32,
        tint: const Color(0xFF121420),
        opacity: 0.80,
        borderOpacity: 0.24,
        lowPower: config.effectiveLowPower,
        child: SafeArea(
          top: false,
          child: _PlayHistoryBody(
            history: history,
            config: config,
            player: player,
            library: library,
            downloads: downloads,
            scrollController: scrollCtrl,
            isSheet: true,
          ),
        ),
      ),
    ),
  );
}

/// 桌面端全幅主舞台「最近播放」页面
class PlayHistoryStage extends StatelessWidget {
  const PlayHistoryStage({
    super.key,
    required this.history,
    required this.config,
    required this.player,
    required this.library,
    required this.downloads,
  });

  final HistoryRepository history;
  final AppConfigRepository config;
  final PlayerController player;
  final LibraryRepository library;
  final DownloadRepository downloads;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(34, 28, 34, 118),
      child: _PlayHistoryBody(
        history: history,
        config: config,
        player: player,
        library: library,
        downloads: downloads,
        isSheet: false,
      ),
    );
  }
}

/// 嵌入全屏播放页队列面板中的轻量播放历史列表
class PlayHistoryCompactList extends StatelessWidget {
  const PlayHistoryCompactList({
    super.key,
    required this.history,
    required this.player,
    required this.accentColor,
  });

  final HistoryRepository history;
  final PlayerController player;
  final Color accentColor;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([history, player]),
      builder: (_, _) {
        final entries = history.entries;
        if (entries.isEmpty) {
          return Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.history_rounded, size: 34, color: Colors.white.withValues(alpha: 0.24)),
                const SizedBox(height: 8),
                Text(
                  '还没有播放历史，播放几首歌就会自动记录',
                  style: TextStyle(color: Colors.white.withValues(alpha: 0.48), fontSize: 13),
                ),
              ],
            ),
          );
        }

        final tracks = entries.map((e) => e.track).toList(growable: false);
        return ListView.builder(
          physics: const BouncingScrollPhysics(),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
          itemExtent: 60,
          itemCount: entries.length,
          itemBuilder: (_, idx) {
            final entry = entries[idx];
            final t = entry.track;
            final active = player.currentTrack?.key == t.key;
            return Padding(
              padding: const EdgeInsets.only(bottom: 3),
              child: ListTile(
                dense: true,
                contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 2),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(13)),
                tileColor: active ? Colors.white.withValues(alpha: 0.11) : Colors.transparent,
                leading: TrackArtwork(url: t.cover, size: 42, borderRadius: 8),
                title: Text(
                  t.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: active ? accentColor : Colors.white,
                    fontSize: 13.6,
                    fontWeight: active ? FontWeight.w700 : FontWeight.w500,
                  ),
                ),
                subtitle: Text(
                  '${t.artistText} · ${formatRelativeTime(entry.playedAt)}${entry.playCount > 1 ? ' · ${entry.playCount}次' : ''}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(color: Colors.white54, fontSize: 11.4),
                ),
                trailing: IconButton(
                  tooltip: '下一首播放',
                  icon: const Icon(Icons.playlist_play_rounded, size: 20, color: Colors.white54),
                  onPressed: () {
                    player.playNext(t);
                    showGlassToast(context, '已设为下一首播放：《${t.title}》', icon: Icons.playlist_play_rounded, accent: accentColor);
                  },
                ),
                onTap: () => player.playTrack(t, newQueue: tracks),
              ),
            );
          },
        );
      },
    );
  }
}

class _PlayHistoryBody extends StatelessWidget {
  const _PlayHistoryBody({
    required this.history,
    required this.config,
    required this.player,
    required this.library,
    required this.downloads,
    required this.isSheet,
    this.scrollController,
  });

  final HistoryRepository history;
  final AppConfigRepository config;
  final PlayerController player;
  final LibraryRepository library;
  final DownloadRepository downloads;
  final bool isSheet;
  final ScrollController? scrollController;

  Future<void> _confirmClear(BuildContext context) async {
    final ok = await showDialog<bool>(
      context: context,
      barrierColor: Colors.black.withValues(alpha: 0.56),
      builder: (ctx) => GlassDialogFrame(
        maxWidth: 400,
        lowPower: config.effectiveLowPower,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Row(
              children: [
                Icon(Icons.delete_sweep_outlined, color: Color(0xFFFF6B81), size: 21),
                SizedBox(width: 8),
                Text('清空播放历史', style: TextStyle(color: Colors.white, fontSize: 17.5, fontWeight: FontWeight.w800)),
              ],
            ),
            const SizedBox(height: 12),
            Text(
              '确认清空全部 ${history.count} 条最近播放记录？此操作不会影响你的歌单和本机离线歌曲。',
              style: TextStyle(color: Colors.white.withValues(alpha: 0.72), fontSize: 13.5, height: 1.48),
            ),
            const SizedBox(height: 18),
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                GlassButton(
                  label: '取消',
                  size: GlassButtonSize.sm,
                  onTap: () => Navigator.pop(ctx, false),
                ),
                const SizedBox(width: 10),
                GlassButton(
                  label: '确认清空',
                  size: GlassButtonSize.sm,
                  style: GlassSurfaceStyle.tinted,
                  tintColor: const Color(0xFFFF4D6D),
                  foregroundColor: Colors.white,
                  onTap: () => Navigator.pop(ctx, true),
                ),
              ],
            ),
          ],
        ),
      ),
    );
    if (ok == true) {
      await history.clearAll();
      if (context.mounted) {
        showGlassToast(context, '已清空播放历史', icon: Icons.delete_sweep_rounded);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([history, player, downloads, library, config]),
      builder: (context, _) {
        final entries = history.entries;
        final accent = config.resolvePalette(player.palette).accent;
        final tracks = entries.map((e) => e.track).toList(growable: false);

        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (isSheet) ...[
              const SizedBox(height: 10),
              Center(
                child: Container(
                  width: 38,
                  height: 4,
                  decoration: BoxDecoration(
                    color: Colors.white.withValues(alpha: 0.24),
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
              const SizedBox(height: 12),
            ],
            Padding(
              padding: EdgeInsets.symmetric(horizontal: isSheet ? 18 : 0),
              child: Row(
                children: [
                  Container(
                    width: isSheet ? 36 : 42,
                    height: isSheet ? 36 : 42,
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(12),
                      color: accent.withValues(alpha: 0.18),
                      border: Border.all(color: accent.withValues(alpha: 0.36), width: 0.8),
                    ),
                    child: Icon(Icons.history_rounded, color: accent, size: isSheet ? 20 : 23),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '最近播放',
                          style: TextStyle(
                            color: Colors.white,
                            fontSize: isSheet ? 17.5 : 26,
                            fontWeight: FontWeight.w800,
                            letterSpacing: -0.4,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          entries.isEmpty
                              ? '记录你最近听过的每一首歌'
                              : '${entries.length} 首曲目 · 累计播放 ${history.totalPlayCount} 次',
                          style: TextStyle(
                            color: Colors.white.withValues(alpha: 0.52),
                            fontSize: 12,
                          ),
                        ),
                      ],
                    ),
                  ),
                  if (entries.isNotEmpty) ...[
                    GlassButton(
                      icon: Icons.play_arrow_rounded,
                      label: '全部播放',
                      size: GlassButtonSize.sm,
                      style: GlassSurfaceStyle.tinted,
                      tintColor: Colors.white,
                      foregroundColor: const Color(0xFF0A0B12),
                      onTap: () => player.playTrack(tracks.first, newQueue: tracks),
                    ),
                    const SizedBox(width: 6),
                    GlassButton(
                      tooltip: '清空历史',
                      icon: Icons.delete_sweep_outlined,
                      size: GlassButtonSize.sm,
                      onTap: () => _confirmClear(context),
                    ),
                  ],
                  if (isSheet)
                    IconButton(
                      visualDensity: VisualDensity.compact,
                      icon: const Icon(Icons.close_rounded, color: Colors.white54, size: 20),
                      onPressed: () => Navigator.of(context).pop(),
                    ),
                ],
              ),
            ),
            const SizedBox(height: 12),
            Divider(height: 1, color: Colors.white.withValues(alpha: 0.08)),
            Expanded(
              child: entries.isEmpty
                  ? Center(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.history_toggle_off_rounded, size: 46, color: Colors.white.withValues(alpha: 0.18)),
                          const SizedBox(height: 10),
                          Text(
                            '暂无播放历史，去听一首歌吧',
                            style: TextStyle(color: Colors.white.withValues(alpha: 0.48), fontSize: 13.5),
                          ),
                        ],
                      ),
                    )
                  : ListView.builder(
                      controller: scrollController,
                      physics: const BouncingScrollPhysics(),
                      padding: EdgeInsets.symmetric(
                        horizontal: isSheet ? 10 : 0,
                        vertical: 8,
                      ),
                      itemExtent: 66,
                      itemCount: entries.length,
                      itemBuilder: (context, idx) {
                        final entry = entries[idx];
                        final t = entry.track;
                        final isCurrent = player.currentTrack?.key == t.key;
                        final downloaded = downloads.isDownloaded(t.key);

                        return Dismissible(
                          key: ValueKey('hist_${t.key}'),
                          direction: DismissDirection.endToStart,
                          background: Container(
                            alignment: Alignment.centerRight,
                            padding: const EdgeInsets.only(right: 20),
                            margin: const EdgeInsets.symmetric(vertical: 2),
                            decoration: BoxDecoration(
                              borderRadius: BorderRadius.circular(14),
                              color: const Color(0xFFFF4D6D).withValues(alpha: 0.24),
                            ),
                            child: const Icon(Icons.delete_outline_rounded, color: Color(0xFFFF6B81), size: 20),
                          ),
                          onDismissed: (_) {
                            HapticFeedback.lightImpact();
                            history.removeEntry(t.key);
                          },
                          child: RepaintBoundary(
                            child: InkWell(
                              borderRadius: BorderRadius.circular(14),
                              onTap: () => player.playTrack(t, newQueue: tracks),
                              child: Container(
                                margin: const EdgeInsets.symmetric(vertical: 2),
                                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                                decoration: BoxDecoration(
                                  borderRadius: BorderRadius.circular(14),
                                  color: isCurrent ? Colors.white.withValues(alpha: 0.10) : Colors.transparent,
                                  border: isCurrent
                                      ? Border.all(color: accent.withValues(alpha: 0.32), width: 0.7)
                                      : null,
                                ),
                                child: Row(
                                  children: [
                                    Stack(
                                      alignment: Alignment.center,
                                      children: [
                                        TrackArtwork(url: t.cover, size: 46, borderRadius: 9),
                                        if (isCurrent)
                                          Container(
                                            width: 46,
                                            height: 46,
                                            decoration: BoxDecoration(
                                              borderRadius: BorderRadius.circular(9),
                                              color: Colors.black.withValues(alpha: 0.45),
                                            ),
                                            child: Center(
                                              child: MiniEqualizerBars(
                                                isPlaying: player.isPlaying,
                                                color: accent,
                                                size: 14,
                                              ),
                                            ),
                                          ),
                                      ],
                                    ),
                                    const SizedBox(width: 11),
                                    Expanded(
                                      child: Column(
                                        mainAxisAlignment: MainAxisAlignment.center,
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          Row(
                                            children: [
                                              Flexible(
                                                child: Text(
                                                  t.title,
                                                  maxLines: 1,
                                                  overflow: TextOverflow.ellipsis,
                                                  style: TextStyle(
                                                    color: isCurrent ? accent : Colors.white,
                                                    fontSize: 13.8,
                                                    fontWeight: isCurrent ? FontWeight.w700 : FontWeight.w600,
                                                  ),
                                                ),
                                              ),
                                              if (downloaded) ...[
                                                const SizedBox(width: 5),
                                                const Icon(Icons.offline_pin_rounded, size: 13, color: Color(0xFF4ADE80)),
                                              ],
                                              if (entry.playCount > 1) ...[
                                                const SizedBox(width: 6),
                                                Container(
                                                  padding: const EdgeInsets.symmetric(horizontal: 5.5, vertical: 1),
                                                  decoration: BoxDecoration(
                                                    borderRadius: BorderRadius.circular(6),
                                                    color: accent.withValues(alpha: 0.18),
                                                  ),
                                                  child: Text(
                                                    '${entry.playCount}次',
                                                    style: TextStyle(
                                                      color: accent,
                                                      fontSize: 9.5,
                                                      fontWeight: FontWeight.w700,
                                                    ),
                                                  ),
                                                ),
                                              ],
                                            ],
                                          ),
                                          const SizedBox(height: 2.5),
                                          Text(
                                            '${t.artistText} · ${formatRelativeTime(entry.playedAt)}',
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: TextStyle(
                                              color: Colors.white.withValues(alpha: 0.50),
                                              fontSize: 11.8,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                    IconButton(
                                      tooltip: '下一首播放',
                                      visualDensity: VisualDensity.compact,
                                      icon: const Icon(Icons.playlist_play_rounded, size: 19.5, color: Colors.white54),
                                      onPressed: () {
                                        player.playNext(t);
                                        showGlassToast(
                                          context,
                                          '已设为下一首播放：《${t.title}》',
                                          icon: Icons.playlist_play_rounded,
                                          accent: accent,
                                        );
                                      },
                                    ),
                                    IconButton(
                                      tooltip: '网易云评论',
                                      visualDensity: VisualDensity.compact,
                                      icon: const Icon(Icons.chat_bubble_outline_rounded, size: 17, color: Colors.white54),
                                      onPressed: () => showSongCommentsSheet(
                                        context,
                                        track: t,
                                        config: config,
                                        accentColor: accent,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        );
                      },
                    ),
            ),
          ],
        );
      },
    );
  }
}
