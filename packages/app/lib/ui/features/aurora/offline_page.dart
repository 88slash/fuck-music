import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:path/path.dart' as p;
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../data/repositories/app_config_repository.dart';
import '../../../data/repositories/download_repository.dart';
import '../../../data/repositories/library_repository.dart';
import '../../../data/repositories/player_controller.dart';
import '../../../domain/models/music_models.dart';
import '../../core/comments_sheet.dart';
import '../../core/liquid_glass.dart';
import '../../core/liquid_glass_kit.dart';
import '../../core/motion_physics.dart';
import '../../core/track_artwork.dart';

/// 离线音乐库 + 实时并发下载任务页
class OfflinePage extends StatefulWidget {
  const OfflinePage({
    super.key,
    required this.config,
    required this.downloads,
    required this.player,
    required this.library,
  });

  final AppConfigRepository config;
  final DownloadRepository downloads;
  final PlayerController player;
  final LibraryRepository library;

  @override
  State<OfflinePage> createState() => _OfflinePageState();
}

class _OfflinePageState extends State<OfflinePage> {
  int _tab = 0; // 0: 本机已下载, 1: 下载任务

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([widget.downloads, widget.player, widget.library, widget.config]),
      builder: (context, _) {
        final items = widget.downloads.downloadedTracks;
        final tasks = widget.downloads.tasks;
        final activeCount = widget.downloads.activeTaskCount;
        final totalBytes = items.fold<int>(0, (s, e) => s + e.sizeBytes);
        final bottomPad = MediaQuery.paddingOf(context).bottom;
        final hasTrack = widget.player.currentTrack != null;
        final accent = widget.config.resolvePalette(widget.player.palette).accent;

        return LayoutBuilder(
          builder: (context, constraints) {
            final wide = constraints.maxWidth >= 680;
            final hPad = wide ? 34.0 : 16.0;
            final listBottom = wide ? 124.0 : (bottomPad + (hasTrack ? 156.0 : 96.0));

            return Column(
              children: [
                Padding(
                  padding: EdgeInsets.fromLTRB(hPad, wide ? 24 : 6, hPad, 10),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      if (wide)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 14),
                          child: Row(
                            children: [
                              const Text(
                                '本机离线库',
                                style: TextStyle(
                                  color: Colors.white,
                                  fontSize: 30,
                                  fontWeight: FontWeight.w800,
                                  letterSpacing: -0.8,
                                ),
                              ),
                              if (items.isNotEmpty) ...[
                                const SizedBox(width: 12),
                                GlassBadge(
                                  icon: Icons.offline_pin_rounded,
                                  label: '${items.length} 首 · ${formatBytes(totalBytes)}',
                                ),
                              ],
                            ],
                          ),
                        ),
                      Row(
                        children: [
                          GlassTabs<int>(
                            value: _tab,
                            accent: accent,
                            height: 36,
                            onChanged: (v) => setState(() => _tab = v),
                            options: [
                              GlassTabOption(value: 0, label: '本机离线 (${items.length})'),
                              GlassTabOption(
                                value: 1,
                                label: activeCount > 0 ? '下载中 ($activeCount)' : '任务队列 (${tasks.length})',
                              ),
                            ],
                          ),
                          const Spacer(),
                          // 移动端「离线播放」按钮已在顶栏展示，桌面端在此展示；任务页统一展示「清理已完成」
                          if (wide && _tab == 0 && items.isNotEmpty)
                            GlassButton(
                              icon: Icons.play_arrow_rounded,
                              label: '离线播放',
                              style: GlassSurfaceStyle.tinted,
                              tintColor: Colors.white,
                              foregroundColor: const Color(0xFF0A0B12),
                              size: GlassButtonSize.sm,
                              onTap: () {
                                final tracks = items.map((e) => e.track).toList();
                                widget.player.playTrack(tracks.first, newQueue: tracks);
                              },
                            )
                          else if (_tab == 1 && tasks.isNotEmpty)
                            GlassButton(
                              icon: Icons.cleaning_services_rounded,
                              label: '清理已完成',
                              size: GlassButtonSize.sm,
                              onTap: widget.downloads.clearFinishedTasks,
                            ),
                        ],
                      ),
                    ],
                  ),
                ),

                if (_tab == 0)
                  Padding(
                    padding: EdgeInsets.fromLTRB(hPad, 0, hPad, 10),
                    child: LiquidGlassSurface(
                      borderRadius: BorderRadius.circular(14),
                      style: GlassSurfaceStyle.clear,
                      blur: 0,
                      showShadow: false,
                      opacity: 0.16,
                      borderOpacity: 0.22,
                      lowPower: widget.config.effectiveLowPower,
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                      child: Row(
                        children: [
                          Icon(Icons.folder_special_rounded, size: 15, color: accent.withValues(alpha: 0.85)),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              items.isNotEmpty && !wide
                                  ? '已离线 ${items.length} 首（${formatBytes(totalBytes)}）· ${_storageHint()}'
                                  : _storageHint(),
                              style: TextStyle(color: Colors.white.withValues(alpha: 0.62), fontSize: 11.8),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),

                Expanded(
                  child: _tab == 0
                      ? _buildOfflineList(items, hPad, listBottom, wide, accent)
                      : _buildTaskList(tasks, hPad, listBottom, accent),
                ),
              ],
            );
          },
        );
      },
    );
  }

  String _storageHint() {
    if (!kIsWeb && Platform.isAndroid) {
      return '下载歌曲已同步写入系统公共目录 Music/fuck-music/，文件管理器可见';
    }
    if (!kIsWeb && Platform.isIOS) {
      return '下载歌曲保存在系统「文件」App → Fuck Music → Music，支持离线直读';
    }
    return '下载歌曲保存在本机目录，离线或飞行模式时自动优先直读本地文件播放';
  }

  Widget _buildOfflineList(
    List<DownloadedTrack> items,
    double hPad,
    double listBottom,
    bool wide,
    Color accent,
  ) {
    if (items.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 400),
            child: GlassCard(
              padding: const EdgeInsets.fromLTRB(26, 30, 26, 26),
              lowPower: widget.config.effectiveLowPower,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  LiquidGlassSurface(
                    borderRadius: BorderRadius.circular(22),
                    style: GlassSurfaceStyle.liquid,
                    enableBlur: false,
                    opacity: 0.22,
                    borderOpacity: 0.34,
                    customRimColor: accent,
                    child: SizedBox(
                      width: 62,
                      height: 62,
                      child: Icon(Icons.offline_pin_outlined, size: 28, color: accent),
                    ),
                  ),
                  const SizedBox(height: 15),
                  const Text(
                    '暂无离线音频',
                    style: TextStyle(color: Colors.white, fontSize: 16.5, fontWeight: FontWeight.w800),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    '还没有离线下载的歌曲，去发现或歌单页点击下载吧',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: Colors.white.withValues(alpha: 0.54), fontSize: 13),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    }

    final allTracks = items.map((e) => e.track).toList();
    return ListView.builder(
      physics: const BouncingScrollPhysics(),
      padding: EdgeInsets.fromLTRB(hPad, 2, hPad, listBottom),
      itemExtent: 76,
      itemCount: items.length,
      itemBuilder: (context, idx) {
        final item = items[idx];
        final isCurrent = widget.player.currentTrack?.key == item.trackKey;

        return Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: SpotlightGlassCard(
            onTap: () => widget.player.playTrack(item.track, newQueue: allTracks),
            accent: accent,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            child: Row(
              children: [
                Stack(
                  alignment: Alignment.center,
                  children: [
                    TrackArtwork(url: item.track.cover, size: 46, borderRadius: 10),
                    if (isCurrent)
                      Container(
                        width: 46,
                        height: 46,
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(10),
                          color: Colors.black.withValues(alpha: 0.45),
                        ),
                        child: Center(
                          child: MiniEqualizerBars(
                            isPlaying: widget.player.isPlaying,
                            color: accent,
                            size: 14,
                          ),
                        ),
                      ),
                  ],
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        item.track.title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          color: isCurrent ? accent : Colors.white,
                          fontSize: 14.2,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(height: 3),
                      Text(
                        '${item.track.artistText}${wide && item.track.album != null && item.track.album!.isNotEmpty ? ' · ${item.track.album}' : ''} · ${item.format.toUpperCase()} · ${formatBytes(item.sizeBytes)}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: Colors.white.withValues(alpha: 0.55), fontSize: 12),
                      ),
                    ],
                  ),
                ),
                GlassButtonGroup(
                  height: 34,
                  children: [
                    GlassButtonGroupItem(
                      tooltip: '查看网易云评论',
                      icon: Icons.chat_bubble_outline_rounded,
                      onTap: () => showSongCommentsSheet(
                        context,
                        track: item.track,
                        config: widget.config,
                        accentColor: accent,
                      ),
                    ),
                    const GlassButtonGroupSeparator(height: 14),
                    GlassButtonGroupItem(
                      tooltip: (!kIsWeb && (Platform.isMacOS || Platform.isWindows)) ? '打开所在文件夹' : '分享/导出文件',
                      icon: (!kIsWeb && (Platform.isMacOS || Platform.isWindows))
                          ? Icons.folder_open_rounded
                          : Icons.ios_share_rounded,
                      onTap: () async {
                        if (!kIsWeb && (Platform.isMacOS || Platform.isWindows)) {
                          final dirUri = Uri.file(p.dirname(item.localPath));
                          await launchUrl(dirUri);
                        } else {
                          await SharePlus.instance.share(
                            ShareParams(
                              files: [XFile(item.localPath)],
                              text: item.filename,
                            ),
                          );
                        }
                      },
                    ),
                    const GlassButtonGroupSeparator(height: 14),
                    GlassButtonGroupItem(
                      tooltip: '删除本地文件',
                      icon: Icons.delete_outline_rounded,
                      onTap: () async {
                        await widget.downloads.deleteDownloaded(item.trackKey);
                        if (context.mounted) {
                          showGlassToast(
                            context,
                            '已删除本地文件：《${item.track.title}》',
                            icon: Icons.delete_outline_rounded,
                            accent: accent,
                          );
                        }
                      },
                    ),
                  ],
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _buildTaskList(List<DownloadTaskItem> tasks, double hPad, double listBottom, Color accent) {
    if (tasks.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 360),
            child: GlassCard(
              padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 24),
              lowPower: widget.config.effectiveLowPower,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.download_done_rounded, size: 32, color: accent.withValues(alpha: 0.72)),
                  const SizedBox(height: 10),
                  Text(
                    '当前没有下载任务',
                    style: TextStyle(color: Colors.white.withValues(alpha: 0.65), fontSize: 13.5, fontWeight: FontWeight.w600),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    }

    final isMobile = !kIsWeb && (Platform.isAndroid || Platform.isIOS);
    return ListView.builder(
      physics: const BouncingScrollPhysics(),
      padding: EdgeInsets.fromLTRB(hPad, 2, hPad, listBottom),
      itemCount: tasks.length,
      itemBuilder: (_, idx) {
        final t = tasks[idx];
        final isRunning = t.status == DownloadTaskStatus.downloading ||
            t.status == DownloadTaskStatus.preparing ||
            t.status == DownloadTaskStatus.queued;

        return Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: RepaintBoundary(
            child: LiquidGlassSurface(
              borderRadius: BorderRadius.circular(18),
              blur: 24,
              opacity: 0.30,
              borderOpacity: 0.20,
              enableBlur: !isMobile,
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      TrackArtwork(url: t.track.cover, size: 42, borderRadius: 9),
                      const SizedBox(width: 11),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              '${t.track.artistText} - ${t.track.title}',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600),
                            ),
                            const SizedBox(height: 3),
                            Text(
                              t.error ??
                                  '${t.message}${t.speedBps > 0 ? ' · ${formatBytes(t.speedBps)}/s' : ''}',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                color: t.status == DownloadTaskStatus.failed
                                    ? const Color(0xFFFF6B81)
                                    : t.status == DownloadTaskStatus.done
                                        ? const Color(0xFF4ADE80)
                                        : Colors.white60,
                                fontSize: 12,
                              ),
                            ),
                          ],
                        ),
                      ),
                      if (isRunning)
                        IconButton(
                          tooltip: '取消',
                          icon: const Icon(Icons.close_rounded, color: Colors.white70, size: 19),
                          onPressed: () => widget.downloads.cancelTask(t.id),
                        )
                      else if (t.status == DownloadTaskStatus.failed || t.status == DownloadTaskStatus.canceled)
                        IconButton(
                          tooltip: '重试',
                          icon: const Icon(Icons.refresh_rounded, color: Colors.white70, size: 19),
                          onPressed: () => widget.downloads.retryTask(t.id),
                        )
                      else
                        const Icon(Icons.check_circle_rounded, color: Color(0xFF4ADE80), size: 20),
                    ],
                  ),
                  if (isRunning) ...[
                    const SizedBox(height: 10),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(4),
                      child: LinearProgressIndicator(
                        value: t.status == DownloadTaskStatus.preparing ? null : t.progress,
                        minHeight: 4,
                        backgroundColor: Colors.white.withValues(alpha: 0.12),
                        color: accent,
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}
