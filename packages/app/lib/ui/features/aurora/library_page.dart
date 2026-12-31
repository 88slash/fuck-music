import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../../../data/repositories/app_config_repository.dart';
import '../../../data/repositories/download_repository.dart';
import '../../../data/repositories/library_repository.dart';
import '../../../data/repositories/player_controller.dart';
import '../../../data/services/palette_extractor.dart';
import '../../../domain/models/app_theme_mode.dart';
import '../../../domain/models/music_models.dart';
import '../../core/comments_sheet.dart';
import '../../core/liquid_glass.dart';
import '../../core/liquid_glass_kit.dart';
import '../../core/motion_physics.dart';
import '../../core/track_artwork.dart';

/// 公共弹窗工具：一键导入歌单（链接或纯文本）与新建歌单（液态玻璃弹窗 + 水滴融合 ActionButton）
Future<PlaylistRecord?> showImportPlaylistDialog(
  BuildContext context, {
  required AppConfigRepository config,
  required LibraryRepository library,
}) async {
  final ctrl = TextEditingController();
  String? errMsg;
  PlaylistRecord? result;

  await showDialog<void>(
    context: context,
    barrierColor: Colors.black.withValues(alpha: 0.56),
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, setLocal) => GlassDialogFrame(
        maxWidth: 480,
        lowPower: config.effectiveLowPower,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Row(
              children: [
                Icon(Icons.link_rounded, color: Colors.white, size: 20),
                SizedBox(width: 9),
                Text(
                  '一键导入歌单',
                  style: TextStyle(color: Colors.white, fontSize: 17.5, fontWeight: FontWeight.w800),
                ),
              ],
            ),
            const SizedBox(height: 10),
            Text(
              '粘贴网易云 / QQ 音乐 / B站 / Spotify / Apple Music 歌单链接，或直接粘贴多行「歌手 - 歌名」：',
              style: TextStyle(color: Colors.white.withValues(alpha: 0.60), fontSize: 12.5, height: 1.45),
            ),
            const SizedBox(height: 12),
            GlassInput(
              controller: ctrl,
              maxLines: 5,
              autofocus: true,
              hintText: 'https://music.163.com/playlist?id=... 或多行歌名',
            ),
            if (errMsg != null) ...[
              const SizedBox(height: 10),
              GlassBadge(
                label: errMsg!,
                icon: Icons.error_outline_rounded,
                color: const Color(0xFFFF4D6D),
              ),
            ],
            const SizedBox(height: 18),
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                GlassButton(
                  label: '取消',
                  size: GlassButtonSize.sm,
                  onTap: () => Navigator.pop(ctx),
                ),
                const SizedBox(width: 10),
                GlassActionButton(
                  label: '解析并导入',
                  pendingLabel: '正在解析…',
                  successLabel: '导入成功',
                  errorLabel: '重新导入',
                  size: GlassActionSize.sm,
                  style: GlassSurfaceStyle.tinted,
                  tintColor: Colors.white,
                  foregroundColor: const Color(0xFF0A0B12),
                  resetAfter: null,
                  onAction: () async {
                    final text = ctrl.text.trim();
                    if (text.isEmpty) {
                      setLocal(() => errMsg = '请先粘贴歌单链接或文本');
                      throw StateError('empty');
                    }
                    setLocal(() => errMsg = null);
                    try {
                      final res = await config.api.importFromInput(text);
                      result = await library.saveImportedPlaylist(res.playlist);
                      if (ctx.mounted) Navigator.pop(ctx);
                    } catch (e) {
                      setLocal(() => errMsg = e.toString());
                      rethrow;
                    }
                  },
                  onActionError: (_) {},
                ),
              ],
            ),
          ],
        ),
      ),
    ),
  );
  return result;
}

Future<PlaylistRecord?> showCreatePlaylistDialog(
  BuildContext context, {
  required LibraryRepository library,
}) async {
  final ctrl = TextEditingController();
  final name = await showDialog<String>(
    context: context,
    barrierColor: Colors.black.withValues(alpha: 0.56),
    builder: (ctx) => GlassDialogFrame(
      maxWidth: 400,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Row(
            children: [
              Icon(Icons.playlist_add_rounded, color: Colors.white, size: 21),
              SizedBox(width: 8),
              Text('新建歌单', style: TextStyle(color: Colors.white, fontSize: 17.5, fontWeight: FontWeight.w800)),
            ],
          ),
          const SizedBox(height: 14),
          GlassInput(
            controller: ctrl,
            autofocus: true,
            hintText: '输入歌单名称',
            onSubmitted: (v) => Navigator.pop(ctx, v.trim()),
          ),
          const SizedBox(height: 18),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              GlassButton(
                label: '取消',
                size: GlassButtonSize.sm,
                onTap: () => Navigator.pop(ctx),
              ),
              const SizedBox(width: 10),
              GlassButton(
                label: '创建',
                size: GlassButtonSize.sm,
                style: GlassSurfaceStyle.tinted,
                tintColor: Colors.white,
                foregroundColor: const Color(0xFF0A0B12),
                onTap: () => Navigator.pop(ctx, ctrl.text.trim()),
              ),
            ],
          ),
        ],
      ),
    ),
  );
  if (name == null || name.isEmpty) return null;
  return library.createPlaylist(name);
}

/// 歌单主视图：
/// - 桌面端由左侧侧边栏直接选中歌单，全幅独享 Apple Music / Spotify 级沉浸 Hero 大舞台；
/// - 移动端默认以 2 列等比高清封面网格展示歌单库，点入任一歌单进入通透全幅居中 Hero 详情页。
class LibraryPage extends StatefulWidget {
  const LibraryPage({
    super.key,
    required this.config,
    required this.library,
    required this.player,
    required this.downloads,
    this.externalSelectedKey,
    this.onSelectKey,
  });

  final AppConfigRepository config;
  final LibraryRepository library;
  final PlayerController player;
  final DownloadRepository downloads;
  final String? externalSelectedKey;
  final ValueChanged<String?>? onSelectKey;

  @override
  State<LibraryPage> createState() => _LibraryPageState();
}

class _LibraryPageState extends State<LibraryPage> {
  String? _localSelectedKey;

  String? get _activeKey => widget.externalSelectedKey ?? _localSelectedKey;

  void _setSelected(String? key) {
    if (widget.onSelectKey != null) {
      widget.onSelectKey!(key);
    } else {
      setState(() => _localSelectedKey = key);
    }
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([widget.library, widget.player, widget.downloads, widget.config]),
      builder: (context, _) {
        final playlists = widget.library.playlists;
        final isWide = MediaQuery.sizeOf(context).width >= 860;
        final accent = widget.config.resolvePalette(widget.player.palette).accent;

        // 桌面端：始终在宽阔主舞台全幅展示当前选中歌单（若未选默认第一张）
        if (isWide) {
          final target = (_activeKey != null ? widget.library.getByKey(_activeKey!) : null) ??
              (playlists.isNotEmpty ? playlists.first : null);
          if (target == null) {
            return _EmptyLibraryStage(
              accent: accent,
              onImport: () async {
                final created = await showImportPlaylistDialog(
                  context,
                  config: widget.config,
                  library: widget.library,
                );
                if (created != null) _setSelected(created.localKey);
              },
              onCreate: () async {
                final created = await showCreatePlaylistDialog(context, library: widget.library);
                if (created != null) _setSelected(created.localKey);
              },
            );
          }
          return PlaylistHeroStage(
            playlist: target,
            showBack: false,
            config: widget.config,
            player: widget.player,
            library: widget.library,
            downloads: widget.downloads,
            onDeleted: () => _setSelected(null),
          );
        }

        // 移动端：选中歌单进入全幅通透 Hero 详情页，否则展示 2 列大图封面网格
        final selected = _activeKey != null ? widget.library.getByKey(_activeKey!) : null;
        if (selected != null) {
          return PlaylistHeroStage(
            playlist: selected,
            showBack: true,
            onBack: () => _setSelected(null),
            config: widget.config,
            player: widget.player,
            library: widget.library,
            downloads: widget.downloads,
            onDeleted: () => _setSelected(null),
          );
        }

        return _MobileLibraryGrid(
          playlists: playlists,
          config: widget.config,
          library: widget.library,
          hasActiveTrack: widget.player.currentTrack != null,
          accent: accent,
          onSelect: _setSelected,
        );
      },
    );
  }
}

/// 移动端极简 2 列 1:1 专辑封面网格（标题与操作按钮已统一收归 AuroraShell 单行顶栏）
class _MobileLibraryGrid extends StatelessWidget {
  const _MobileLibraryGrid({
    required this.playlists,
    required this.config,
    required this.library,
    required this.hasActiveTrack,
    required this.accent,
    required this.onSelect,
  });

  final List<PlaylistRecord> playlists;
  final AppConfigRepository config;
  final LibraryRepository library;
  final bool hasActiveTrack;
  final Color accent;
  final ValueChanged<String?> onSelect;

  @override
  Widget build(BuildContext context) {
    if (playlists.isEmpty) {
      return _EmptyLibraryStage(
        accent: accent,
        onImport: () async {
          final p = await showImportPlaylistDialog(context, config: config, library: library);
          if (p != null) onSelect(p.localKey);
        },
        onCreate: () async {
          final p = await showCreatePlaylistDialog(context, library: library);
          if (p != null) onSelect(p.localKey);
        },
      );
    }

    final bottomPad = MediaQuery.paddingOf(context).bottom + (hasActiveTrack ? 156.0 : 96.0);

    return GridView.builder(
      physics: const BouncingScrollPhysics(),
      padding: EdgeInsets.fromLTRB(16, 8, 16, bottomPad),
      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
        crossAxisCount: 2,
        childAspectRatio: 0.70,
        mainAxisSpacing: 16,
        crossAxisSpacing: 14,
      ),
      itemCount: playlists.length,
      itemBuilder: (_, idx) {
        final pl = playlists[idx];
        return RepaintBoundary(
          child: TactilePress(
            onTap: () => onSelect(pl.localKey),
            pressedScale: 0.96,
            child: LiquidGlassSurface(
              borderRadius: BorderRadius.circular(18),
              style: GlassSurfaceStyle.hybrid,
              tint: const Color(0xFF141828),
              opacity: 0.22,
              borderOpacity: 0.22,
              blur: 0,
              showShadow: false,
              lowPower: config.effectiveLowPower,
              padding: const EdgeInsets.all(7),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  AspectRatio(
                    aspectRatio: 1,
                    child: LayoutBuilder(
                      builder: (_, c) => Stack(
                        fit: StackFit.expand,
                        children: [
                          TrackArtwork(
                            url: pl.effectiveCover,
                            size: c.maxWidth,
                            borderRadius: 13,
                            highRes: false,
                          ),
                          Positioned(
                            right: 6,
                            bottom: 6,
                            child: GlassBadge(
                              label: '${pl.tracks.length}首',
                              compact: true,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 7),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 2),
                    child: Text(
                      pl.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        color: Colors.white,
                        fontSize: 13.6,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                  const SizedBox(height: 2),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 2),
                    child: Text(
                      pl.platform == 'local' ? '自建歌单' : pl.platform.toUpperCase(),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: Colors.white.withValues(alpha: 0.48), fontSize: 11.2),
                    ),
                  ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}

/// Apple Music / Spotify 旗舰级歌单沉浸 Hero 舞台 + 专业音轨表格
class PlaylistHeroStage extends StatefulWidget {
  const PlaylistHeroStage({
    super.key,
    required this.playlist,
    required this.showBack,
    this.onBack,
    required this.config,
    required this.player,
    required this.library,
    required this.downloads,
    this.onDeleted,
  });

  final PlaylistRecord playlist;
  final bool showBack;
  final VoidCallback? onBack;
  final AppConfigRepository config;
  final PlayerController player;
  final LibraryRepository library;
  final DownloadRepository downloads;
  final VoidCallback? onDeleted;

  @override
  State<PlaylistHeroStage> createState() => _PlaylistHeroStageState();
}

class _PlaylistHeroStageState extends State<PlaylistHeroStage> {
  final TextEditingController _filterCtrl = TextEditingController();
  String _filter = '';
  DynamicPalette _heroPalette = DynamicPalette.defaultAurora;
  String? _loadedCover;

  // 缓存过滤列表与总时长，彻底消除千首歌单每次重建时 O(N) 重复扫描与分配
  PlaylistRecord? _cacheForPlaylist;
  String _cacheForFilter = '';
  List<Track> _cachedFilteredTracks = const [];
  int _cachedTotalMin = 0;

  void _syncDerivedTrackCaches() {
    final pl = widget.playlist;
    final q = _filter.trim().toLowerCase();
    if (identical(_cacheForPlaylist, pl) && _cacheForFilter == q) return;
    if (!identical(_cacheForPlaylist, pl)) {
      final totalMs = pl.tracks.fold<int>(0, (s, t) => s + (t.durationMs ?? 0));
      _cachedTotalMin = (totalMs / 60000).round();
    }
    _cacheForPlaylist = pl;
    _cacheForFilter = q;
    if (q.isEmpty) {
      _cachedFilteredTracks = pl.tracks;
    } else {
      _cachedFilteredTracks = pl.tracks.where((t) {
        return t.title.toLowerCase().contains(q) ||
            t.artistText.toLowerCase().contains(q) ||
            (t.album?.toLowerCase().contains(q) ?? false);
      }).toList();
    }
  }

  @override
  void initState() {
    super.initState();
    _syncDerivedTrackCaches();
    _loadHeroColor();
  }

  @override
  void didUpdateWidget(covariant PlaylistHeroStage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.playlist.localKey != widget.playlist.localKey ||
        oldWidget.playlist.effectiveCover != widget.playlist.effectiveCover) {
      _filterCtrl.clear();
      _filter = '';
      _loadHeroColor();
    }
    _syncDerivedTrackCaches();
  }

  Future<void> _loadHeroColor() async {
    if (widget.config.effectiveLowPower && !widget.config.visualTheme.usesCoverAccent) return;
    final url = widget.playlist.effectiveCover;
    if (url == _loadedCover) return;
    _loadedCover = url;
    final pal = await PaletteExtractor.extractFromUrl(url);
    if (mounted && _loadedCover == url) {
      setState(() => _heroPalette = pal);
    }
  }

  @override
  void dispose() {
    _filterCtrl.dispose();
    super.dispose();
  }

  List<Track> get _filteredTracks {
    _syncDerivedTrackCaches();
    return _cachedFilteredTracks;
  }

  Future<void> _confirmDeletePlaylist(PlaylistRecord pl) async {
    final ok = await showDialog<bool>(
      context: context,
      barrierColor: Colors.black.withValues(alpha: 0.56),
      builder: (ctx) => GlassDialogFrame(
        maxWidth: 400,
        lowPower: widget.config.effectiveLowPower,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Row(
              children: [
                Icon(Icons.delete_outline_rounded, color: Color(0xFFFF6B81), size: 21),
                SizedBox(width: 8),
                Text('删除歌单', style: TextStyle(color: Colors.white, fontSize: 17.5, fontWeight: FontWeight.w800)),
              ],
            ),
            const SizedBox(height: 12),
            Text(
              '确认删除「${pl.name}」（共 ${pl.tracks.length} 首）？此操作不会删除已离线下载到本机的音频文件。',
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
                  label: '确认删除',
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
      await widget.library.deletePlaylist(pl.localKey);
      widget.onDeleted?.call();
    }
  }

  @override
  Widget build(BuildContext context) {
    final pl = widget.playlist;
    final tracks = _filteredTracks;
    final totalMin = _cachedTotalMin;
    final topPad = MediaQuery.paddingOf(context).top;
    final bottomPad = MediaQuery.paddingOf(context).bottom;
    final hasTrack = widget.player.currentTrack != null;
    final isMac = !kIsWeb && Platform.isMacOS;
    final activeAccent = widget.config.resolvePalette(widget.player.palette).accent;

    return LayoutBuilder(
      builder: (context, constraints) {
        final isTableLayout = constraints.maxWidth >= 680;
        final listBottom = isTableLayout ? 124.0 : (bottomPad + (hasTrack ? 156.0 : 96.0));

        final visualTheme = widget.config.visualTheme;
        final heroPal = visualTheme.resolvePalette(_heroPalette);
        return CustomScrollView(
          physics: const BouncingScrollPhysics(),
          slivers: [
            SliverToBoxAdapter(
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 600),
                curve: Curves.easeOutCubic,
                decoration: BoxDecoration(
                  gradient: visualTheme == PlayerVisualTheme.oledPureInk
                      ? null
                      : LinearGradient(
                          begin: Alignment.topCenter,
                          end: Alignment.bottomCenter,
                          colors: [
                            heroPal.secondary.withValues(alpha: 0.40),
                            heroPal.primary.withValues(alpha: 0.14),
                            Colors.transparent,
                          ],
                          stops: const [0.0, 0.56, 1.0],
                        ),
                ),
                padding: EdgeInsets.fromLTRB(
                  isTableLayout ? 34 : 18,
                  widget.showBack ? (topPad + 8) : (isMac ? 38 : 28),
                  isTableLayout ? 34 : 18,
                  isTableLayout ? 22 : 16,
                ),
                child: isTableLayout
                    ? _buildDesktopHeroContent(pl, tracks, totalMin)
                    : _buildMobileHeroContent(pl, tracks, totalMin),
              ),
            ),

            // 桌面端专业音轨表头
            if (isTableLayout && tracks.isNotEmpty)
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(34, 0, 34, 6),
                  child: Column(
                    children: [
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                        child: Row(
                          children: [
                            SizedBox(
                              width: 36,
                              child: Text(
                                '#',
                                style: TextStyle(color: Colors.white.withValues(alpha: 0.38), fontSize: 12),
                              ),
                            ),
                            Expanded(
                              flex: 6,
                              child: Text(
                                '标题',
                                style: TextStyle(color: Colors.white.withValues(alpha: 0.38), fontSize: 12),
                              ),
                            ),
                            Expanded(
                              flex: 4,
                              child: Text(
                                '专辑',
                                style: TextStyle(color: Colors.white.withValues(alpha: 0.38), fontSize: 12),
                              ),
                            ),
                            const SizedBox(width: 188),
                            SizedBox(
                              width: 48,
                              child: Text(
                                '时长',
                                textAlign: TextAlign.right,
                                style: TextStyle(color: Colors.white.withValues(alpha: 0.38), fontSize: 12),
                              ),
                            ),
                          ],
                        ),
                      ),
                      Divider(height: 1, color: Colors.white.withValues(alpha: 0.06)),
                    ],
                  ),
                ),
              ),

            if (tracks.isEmpty)
              SliverFillRemaining(
                hasScrollBody: false,
                child: Center(
                  child: Text(
                    _filter.isEmpty ? '歌单内暂无歌曲' : '没有匹配的歌曲',
                    style: TextStyle(color: Colors.white.withValues(alpha: 0.45)),
                  ),
                ),
              )
            else
              SliverPadding(
                padding: EdgeInsets.fromLTRB(
                  isTableLayout ? 30 : 12,
                  4,
                  isTableLayout ? 30 : 12,
                  listBottom,
                ),
                // SliverFixedExtentList 跳过离屏千首行高测量，快速拖动 1000+ 首大歌单 O(1) 满帧不掉帧
                sliver: SliverFixedExtentList.builder(
                  itemExtent: isTableLayout ? 62 : 64,
                  itemCount: tracks.length,
                  itemBuilder: (_, idx) {
                    final track = tracks[idx];
                    final isCurrent = widget.player.currentTrack?.key == track.key;
                    final dlTask = widget.downloads.activeTaskFor(track.key);
                    return StudioTrackRow(
                      index: idx + 1,
                      track: track,
                      tableMode: isTableLayout,
                      isCurrent: isCurrent,
                      isPlaying: isCurrent && widget.player.isPlaying,
                      downloaded: widget.downloads.isDownloaded(track.key),
                      downloadProgress: dlTask?.progress,
                      liked: widget.library.isFavorite(track),
                      accentColor: activeAccent,
                      onTap: () => widget.player.playTrack(track, newQueue: tracks),
                      onPlayNext: () {
                        widget.player.playNext(track);
                        showGlassToast(
                          context,
                          '已设为下一首播放：《${track.title}》',
                          icon: Icons.playlist_play_rounded,
                          accent: activeAccent,
                        );
                      },
                      onToggleLike: () => widget.library.toggleFavorite(track),
                      onDownload: () => widget.downloads.enqueueTracks([track], playlistName: pl.name),
                      onRemove: () => widget.library.removeTrack(pl.localKey, track.key),
                      onShowComments: () => showSongCommentsSheet(
                        context,
                        track: track,
                        config: widget.config,
                        accentColor: activeAccent,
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

  /// 移动端 Apple Music 级居中沉浸 Hero（大图封面居中 + 整齐单行按钮，告别狭小横排挤换行）
  Widget _buildMobileHeroContent(PlaylistRecord pl, List<Track> tracks, int totalMin) {
    final canDelete = pl.localKey != LibraryRepository.favoritesKey;
    return Column(
      children: [
        // 顶行：液态玻璃返回胶囊 + 删除歌单按钮
        Row(
          children: [
            if (widget.showBack)
              GlassButton(
                icon: Icons.arrow_back_ios_new_rounded,
                label: '歌单',
                size: GlassButtonSize.sm,
                style: GlassSurfaceStyle.hybrid,
                onTap: widget.onBack,
              ),
            const Spacer(),
            if (canDelete)
              GlassButton(
                icon: Icons.delete_outline_rounded,
                size: GlassButtonSize.sm,
                style: GlassSurfaceStyle.hybrid,
                tooltip: '删除歌单',
                onTap: () => _confirmDeletePlaylist(pl),
              ),
          ],
        ),
        const SizedBox(height: 14),
        LiquidGlassSurface(
          borderRadius: BorderRadius.circular(25),
          style: GlassSurfaceStyle.clear,
          blur: 10,
          tint: _heroPalette.accent,
          opacity: 0.14,
          borderOpacity: 0.34,
          squircle: false,
          lowPower: widget.config.effectiveLowPower,
          padding: const EdgeInsets.all(5),
          child: TrackArtwork(
            url: pl.effectiveCover,
            size: 184,
            borderRadius: 20,
            glowColor: _heroPalette.accent,
            highRes: true,
          ),
        ),
        const SizedBox(height: 16),
        Text(
          pl.name,
          maxLines: 2,
          textAlign: TextAlign.center,
          overflow: TextOverflow.ellipsis,
          style: const TextStyle(
            color: Colors.white,
            fontSize: 21.5,
            fontWeight: FontWeight.w800,
            height: 1.18,
            letterSpacing: -0.5,
          ),
        ),
        const SizedBox(height: 6),
        Text(
          '${pl.platform == 'local' ? '自建歌单' : pl.platform.toUpperCase()} · ${pl.tracks.length} 首${totalMin > 0 ? ' · 约 $totalMin 分钟' : ''}',
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(
            color: Colors.white.withValues(alpha: 0.58),
            fontSize: 12,
            fontWeight: FontWeight.w600,
          ),
        ),
        const SizedBox(height: 16),
        // 单行等宽液态玻璃主操作栏
        Row(
          children: [
            Expanded(
              child: GlassButton(
                icon: Icons.play_arrow_rounded,
                label: '播放全部',
                style: GlassSurfaceStyle.tinted,
                tintColor: Colors.white,
                foregroundColor: const Color(0xFF0A0B12),
                size: GlassButtonSize.md,
                fullWidth: true,
                onTap: tracks.isEmpty
                    ? null
                    : () => widget.player.playTrack(tracks.first, newQueue: tracks),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: GlassButton(
                icon: Icons.shuffle_rounded,
                label: '随机播放',
                style: GlassSurfaceStyle.hybrid,
                size: GlassButtonSize.md,
                fullWidth: true,
                onTap: tracks.isEmpty
                    ? null
                    : () {
                        final shuffled = List<Track>.from(tracks)..shuffle();
                        widget.player.playTrack(shuffled.first, newQueue: shuffled);
                      },
              ),
            ),
            const SizedBox(width: 10),
            GlassButton(
              tooltip: '全部下载到本机',
              icon: Icons.download_rounded,
              style: GlassSurfaceStyle.hybrid,
              size: GlassButtonSize.md,
              onTap: tracks.isEmpty
                  ? null
                  : () {
                      widget.downloads.enqueueTracks(tracks, playlistName: pl.name);
                      showGlassToast(
                        context,
                        '已将 ${tracks.length} 首歌曲加入本机下载队列',
                        icon: Icons.download_rounded,
                      );
                    },
            ),
          ],
        ),
        const SizedBox(height: 14),
        _buildFilterField(pl, isTableLayout: false),
      ],
    );
  }

  /// 桌面端横排 Apple Music Hero
  Widget _buildDesktopHeroContent(PlaylistRecord pl, List<Track> tracks, int totalMin) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            LiquidGlassSurface(
              borderRadius: BorderRadius.circular(22),
              style: GlassSurfaceStyle.clear,
              blur: 10,
              tint: _heroPalette.accent,
              opacity: 0.14,
              borderOpacity: 0.34,
              squircle: false,
              lowPower: widget.config.effectiveLowPower,
              padding: const EdgeInsets.all(5),
              child: TrackArtwork(
                url: pl.effectiveCover,
                size: 186,
                borderRadius: 17,
                glowColor: _heroPalette.accent,
                highRes: true,
              ),
            ),
            const SizedBox(width: 26),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  Text(
                    '${pl.platform == 'local' ? 'LOCAL' : pl.platform.toUpperCase()} PLAYLIST · ${pl.tracks.length} TRACKS${totalMin > 0 ? ' · $totalMin MIN' : ''}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: Colors.white.withValues(alpha: 0.65),
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 1.3,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    pl.name,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      color: Colors.white,
                      fontSize: 34,
                      fontWeight: FontWeight.w800,
                      height: 1.12,
                      letterSpacing: -0.9,
                    ),
                  ),
                  const SizedBox(height: 20),
                  Wrap(
                    spacing: 10,
                    runSpacing: 8,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      GlassButton(
                        icon: Icons.play_arrow_rounded,
                        label: '播放全部',
                        style: GlassSurfaceStyle.tinted,
                        tintColor: Colors.white,
                        foregroundColor: const Color(0xFF0A0B12),
                        size: GlassButtonSize.md,
                        onTap: tracks.isEmpty
                            ? null
                            : () => widget.player.playTrack(tracks.first, newQueue: tracks),
                      ),
                      GlassButton(
                        icon: Icons.shuffle_rounded,
                        label: '随机',
                        style: GlassSurfaceStyle.hybrid,
                        size: GlassButtonSize.md,
                        onTap: tracks.isEmpty
                            ? null
                            : () {
                                final shuffled = List<Track>.from(tracks)..shuffle();
                                widget.player.playTrack(shuffled.first, newQueue: shuffled);
                              },
                      ),
                      GlassActionButton(
                        label: '全部下载',
                        pendingLabel: '入队中…',
                        successLabel: '已加入队列',
                        icon: Icons.download_rounded,
                        size: GlassActionSize.md,
                        style: GlassSurfaceStyle.hybrid,
                        enabled: tracks.isNotEmpty,
                        onAction: () async {
                          widget.downloads.enqueueTracks(tracks, playlistName: pl.name);
                          showGlassToast(
                            context,
                            '已将 ${tracks.length} 首歌曲加入本机下载队列',
                            icon: Icons.download_rounded,
                          );
                        },
                      ),
                      if (pl.localKey != LibraryRepository.favoritesKey)
                        GlassButton(
                          tooltip: '删除歌单',
                          icon: Icons.delete_outline_rounded,
                          size: GlassButtonSize.md,
                          style: GlassSurfaceStyle.hybrid,
                          onTap: () => _confirmDeletePlaylist(pl),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
        const SizedBox(height: 20),
        _buildFilterField(pl, isTableLayout: true),
      ],
    );
  }

  Widget _buildFilterField(PlaylistRecord pl, {required bool isTableLayout}) {
    final activeAccent = widget.config.resolvePalette(widget.player.palette).accent;
    return SizedBox(
      width: isTableLayout ? 328 : double.infinity,
      child: GlassInput(
        controller: _filterCtrl,
        onChanged: (v) => setState(() => _filter = v),
        hintText: '在 ${pl.tracks.length} 首歌中筛选歌名 / 歌手 / 专辑…',
        prefixIcon: Icons.search_rounded,
        accent: activeAccent,
        borderRadius: 15,
        suffix: _filter.isNotEmpty
            ? IconButton(
                icon: const Icon(Icons.close_rounded, size: 15, color: Colors.white54),
                onPressed: () {
                  _filterCtrl.clear();
                  setState(() => _filter = '');
                },
              )
            : null,
      ),
    );
  }
}

/// Apple Music / Spotify 唱片级精致曲目行（桌面表格态悬停出播放键与操作按钮，移动端紧凑防溢出）
class StudioTrackRow extends StatefulWidget {
  const StudioTrackRow({
    super.key,
    required this.index,
    required this.track,
    required this.tableMode,
    required this.isCurrent,
    required this.isPlaying,
    required this.downloaded,
    this.downloadProgress,
    required this.liked,
    required this.accentColor,
    required this.onTap,
    required this.onToggleLike,
    required this.onDownload,
    this.onPlayNext,
    this.onRemove,
    this.onAddToPlaylist,
    this.onInspect,
    this.onShowComments,
  });

  final int index;
  final Track track;
  final bool tableMode;
  final bool isCurrent;
  final bool isPlaying;
  final bool downloaded;
  final double? downloadProgress;
  final bool liked;
  final Color accentColor;
  final VoidCallback onTap;
  final VoidCallback onToggleLike;
  final VoidCallback onDownload;
  final VoidCallback? onPlayNext;
  final VoidCallback? onRemove;
  final VoidCallback? onAddToPlaylist;
  final VoidCallback? onInspect;
  final VoidCallback? onShowComments;

  @override
  State<StudioTrackRow> createState() => _StudioTrackRowState();
}

class _StudioTrackRowState extends State<StudioTrackRow> {
  bool _hovered = false;

  @override
  Widget build(BuildContext context) {
    final t = widget.track;
    final showActions = !widget.tableMode ||
        _hovered ||
        widget.isCurrent ||
        widget.liked ||
        widget.downloaded ||
        widget.downloadProgress != null;

    final actionsRow = Row(
      mainAxisSize: MainAxisSize.min,
      mainAxisAlignment: MainAxisAlignment.end,
      children: [
        HeartBurstButton(
          liked: widget.liked,
          onToggle: widget.onToggleLike,
          size: 17,
          inactiveColor: Colors.white38,
        ),
        if (widget.downloadProgress != null)
          SizedBox(
            width: 30,
            height: 30,
            child: Center(
              child: SizedBox(
                width: 16,
                height: 16,
                child: CircularProgressIndicator(
                  value: widget.downloadProgress! > 0 ? widget.downloadProgress : null,
                  strokeWidth: 2,
                  color: widget.accentColor,
                ),
              ),
            ),
          )
        else
          IconButton(
            visualDensity: VisualDensity.compact,
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints(minWidth: 30, minHeight: 30),
            style: const ButtonStyle(tapTargetSize: MaterialTapTargetSize.shrinkWrap),
            icon: Icon(
              widget.downloaded ? Icons.download_done_rounded : Icons.download_rounded,
              size: 17,
              color: widget.downloaded ? const Color(0xFF4ADE80) : Colors.white54,
            ),
            tooltip: widget.downloaded ? '已下载到本机' : '下载到本机',
            onPressed: widget.onDownload,
          ),
        if (widget.tableMode && widget.onPlayNext != null)
          IconButton(
            visualDensity: VisualDensity.compact,
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
            style: const ButtonStyle(tapTargetSize: MaterialTapTargetSize.shrinkWrap),
            icon: Icon(
              Icons.playlist_play_rounded,
              size: 18,
              color: Colors.white.withValues(alpha: 0.48),
            ),
            tooltip: '下一首播放',
            onPressed: widget.onPlayNext,
          ),
        if (widget.tableMode && widget.onShowComments != null)
          IconButton(
            visualDensity: VisualDensity.compact,
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
            style: const ButtonStyle(tapTargetSize: MaterialTapTargetSize.shrinkWrap),
            icon: Icon(
              Icons.chat_bubble_outline_rounded,
              size: 15.5,
              color: Colors.white.withValues(alpha: 0.48),
            ),
            tooltip: '查看网易云评论',
            onPressed: widget.onShowComments,
          ),
        if (widget.tableMode && widget.onRemove != null)
          IconButton(
            visualDensity: VisualDensity.compact,
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
            style: const ButtonStyle(tapTargetSize: MaterialTapTargetSize.shrinkWrap),
            icon: Icon(
              Icons.remove_circle_outline_rounded,
              size: 16,
              color: Colors.white.withValues(alpha: 0.34),
            ),
            tooltip: '从歌单移除',
            onPressed: widget.onRemove,
          )
        else if (widget.onPlayNext != null ||
            widget.onShowComments != null ||
            widget.onRemove != null ||
            widget.onAddToPlaylist != null ||
            widget.onInspect != null)
          PopupMenuButton<String>(
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
            icon: Icon(Icons.more_horiz_rounded, color: Colors.white.withValues(alpha: 0.52), size: 18),
            color: const Color(0xFF141826),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(16),
              side: BorderSide(color: Colors.white.withValues(alpha: 0.16)),
            ),
            onSelected: (v) {
              if (v == 'next') widget.onPlayNext?.call();
              if (v == 'comments') widget.onShowComments?.call();
              if (v == 'add') widget.onAddToPlaylist?.call();
              if (v == 'inspect') widget.onInspect?.call();
              if (v == 'remove') widget.onRemove?.call();
            },
            itemBuilder: (_) => [
              if (widget.onPlayNext != null)
                const PopupMenuItem(
                  value: 'next',
                  child: Text('下一首播放', style: TextStyle(color: Colors.white)),
                ),
              if (widget.onShowComments != null)
                const PopupMenuItem(
                  value: 'comments',
                  child: Text('网易云热评', style: TextStyle(color: Colors.white)),
                ),
              if (widget.onAddToPlaylist != null)
                const PopupMenuItem(
                  value: 'add',
                  child: Text('加入歌单', style: TextStyle(color: Colors.white)),
                ),
              if (widget.onInspect != null)
                const PopupMenuItem(
                  value: 'inspect',
                  child: Text('音源诊断', style: TextStyle(color: Colors.white)),
                ),
              if (widget.onRemove != null)
                const PopupMenuItem(
                  value: 'remove',
                  child: Text('从歌单移除', style: TextStyle(color: Color(0xFFFF6B81))),
                ),
            ],
          ),
      ],
    );

    final isMobile = !kIsWeb && (Platform.isAndroid || Platform.isIOS);
    final rowDecoration = BoxDecoration(
      borderRadius: BorderRadius.circular(14),
      gradient: (!isMobile && _hovered)
          ? LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [
                Colors.white.withValues(alpha: 0.11),
                Colors.white.withValues(alpha: 0.045),
              ],
            )
          : null,
      border: (!isMobile && _hovered)
          ? Border.all(
              color: Colors.white.withValues(alpha: 0.16),
              width: 0.75,
            )
          : null,
    );
    final rowPadding = EdgeInsets.symmetric(
      horizontal: widget.tableMode ? 12 : 8,
      vertical: widget.tableMode ? 8 : 7,
    );

    final rowContent = Row(
      crossAxisAlignment: CrossAxisAlignment.center,
      children: [
        if (widget.tableMode)
          SizedBox(
            width: 36,
            child: widget.isCurrent
                ? Align(
                    alignment: Alignment.centerLeft,
                    child: MiniEqualizerBars(
                      isPlaying: widget.isPlaying,
                      color: widget.accentColor,
                      size: 14,
                    ),
                  )
                : (!isMobile && _hovered)
                    ? const Align(
                        alignment: Alignment.centerLeft,
                        child: Icon(Icons.play_arrow_rounded, color: Colors.white, size: 19),
                      )
                    : Text(
                        widget.index.toString().padLeft(2, '0'),
                        style: TextStyle(
                          color: Colors.white.withValues(alpha: 0.34),
                          fontSize: 12.5,
                          fontFeatures: const [FontFeature.tabularFigures()],
                        ),
                      ),
          ),

        // 封面 + 歌名/歌手
        Expanded(
          flex: 6,
          child: Row(
            children: [
              Stack(
                alignment: Alignment.center,
                children: [
                  TrackArtwork(
                    url: t.cover,
                    size: widget.tableMode ? 42 : 46,
                    borderRadius: 8,
                  ),
                  if (!widget.tableMode && widget.isCurrent)
                    Container(
                      width: 46,
                      height: 46,
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(8),
                        color: Colors.black.withValues(alpha: 0.45),
                      ),
                      child: Center(
                        child: MiniEqualizerBars(
                          isPlaying: widget.isPlaying,
                          color: widget.accentColor,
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
                              color: widget.isCurrent
                                  ? widget.accentColor
                                  : Colors.white.withValues(alpha: 0.95),
                              fontSize: 14,
                              fontWeight: widget.isCurrent ? FontWeight.w700 : FontWeight.w500,
                            ),
                          ),
                        ),
                        if (widget.downloaded) ...[
                          const SizedBox(width: 5),
                          const Icon(Icons.offline_pin_rounded, size: 13.5, color: Color(0xFF4ADE80)),
                        ],
                        if (t.vip == true && !widget.downloaded) ...[
                          const SizedBox(width: 5),
                          const GlassBadge(
                            label: 'VIP',
                            color: Colors.amberAccent,
                            textColor: Colors.amberAccent,
                            compact: true,
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 2.5),
                    Text(
                      widget.tableMode
                          ? t.artistText
                          : '${t.artistText}${t.album != null && t.album!.isNotEmpty ? ' · ${t.album}' : ''}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        color: Colors.white.withValues(alpha: 0.48),
                        fontSize: 12,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),

        if (widget.tableMode) ...[
          const SizedBox(width: 12),
          Expanded(
            flex: 4,
            child: Text(
              t.album ?? '—',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: Colors.white.withValues(alpha: 0.44),
                fontSize: 12.5,
              ),
            ),
          ),
        ],

        if (widget.tableMode)
          SizedBox(
            width: 188,
            child: AnimatedOpacity(
              opacity: showActions ? 1.0 : 0.0,
              duration: const Duration(milliseconds: 140),
              child: actionsRow,
            ),
          )
        else ...[
          const SizedBox(width: 4),
          actionsRow,
        ],

        if (widget.tableMode)
          SizedBox(
            width: 48,
            child: Text(
              t.durationMs != null && t.durationMs! > 0 ? formatDuration(t.duration) : '--:--',
              textAlign: TextAlign.right,
              style: TextStyle(
                color: Colors.white.withValues(alpha: 0.38),
                fontSize: 12,
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
          ),
      ],
    );

    Widget buildRowContainer() {
      if (widget.isCurrent) {
        return Padding(
          padding: const EdgeInsets.symmetric(vertical: 1),
          child: LiquidGlassSurface(
            borderRadius: BorderRadius.circular(14),
            style: GlassSurfaceStyle.tinted,
            tint: widget.accentColor,
            opacity: 0.15,
            borderOpacity: 0.36,
            blur: 0,
            showShadow: false,
            lowPower: isMobile,
            padding: rowPadding,
            child: rowContent,
          ),
        );
      }
      if (isMobile) {
        return Container(
          margin: const EdgeInsets.symmetric(vertical: 1),
          padding: rowPadding,
          decoration: rowDecoration,
          child: rowContent,
        );
      }
      return AnimatedContainer(
        duration: const Duration(milliseconds: 140),
        margin: const EdgeInsets.symmetric(vertical: 1),
        padding: rowPadding,
        decoration: rowDecoration,
        child: rowContent,
      );
    }

    // 移动端彻底免除 MouseRegion 与每行独立 AnimatedContainer 动画控制器，零额外内存与重建开销
    if (isMobile) {
      return RepaintBoundary(
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: widget.onTap,
          child: buildRowContainer(),
        ),
      );
    }

    return RepaintBoundary(
      child: MouseRegion(
        cursor: SystemMouseCursors.click,
        onEnter: (_) => setState(() => _hovered = true),
        onExit: (_) => setState(() => _hovered = false),
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: widget.onTap,
          child: buildRowContainer(),
        ),
      ),
    );
  }
}

class _EmptyLibraryStage extends StatelessWidget {
  const _EmptyLibraryStage({
    required this.accent,
    required this.onImport,
    required this.onCreate,
  });

  final Color accent;
  final VoidCallback onImport;
  final VoidCallback onCreate;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(28),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 440),
          child: GlassCard(
            padding: const EdgeInsets.fromLTRB(26, 30, 26, 26),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                LiquidGlassSurface(
                  borderRadius: BorderRadius.circular(24),
                  style: GlassSurfaceStyle.liquid,
                  enableBlur: false,
                  opacity: 0.24,
                  borderOpacity: 0.36,
                  customRimColor: accent,
                  child: SizedBox(
                    width: 68,
                    height: 68,
                    child: Icon(Icons.library_music_rounded, size: 30, color: accent),
                  ),
                ),
                const SizedBox(height: 16),
                const Text(
                  '打造你的跨平台音乐库',
                  style: TextStyle(color: Colors.white, fontSize: 18.5, fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 6),
                Text(
                  '支持一键粘贴网易云 / QQ / B站 / Spotify / Apple Music 歌单链接或纯文本',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Colors.white.withValues(alpha: 0.56), fontSize: 13, height: 1.45),
                ),
                const SizedBox(height: 22),
                Wrap(
                  spacing: 10,
                  runSpacing: 10,
                  alignment: WrapAlignment.center,
                  children: [
                    GlassActionButton(
                      label: '一键导入歌单',
                      icon: Icons.link_rounded,
                      style: GlassSurfaceStyle.tinted,
                      tintColor: Colors.white,
                      foregroundColor: const Color(0xFF0A0B12),
                      size: GlassActionSize.md,
                      resetAfter: const Duration(milliseconds: 500),
                      onAction: onImport,
                    ),
                    GlassButton(
                      icon: Icons.add_rounded,
                      label: '新建歌单',
                      style: GlassSurfaceStyle.hybrid,
                      size: GlassButtonSize.md,
                      onTap: onCreate,
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
