import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/physics.dart';
import 'package:flutter/services.dart';

import '../../../data/repositories/app_config_repository.dart';
import '../../../data/repositories/download_repository.dart';
import '../../../data/repositories/history_repository.dart';
import '../../../data/repositories/library_repository.dart';
import '../../../data/repositories/player_controller.dart';
import '../../../domain/models/app_theme_mode.dart';
import '../../../domain/models/music_models.dart';
import '../../core/aurora_shader_background.dart';
import '../../core/comments_sheet.dart';
import '../../core/depth_lyrics_view.dart';
import '../../core/history_sheet.dart';
import '../../core/liquid_glass.dart';
import '../../core/liquid_glass_kit.dart';
import '../../core/lyric_style_sheet.dart';
import '../../core/motion_physics.dart';
import '../../core/track_artwork.dart';
import '../../core/vinyl_turntable.dart';
import '../../core/waveform_scrubber.dart';

/// 旗舰级三段式磨砂悬浮播放岛 ↔ 跟手物理形变全屏沉浸播放页：
/// - 桌面端收起态：黄金比例三段控制岛（左封面悬停全屏提示+红心 / 中纯白主播控+波形进度 / 右歌词抽屉+下载+一键静音音量+全屏）；
/// - 移动端收起态：左右轻滑切歌胶囊 + 顶部发光细进度线 + 上滑展开全屏；
/// - 移动端展开态：仅顶栏与唱片面响应下拉收起（彻底解除与歌词/队列纵向滑动的手势冲突），
///   切到歌词/队列时底部自动收束为紧凑迷你播控，释放 110px+ 沉浸视野；
/// - 桌面端展开态：自适应屏幕高度的高清封面/黑胶唱片 + 六套电影级景深歌词舞台。
class MorphingPlayerSheet extends StatefulWidget {
  const MorphingPlayerSheet({
    super.key,
    required this.config,
    required this.player,
    required this.library,
    required this.downloads,
    this.history,
    required this.isWide,
    required this.bottomDockClearance,
    this.lyricsDrawerOpen = false,
    this.onToggleLyricsDrawer,
  });

  final AppConfigRepository config;
  final PlayerController player;
  final LibraryRepository library;
  final DownloadRepository downloads;
  final HistoryRepository? history;
  final bool isWide;
  final double bottomDockClearance;
  final bool lyricsDrawerOpen;
  final VoidCallback? onToggleLyricsDrawer;

  @override
  State<MorphingPlayerSheet> createState() => MorphingPlayerSheetState();
}

class MorphingPlayerSheetState extends State<MorphingPlayerSheet>
    with SingleTickerProviderStateMixin {
  late final AnimationController _expandCtrl;
  bool _sheetOpen = false;
  int _mobileSubPage = 0; // 0: 唱片, 1: 歌词, 2: 队列
  int _desktopRightTab = 0; // 0: 歌词, 1: 队列, 2: 热评
  bool _queueShowHistory = false;
  bool _coverHovered = false;
  double _lastNonZeroVolume = 0.85;

  bool get isExpanded => _expandCtrl.value > 0.5;

  @override
  void initState() {
    super.initState();
    _expandCtrl = AnimationController(
      vsync: this,
      value: 0.0,
      lowerBound: 0.0,
      upperBound: 1.0,
    )..addListener(_onExpandTick);
  }

  void _onExpandTick() {
    final open = _expandCtrl.value > 0.01;
    if (open != _sheetOpen && mounted) {
      setState(() => _sheetOpen = open);
    }
  }

  @override
  void dispose() {
    _expandCtrl.removeListener(_onExpandTick);
    _expandCtrl.dispose();
    super.dispose();
  }

  void expand([double velocity = 0]) {
    HapticFeedback.lightImpact();
    FocusManager.instance.primaryFocus?.unfocus();
    final sim = SpringSimulation(MotionSprings.morph, _expandCtrl.value, 1.0, velocity);
    _expandCtrl.animateWith(sim);
  }

  void collapse([double velocity = 0]) {
    final sim = SpringSimulation(MotionSprings.morph, _expandCtrl.value, 0.0, velocity);
    _expandCtrl.animateWith(sim);
  }

  void _onDragUpdate(DragUpdateDetails d, double screenHeight) {
    final delta = -d.primaryDelta! / (screenHeight * 0.65);
    _expandCtrl.value = (_expandCtrl.value + delta).clamp(0.0, 1.0);
  }

  void _onDragEnd(DragEndDetails d, double screenHeight) {
    final vy = -(d.primaryVelocity ?? 0) / screenHeight;
    if (vy > 0.55 || (_expandCtrl.value > 0.36 && vy >= -0.4)) {
      expand(vy.clamp(0.0, 6.0));
    } else {
      collapse(vy.clamp(-6.0, 0.0));
    }
  }

  DynamicPalette get _activePalette => widget.config.resolvePalette(widget.player.palette);
  Color get _accent => _activePalette.accent;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([widget.player, widget.library, widget.downloads, widget.config]),
      builder: (context, _) {
        final track = widget.player.currentTrack;
        if (track == null) return const SizedBox.shrink();

        final size = MediaQuery.sizeOf(context);
        final topPad = MediaQuery.paddingOf(context).top;
        final bottomPad = MediaQuery.paddingOf(context).bottom;

        // 拖拽/弹簧形变动画期间把迷你岛、全屏背景、全屏内容全部预构建并隔离在 RepaintBoundary 中，
        // 每帧仅在合成器更新边界与透明度，实现低端安卓机 60/120fps 零重建跟手拖拽！
        final miniWidget = RepaintBoundary(
          child: widget.isWide
              ? _buildDesktopControlIsland(track)
              : _buildMobileMiniCapsule(track),
        );

        final Widget? bgWidget = _sheetOpen
            ? RepaintBoundary(
                child: AuroraShaderBackground(
                  palette: _activePalette,
                  theme: widget.config.visualTheme,
                  isPlaying: widget.player.isPlaying,
                  animate: widget.config.allowFullscreenShader,
                  lowPower: widget.config.effectiveLowPower,
                  darkenOverlay: widget.config.visualTheme == PlayerVisualTheme.oledPureInk
                      ? 0.0
                      : 0.22,
                ),
              )
            : null;

        final Widget? fullWidget = _sheetOpen
            ? RepaintBoundary(
                child: Padding(
                  padding: EdgeInsets.only(top: topPad, bottom: bottomPad),
                  child: widget.isWide
                      ? _buildDesktopFullscreen(track)
                      : _buildMobileFullscreen(track, size.height),
                ),
              )
            : null;

        return AnimatedBuilder(
          animation: _expandCtrl,
          builder: (context, _) {
            final t = _expandCtrl.value.clamp(0.0, 1.0);
            final miniHeight = widget.isWide ? 82.0 : 62.0;
            final miniBottom = widget.isWide ? 14.0 : widget.bottomDockClearance + 8.0;
            final miniHorizontal = widget.isWide ? 16.0 : 14.0;

            final height = ui.lerpDouble(miniHeight, size.height, t)!;
            final bottom = ui.lerpDouble(miniBottom, 0.0, t)!;
            final horizontal = ui.lerpDouble(miniHorizontal, 0.0, t)!;
            final radius = ui.lerpDouble(22.0, 0.0, t)!;

            // 仅在收起态响应整条上滑展开；展开态改为局部（顶栏拖拽区 + 唱片面）响应下拉，绝不抢占歌词/队列滑动！
            final attachOuterDrag = !widget.isWide && t < 0.5;

            return Positioned(
              left: horizontal,
              right: horizontal,
              bottom: bottom,
              height: height,
              child: GestureDetector(
                onVerticalDragUpdate: attachOuterDrag ? (d) => _onDragUpdate(d, size.height) : null,
                onVerticalDragEnd: attachOuterDrag ? (d) => _onDragEnd(d, size.height) : null,
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(radius),
                  clipBehavior: radius > 0.5 ? Clip.antiAlias : Clip.none,
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      if (t > 0.02 && bgWidget != null)
                        Opacity(opacity: t, child: bgWidget),
                      if (t < 0.85)
                        Opacity(
                          opacity: (1.0 - t * 2.2).clamp(0.0, 1.0),
                          child: IgnorePointer(
                            ignoring: t > 0.25,
                            child: miniWidget,
                          ),
                        ),
                      if (t > 0.12 && fullWidget != null)
                        Opacity(
                          opacity: ((t - 0.12) / 0.88).clamp(0.0, 1.0),
                          child: IgnorePointer(
                            ignoring: t < 0.7,
                            child: OverflowBox(
                              minWidth: size.width,
                              maxWidth: size.width,
                              minHeight: size.height,
                              maxHeight: size.height,
                              alignment: Alignment.topCenter,
                              child: fullWidget,
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            );
          },
        );
      },
    );
  }

  /// 桌面端三段式旗舰磨砂控制岛
  Widget _buildDesktopControlIsland(Track track) {
    final p = widget.player;
    final liked = widget.library.isFavorite(track);
    final downloaded = widget.downloads.isDownloaded(track.key);
    final loopIcon = switch (p.loopMode) {
      PlayLoopMode.listLoop => Icons.repeat_rounded,
      PlayLoopMode.singleLoop => Icons.repeat_one_rounded,
      PlayLoopMode.shuffle => Icons.shuffle_rounded,
    };
    final volumeIcon = p.volume <= 0.001
        ? Icons.volume_off_rounded
        : p.volume < 0.5
            ? Icons.volume_down_rounded
            : Icons.volume_up_rounded;

    return LiquidGlassSurface(
      borderRadius: BorderRadius.circular(26),
      style: GlassSurfaceStyle.hybrid,
      blur: 30,
      tint: const Color(0xFF141624),
      opacity: 0.34,
      borderOpacity: 0.32,
      interactivePointerLight: true,
      lowPower: widget.config.effectiveLowPower,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16),
        child: Row(
          children: [
            // 左段：高清封面（悬停显现展开全屏指示）+ 歌名/艺人 + 粒子红心
            Expanded(
              flex: 3,
              child: Row(
                children: [
                  MouseRegion(
                    cursor: SystemMouseCursors.click,
                    onEnter: (_) => setState(() => _coverHovered = true),
                    onExit: (_) => setState(() => _coverHovered = false),
                    child: TactilePress(
                      onTap: () => expand(),
                      child: SizedBox(
                        width: 52,
                        height: 52,
                        child: Stack(
                          fit: StackFit.expand,
                          children: [
                            TrackArtwork(
                              url: track.cover,
                              size: 52,
                              borderRadius: 11,
                              glowColor: _accent,
                            ),
                            AnimatedOpacity(
                              duration: const Duration(milliseconds: 160),
                              opacity: _coverHovered ? 1.0 : 0.0,
                              child: Container(
                                decoration: BoxDecoration(
                                  borderRadius: BorderRadius.circular(11),
                                  color: Colors.black.withValues(alpha: 0.48),
                                ),
                                child: const Icon(
                                  Icons.open_in_full_rounded,
                                  color: Colors.white,
                                  size: 18,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(width: 13),
                  Expanded(
                    child: MouseRegion(
                      cursor: SystemMouseCursors.click,
                      child: GestureDetector(
                        onTap: () => expand(),
                        behavior: HitTestBehavior.opaque,
                        child: Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              track.title,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 13.8,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                            const SizedBox(height: 3),
                            Text(
                              p.error != null
                                  ? p.error!
                                  : '${track.artistText}${p.playingLocalFile ? ' · 离线' : ''}',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                color: p.error != null
                                    ? const Color(0xFFFF6B81)
                                    : Colors.white.withValues(alpha: 0.52),
                                fontSize: 11.8,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                  HeartBurstButton(
                    liked: liked,
                    onToggle: () => widget.library.toggleFavorite(track),
                    size: 18,
                    inactiveColor: Colors.white38,
                  ),
                ],
              ),
            ),

            // 中段：上排精致播控 + 下排纤细交互波形进度条（带时间）
            Expanded(
              flex: 5,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 18),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        IconButton(
                          visualDensity: VisualDensity.compact,
                          padding: EdgeInsets.zero,
                          constraints: const BoxConstraints(minWidth: 30, minHeight: 30),
                          tooltip: p.loopMode.label,
                          icon: Icon(loopIcon, size: 16.5, color: Colors.white54),
                          onPressed: p.cycleLoopMode,
                        ),
                        const SizedBox(width: 8),
                        IconButton(
                          visualDensity: VisualDensity.compact,
                          padding: EdgeInsets.zero,
                          constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                          icon: const Icon(Icons.skip_previous_rounded, size: 22, color: Colors.white),
                          onPressed: p.previous,
                        ),
                        const SizedBox(width: 10),
                        GlassPlayOrb(
                          isPlaying: p.isPlaying,
                          isLoading: p.isLoading,
                          onTap: p.togglePlayPause,
                          size: 36,
                          iconSize: 20,
                          accent: _accent,
                        ),
                        const SizedBox(width: 10),
                        IconButton(
                          visualDensity: VisualDensity.compact,
                          padding: EdgeInsets.zero,
                          constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                          icon: const Icon(Icons.skip_next_rounded, size: 22, color: Colors.white),
                          onPressed: p.next,
                        ),
                        const SizedBox(width: 8),
                        TactilePress(
                          onTap: () {
                            const speeds = [0.75, 1.0, 1.25, 1.5];
                            final next = speeds[(speeds.indexOf(p.speed) + 1) % speeds.length];
                            p.setSpeed(next);
                          },
                          child: LiquidGlassSurface(
                            borderRadius: BorderRadius.circular(10),
                            style: GlassSurfaceStyle.clear,
                            blur: 0,
                            opacity: 0.14,
                            borderOpacity: 0.28,
                            lowPower: widget.config.effectiveLowPower,
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                            child: Text(
                              '${p.speed}x',
                              style: TextStyle(
                                color: p.speed == 1.0 ? Colors.white60 : _accent,
                                fontSize: 11,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Row(
                      children: [
                        ValueListenableBuilder<Duration>(
                          valueListenable: p.positionNotifier,
                          builder: (_, pos, _) => Text(
                            formatDuration(pos),
                            style: TextStyle(
                              color: Colors.white.withValues(alpha: 0.45),
                              fontSize: 10.5,
                              fontFeatures: const [FontFeature.tabularFigures()],
                            ),
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: WaveformScrubber(
                            seedKey: track.key,
                            position: p.position,
                            positionListenable: p.positionNotifier,
                            duration: p.duration,
                            onSeek: p.seek,
                            activeColor: Colors.white,
                            inactiveColor: Colors.white.withValues(alpha: 0.18),
                            height: 22,
                            barCount: 64,
                            showTimeLabels: false,
                          ),
                        ),
                        const SizedBox(width: 10),
                        Text(
                          formatDuration(p.duration),
                          style: TextStyle(
                            color: Colors.white.withValues(alpha: 0.45),
                            fontSize: 10.5,
                            fontFeatures: const [FontFeature.tabularFigures()],
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),

            // 右段：液态玻璃工具组（评论 + 歌词抽屉 + 下载）+ 液态透镜音量滑块 + 全屏沉浸展开
            Expanded(
              flex: 3,
              child: Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  GlassButtonGroup(
                    height: 34,
                    children: [
                      GlassButtonGroupItem(
                        icon: Icons.chat_bubble_outline_rounded,
                        tooltip: '网易云评论',
                        onTap: () => showSongCommentsSheet(
                          context,
                          track: track,
                          config: widget.config,
                          accentColor: _accent,
                        ),
                      ),
                      const GlassButtonGroupSeparator(height: 14),
                      GlassButtonGroupItem(
                        icon: Icons.lyrics_rounded,
                        tooltip: '侧边歌词 (⌘L)',
                        active: widget.lyricsDrawerOpen,
                        activeColor: _accent,
                        onTap: widget.onToggleLyricsDrawer,
                      ),
                      const GlassButtonGroupSeparator(height: 14),
                      GlassButtonGroupItem(
                        icon: downloaded ? Icons.download_done_rounded : Icons.download_rounded,
                        tooltip: downloaded ? '已离线下载' : '下载到本机',
                        active: downloaded,
                        activeColor: const Color(0xFF4ADE80),
                        onTap: () => widget.downloads.enqueueTracks([track]),
                      ),
                    ],
                  ),
                  const SizedBox(width: 8),
                  IconButton(
                    visualDensity: VisualDensity.compact,
                    padding: EdgeInsets.zero,
                    constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
                    tooltip: p.volume > 0 ? '静音' : '恢复音量',
                    icon: Icon(volumeIcon, size: 16.5, color: Colors.white60),
                    onPressed: () {
                      if (p.volume > 0.001) {
                        _lastNonZeroVolume = p.volume;
                        p.setVolume(0);
                      } else {
                        p.setVolume(_lastNonZeroVolume.clamp(0.2, 1.0));
                      }
                    },
                  ),
                  const SizedBox(width: 4),
                  SizedBox(
                    width: 84,
                    child: GlassSlider(
                      value: p.volume,
                      accent: _accent,
                      trackHeight: 4.5,
                      height: 26,
                      onChanged: (v) {
                        if (v > 0.01) _lastNonZeroVolume = v;
                        p.setVolume(v);
                      },
                    ),
                  ),
                  const SizedBox(width: 8),
                  GlassButton(
                    tooltip: '展开全屏沉浸播放',
                    icon: Icons.open_in_full_rounded,
                    size: GlassButtonSize.sm,
                    style: GlassSurfaceStyle.hybrid,
                    onTap: () => expand(),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  /// 移动端悬浮迷你胶囊（支持左右轻滑切歌、上滑或点按展开全屏）
  Widget _buildMobileMiniCapsule(Track track) {
    final p = widget.player;
    final totalMs = p.duration.inMilliseconds;

    return GestureDetector(
      onHorizontalDragEnd: (d) {
        final vx = d.primaryVelocity ?? 0;
        if (vx < -260) {
          HapticFeedback.lightImpact();
          p.next();
        } else if (vx > 260) {
          HapticFeedback.lightImpact();
          p.previous();
        }
      },
      onTap: () => expand(),
      child: LiquidGlassSurface(
        borderRadius: BorderRadius.circular(22),
        blur: 24,
        tint: const Color(0xFF0E101A),
        opacity: 0.68,
        borderOpacity: 0.28,
        lowPower: widget.config.effectiveLowPower,
        child: Stack(
          children: [
            Positioned(
              left: 18,
              right: 18,
              top: 0,
              height: 2.5,
              child: ValueListenableBuilder<Duration>(
                valueListenable: p.positionNotifier,
                builder: (_, pos, _) {
                  final progress =
                      totalMs > 0 ? (pos.inMilliseconds / totalMs).clamp(0.0, 1.0) : 0.0;
                  return DecoratedBox(
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(3),
                      color: Colors.white.withValues(alpha: 0.09),
                    ),
                    child: Align(
                      alignment: Alignment.centerLeft,
                      child: FractionallySizedBox(
                        widthFactor: progress,
                        child: Container(
                          decoration: BoxDecoration(
                            borderRadius: BorderRadius.circular(3),
                            gradient: LinearGradient(
                              colors: [
                                _accent.withValues(alpha: 0.85),
                                Color.lerp(_accent, Colors.white, 0.48)!,
                              ],
                            ),
                            boxShadow: [
                              BoxShadow(
                                color: _accent.withValues(alpha: 0.65),
                                blurRadius: 8,
                                spreadRadius: 0.5,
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
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10),
              child: Row(
                children: [
                  TrackArtwork(url: track.cover, size: 42, borderRadius: 10),
                  const SizedBox(width: 11),
                  Expanded(
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          track.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 13.6,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          p.error ?? track.artistText,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            color: p.error != null ? const Color(0xFFFF6B81) : Colors.white54,
                            fontSize: 11.4,
                          ),
                        ),
                      ],
                    ),
                  ),
                  GlassPlayOrb(
                    isPlaying: p.isPlaying,
                    isLoading: p.isLoading,
                    onTap: p.togglePlayPause,
                    size: 36,
                    iconSize: 20,
                    accent: _accent,
                  ),
                  IconButton(
                    visualDensity: VisualDensity.compact,
                    icon: const Icon(Icons.skip_next_rounded, color: Colors.white, size: 24),
                    onPressed: p.next,
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildMobileFullscreen(Track track, double screenHeight) {
    final p = widget.player;
    final liked = widget.library.isFavorite(track);
    final downloaded = widget.downloads.isDownloaded(track.key);
    final dlTask = widget.downloads.activeTaskFor(track.key);
    final compactControls = _mobileSubPage != 0;

    return Column(
      children: [
        // 顶部拖拽手柄 + 对称三段顶栏（仅该区域响应下拉收起，绝不干扰下方歌词/队列滚动）
        GestureDetector(
          behavior: HitTestBehavior.translucent,
          onVerticalDragUpdate: (d) => _onDragUpdate(d, screenHeight),
          onVerticalDragEnd: (d) => _onDragEnd(d, screenHeight),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 6, 12, 6),
            child: Column(
              children: [
                Container(
                  width: 38,
                  height: 4,
                  decoration: BoxDecoration(
                    color: Colors.white.withValues(alpha: 0.28),
                    borderRadius: BorderRadius.circular(3),
                  ),
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    SizedBox(
                      width: 72,
                      child: Align(
                        alignment: Alignment.centerLeft,
                        child: GlassButton(
                          tooltip: '收起全屏',
                          icon: Icons.keyboard_arrow_down_rounded,
                          size: GlassButtonSize.sm,
                          style: GlassSurfaceStyle.hybrid,
                          foregroundColor: Colors.white,
                          onTap: () => collapse(),
                        ),
                      ),
                    ),
                    Expanded(
                      child: Center(
                        child: GlassTabs<int>(
                          value: _mobileSubPage,
                          accent: _accent,
                          height: 34,
                          onChanged: (idx) => setState(() => _mobileSubPage = idx),
                          options: const [
                            GlassTabOption(value: 0, label: '唱片'),
                            GlassTabOption(value: 1, label: '歌词'),
                            GlassTabOption(value: 2, label: '队列'),
                          ],
                        ),
                      ),
                    ),
                    SizedBox(
                      width: 78,
                      child: Align(
                        alignment: Alignment.centerRight,
                        child: GlassButton(
                          icon: widget.config.lyricStyle.icon,
                          label: '样式',
                          size: GlassButtonSize.sm,
                          style: GlassSurfaceStyle.hybrid,
                          foregroundColor: Colors.white,
                          onTap: () => showLyricStyleStudio(
                            context,
                            config: widget.config,
                            accentColor: _accent,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),

        // 中部主舞台
        Expanded(
          child: AnimatedSwitcher(
            duration: const Duration(milliseconds: 280),
            switchInCurve: MotionSprings.smoothOut,
            child: _mobileSubPage == 0
                ? GestureDetector(
                    key: const ValueKey('art'),
                    behavior: HitTestBehavior.translucent,
                    onVerticalDragUpdate: (d) => _onDragUpdate(d, screenHeight),
                    onVerticalDragEnd: (d) => _onDragEnd(d, screenHeight),
                    onHorizontalDragEnd: (d) {
                      final vx = d.primaryVelocity ?? 0;
                      if (vx < -320) {
                        HapticFeedback.lightImpact();
                        p.next();
                      } else if (vx > 320) {
                        HapticFeedback.lightImpact();
                        p.previous();
                      }
                    },
                    child: Center(
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 28),
                        child: LayoutBuilder(
                          builder: (_, c) {
                            final maxSide = math.min(c.maxWidth - 12, c.maxHeight - 58);
                            final artSize = maxSide.clamp(160.0, 312.0);
                            final isVinyl = widget.config.lyricStyle == LyricVisualStyle.vinylRecord;
                            return Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                CoverDoubleTapHeartOverlay(
                                  heartColor: const Color(0xFFFF4D6D),
                                  onDoubleTapLike: () {
                                    if (!widget.library.isFavorite(track)) {
                                      widget.library.toggleFavorite(track);
                                      showGlassToast(
                                        context,
                                        '已收藏到「我喜欢的音乐」',
                                        icon: Icons.favorite_rounded,
                                        accent: const Color(0xFFFF4D6D),
                                      );
                                    }
                                  },
                                  child: AnimatedSwitcher(
                                    duration: const Duration(milliseconds: 340),
                                    switchInCurve: MotionSprings.smoothOut,
                                    switchOutCurve: Curves.easeOut,
                                    transitionBuilder: (child, anim) {
                                      final dir = p.lastSkipDirection.toDouble();
                                      return FadeTransition(
                                        opacity: anim,
                                        child: SlideTransition(
                                          position: Tween<Offset>(
                                            begin: Offset(dir * 0.14, 0),
                                            end: Offset.zero,
                                          ).animate(anim),
                                          child: child,
                                        ),
                                      );
                                    },
                                    child: KeyedSubtree(
                                      key: ValueKey('m_art_${track.key}_${isVinyl ? 1 : 0}'),
                                      child: isVinyl
                                          ? VinylTurntableWidget(
                                              coverUrl: track.cover,
                                              isPlaying: p.isPlaying,
                                              accentColor: _accent,
                                              size: artSize,
                                              lowPower: widget.config.effectiveLowPower,
                                            )
                                          : LiquidGlassSurface(
                                              borderRadius: BorderRadius.circular(28),
                                              style: GlassSurfaceStyle.clear,
                                              blur: 14,
                                              tint: _accent,
                                              opacity: 0.14,
                                              borderOpacity: 0.34,
                                              squircle: false,
                                              lowPower: widget.config.effectiveLowPower,
                                              padding: const EdgeInsets.all(6),
                                              child: TrackArtwork(
                                                url: track.cover,
                                                size: artSize,
                                                borderRadius: 22,
                                                glowColor: _accent,
                                                breathing: true,
                                                isPlaying: p.isPlaying,
                                                highRes: true,
                                              ),
                                            ),
                                    ),
                                  ),
                                ),
                                if (p.resolvedMeta.isNotEmpty || p.playingLocalFile) ...[
                                  const SizedBox(height: 16),
                                  GlassBadge(
                                    icon: p.playingLocalFile ? Icons.offline_pin_rounded : Icons.graphic_eq_rounded,
                                    color: p.playingLocalFile ? const Color(0xFF4ADE80) : null,
                                    label: p.playingLocalFile
                                        ? (p.resolvedMeta.isNotEmpty
                                            ? '离线无损 · ${p.resolvedMeta}'
                                            : '本机离线直读')
                                        : p.resolvedMeta,
                                  ),
                                ],
                              ],
                            );
                          },
                        ),
                      ),
                    ),
                  )
                : _mobileSubPage == 1
                    ? DepthLyricsView(
                        key: const ValueKey('lyrics'),
                        lyrics: p.lyrics,
                        position: p.position,
                        positionListenable: p.positionNotifier,
                        interpolatedPositionGetter: () => p.interpolatedPosition,
                        activeIndex: p.activeLyricIndex,
                        isPlaying: p.isPlaying,
                        isLoading: p.lyricsLoading,
                        style: widget.config.lyricStyle,
                        fontScale: widget.config.lyricFontScale,
                        blurEnabled: widget.config.allowLyricBlur,
                        alignCenter: widget.config.lyricAlignCenter,
                        offsetMs: widget.config.lyricOffsetMs,
                        tickIntervalMs: widget.config.lyricTickIntervalMs,
                        onSeek: p.seek,
                        showTranslation: widget.config.lyricShowTranslation,
                        accentColor: _accent,
                        lowPower: widget.config.effectiveLowPower,
                        showInlineVinyl: true,
                        trackTitle: track.title,
                        trackArtist: track.artistText,
                        trackCover: track.cover,
                      )
                    : _buildQueueList(key: const ValueKey('queue')),
          ),
        ),

        // 底部控制区：唱片页展示全套大号播控；歌词/队列页自动切换紧凑控制条，给内容多让出 110px+ 空间
        AnimatedSwitcher(
          duration: const Duration(milliseconds: 240),
          switchInCurve: MotionSprings.smoothOut,
          child: compactControls
              ? _buildMobileCompactControls(track, p, liked)
              : _buildMobileFullControls(track, p, liked, downloaded, dlTask),
        ),
      ],
    );
  }

  Widget _buildMobileFullControls(
    Track track,
    PlayerController p,
    bool liked,
    bool downloaded,
    DownloadTaskItem? dlTask,
  ) {
    return Padding(
      key: const ValueKey('full_controls'),
      padding: const EdgeInsets.fromLTRB(24, 6, 24, 18),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      track.title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        color: Colors.white,
                        fontSize: 21,
                        fontWeight: FontWeight.w800,
                        letterSpacing: -0.4,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      p.error ?? track.artistText,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        color: p.error != null
                            ? const Color(0xFFFF6B81)
                            : Colors.white.withValues(alpha: 0.68),
                        fontSize: 14,
                      ),
                    ),
                  ],
                ),
              ),
              HeartBurstButton(
                liked: liked,
                onToggle: () => widget.library.toggleFavorite(track),
                size: 24,
              ),
              const SizedBox(width: 6),
              GlassButtonGroup(
                height: 36,
                children: [
                  GlassButtonGroupItem(
                    icon: Icons.chat_bubble_outline_rounded,
                    tooltip: '网易云热评',
                    onTap: () => showSongCommentsSheet(
                      context,
                      track: track,
                      config: widget.config,
                      accentColor: _accent,
                    ),
                  ),
                  const GlassButtonGroupSeparator(height: 15),
                  GlassButtonGroupItem(
                    icon: downloaded ? Icons.download_done_rounded : Icons.download_rounded,
                    tooltip: downloaded ? '已离线下载' : '下载到本机',
                    active: downloaded || dlTask != null,
                    activeColor: downloaded ? const Color(0xFF4ADE80) : _accent,
                    onTap: () {
                      widget.downloads.enqueueTracks([track]);
                      showGlassToast(
                        context,
                        '已加入下载队列：《${track.title}》',
                        icon: Icons.download_rounded,
                        accent: _accent,
                      );
                    },
                  ),
                ],
              ),
            ],
          ),
          const SizedBox(height: 14),
          WaveformScrubber(
            seedKey: track.key,
            position: p.position,
            positionListenable: p.positionNotifier,
            duration: p.duration,
            onSeek: p.seek,
            activeColor: Colors.white,
          ),
          const SizedBox(height: 14),
          _buildTransportRow(p),
        ],
      ),
    );
  }

  /// 移动端歌词 / 队列页底部紧凑迷你控制区（悬浮液态玻璃岛，高仅 ~104px，把舞台让给歌词与队列）
  Widget _buildMobileCompactControls(Track track, PlayerController p, bool liked) {
    return Padding(
      key: const ValueKey('compact_controls'),
      padding: const EdgeInsets.fromLTRB(12, 4, 12, 10),
      child: LiquidGlassSurface(
        borderRadius: BorderRadius.circular(24),
        style: GlassSurfaceStyle.hybrid,
        blur: 24,
        tint: const Color(0xFF0E111E),
        opacity: 0.42,
        borderOpacity: 0.30,
        lowPower: widget.config.effectiveLowPower,
        padding: const EdgeInsets.fromLTRB(14, 9, 12, 10),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              children: [
                ValueListenableBuilder<Duration>(
                  valueListenable: p.positionNotifier,
                  builder: (_, pos, _) => Text(
                    formatDuration(pos),
                    style: TextStyle(
                      color: Colors.white.withValues(alpha: 0.56),
                      fontSize: 10.5,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: WaveformScrubber(
                    seedKey: track.key,
                    position: p.position,
                    positionListenable: p.positionNotifier,
                    duration: p.duration,
                    onSeek: p.seek,
                    activeColor: Colors.white,
                    inactiveColor: Colors.white.withValues(alpha: 0.2),
                    height: 22,
                    barCount: 44,
                    showTimeLabels: false,
                  ),
                ),
                const SizedBox(width: 8),
                Text(
                  formatDuration(p.duration),
                  style: TextStyle(
                    color: Colors.white.withValues(alpha: 0.56),
                    fontSize: 10.5,
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                TrackArtwork(url: track.cover, size: 36, borderRadius: 9),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        track.title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 13.5,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      Text(
                        track.artistText,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: Colors.white.withValues(alpha: 0.56), fontSize: 11.2),
                      ),
                    ],
                  ),
                ),
                GlassButtonGroup(
                  height: 32,
                  children: [
                    GlassButtonGroupItem(
                      icon: Icons.chat_bubble_outline_rounded,
                      tooltip: '网易云热评',
                      onTap: () => showSongCommentsSheet(
                        context,
                        track: track,
                        config: widget.config,
                        accentColor: _accent,
                      ),
                    ),
                    if (_mobileSubPage == 1) ...[
                      const GlassButtonGroupSeparator(height: 13),
                      GlassButtonGroupItem(
                        label: '译',
                        tooltip: widget.config.lyricShowTranslation ? '隐藏双语译文' : '显示双语译文',
                        active: widget.config.lyricShowTranslation,
                        activeColor: _accent,
                        onTap: p.toggleTranslation,
                      ),
                    ],
                  ],
                ),
                const SizedBox(width: 4),
                IconButton(
                  visualDensity: VisualDensity.compact,
                  padding: EdgeInsets.zero,
                  constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                  icon: const Icon(Icons.skip_previous_rounded, color: Colors.white, size: 23),
                  onPressed: p.previous,
                ),
                const SizedBox(width: 2),
                GlassPlayOrb(
                  isPlaying: p.isPlaying,
                  isLoading: p.isLoading,
                  onTap: p.togglePlayPause,
                  size: 38,
                  iconSize: 21,
                  accent: _accent,
                ),
                const SizedBox(width: 2),
                IconButton(
                  visualDensity: VisualDensity.compact,
                  padding: EdgeInsets.zero,
                  constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                  icon: const Icon(Icons.skip_next_rounded, color: Colors.white, size: 23),
                  onPressed: p.next,
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildDesktopFullscreen(Track track) {
    final p = widget.player;
    final liked = widget.library.isFavorite(track);
    final downloaded = widget.downloads.isDownloaded(track.key);

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(86, 16, 26, 8),
          child: Row(
            children: [
              GlassButton(
                onTap: () => collapse(),
                size: GlassButtonSize.sm,
                style: GlassSurfaceStyle.hybrid,
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(Icons.keyboard_arrow_down_rounded, color: Colors.white, size: 19),
                    const SizedBox(width: 4),
                    const Text('收起全屏', style: TextStyle(color: Colors.white, fontSize: 12.5, fontWeight: FontWeight.w600)),
                    const SizedBox(width: 6),
                    Text(
                      'Esc',
                      style: TextStyle(
                        color: Colors.white.withValues(alpha: 0.45),
                        fontSize: 10.5,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ],
                ),
              ),
              const Spacer(),
              if (p.resolvedMeta.isNotEmpty || p.playingLocalFile)
                GlassBadge(
                  icon: p.playingLocalFile ? Icons.offline_pin_rounded : Icons.high_quality_rounded,
                  color: p.playingLocalFile ? const Color(0xFF4ADE80) : null,
                  label: p.playingLocalFile
                      ? (p.resolvedMeta.isNotEmpty ? '本机离线 · ${p.resolvedMeta}' : '本机离线直读')
                      : p.resolvedMeta,
                ),
            ],
          ),
        ),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(56, 8, 56, 26),
            child: Row(
              children: [
                Expanded(
                  flex: 5,
                  child: LayoutBuilder(
                    builder: (_, c) {
                      final artSize = (math.min(c.maxWidth - 16, c.maxHeight - 248)).clamp(184.0, 324.0);
                      return Center(
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 420),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              CoverDoubleTapHeartOverlay(
                                heartColor: const Color(0xFFFF4D6D),
                                onDoubleTapLike: () {
                                  if (!widget.library.isFavorite(track)) {
                                    widget.library.toggleFavorite(track);
                                    showGlassToast(
                                      context,
                                      '已收藏到「我喜欢的音乐」',
                                      icon: Icons.favorite_rounded,
                                      accent: const Color(0xFFFF4D6D),
                                    );
                                  }
                                },
                                child: AnimatedSwitcher(
                                  duration: const Duration(milliseconds: 360),
                                  switchInCurve: MotionSprings.smoothOut,
                                  child: widget.config.lyricStyle == LyricVisualStyle.vinylRecord
                                      ? VinylTurntableWidget(
                                          key: ValueKey('desktop_vinyl_${track.key}'),
                                          coverUrl: track.cover,
                                          isPlaying: p.isPlaying,
                                          accentColor: _accent,
                                          size: artSize,
                                          lowPower: widget.config.effectiveLowPower,
                                        )
                                      : LiquidGlassSurface(
                                          key: ValueKey('desktop_art_${track.key}'),
                                          borderRadius: BorderRadius.circular(30),
                                          style: GlassSurfaceStyle.clear,
                                          blur: 14,
                                          tint: _accent,
                                          opacity: 0.14,
                                          borderOpacity: 0.34,
                                          squircle: false,
                                          lowPower: widget.config.effectiveLowPower,
                                          padding: const EdgeInsets.all(6),
                                          child: TrackArtwork(
                                            url: track.cover,
                                            size: artSize,
                                            borderRadius: 24,
                                            glowColor: _accent,
                                            breathing: true,
                                            isPlaying: p.isPlaying,
                                            highRes: true,
                                          ),
                                        ),
                                ),
                              ),
                              const SizedBox(height: 24),
                              Row(
                                children: [
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          track.title,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: const TextStyle(
                                            color: Colors.white,
                                            fontSize: 23,
                                            fontWeight: FontWeight.w800,
                                            letterSpacing: -0.6,
                                          ),
                                        ),
                                        const SizedBox(height: 4),
                                        Text(
                                          track.artistText,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: TextStyle(
                                            color: Colors.white.withValues(alpha: 0.65),
                                            fontSize: 13.5,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                  HeartBurstButton(
                                    liked: liked,
                                    onToggle: () => widget.library.toggleFavorite(track),
                                    size: 23,
                                  ),
                                  const SizedBox(width: 6),
                                  GlassButton(
                                    tooltip: downloaded ? '已离线下载' : '下载到本机',
                                    icon: downloaded ? Icons.download_done_rounded : Icons.download_rounded,
                                    size: GlassButtonSize.sm,
                                    style: downloaded ? GlassSurfaceStyle.tinted : GlassSurfaceStyle.hybrid,
                                    tintColor: downloaded ? const Color(0xFF4ADE80).withValues(alpha: 0.25) : null,
                                    foregroundColor: downloaded ? const Color(0xFF4ADE80) : Colors.white70,
                                    onTap: () {
                                      widget.downloads.enqueueTracks([track]);
                                      showGlassToast(
                                        context,
                                        '已加入下载队列：《${track.title}》',
                                        icon: Icons.download_rounded,
                                        accent: _accent,
                                      );
                                    },
                                  ),
                                ],
                              ),
                              const SizedBox(height: 16),
                              WaveformScrubber(
                                seedKey: track.key,
                                position: p.position,
                                positionListenable: p.positionNotifier,
                                duration: p.duration,
                                onSeek: p.seek,
                                activeColor: Colors.white,
                              ),
                              const SizedBox(height: 16),
                              _buildTransportRow(p),
                            ],
                          ),
                        ),
                      );
                    },
                  ),
                ),
                const SizedBox(width: 56),
                Expanded(
                  flex: 6,
                  child: Column(
                    children: [
                      // 液态玻璃滑动透镜分段器 + 实时歌词样式工坊工具组
                      Row(
                        children: [
                          GlassTabs<int>(
                            value: _desktopRightTab,
                            accent: _accent,
                            height: 36,
                            onChanged: (idx) => setState(() => _desktopRightTab = idx),
                            options: [
                              const GlassTabOption(value: 0, label: '歌词舞台'),
                              GlassTabOption(value: 1, label: '队列 · ${p.queue.length}'),
                              const GlassTabOption(value: 2, label: '网易热评'),
                            ],
                          ),
                          const Spacer(),
                          if (_desktopRightTab == 0)
                            GlassButtonGroup(
                              height: 34,
                              children: [
                                GlassButtonGroupItem(
                                  label: '译',
                                  tooltip: widget.config.lyricShowTranslation ? '隐藏双语译文' : '显示双语译文',
                                  active: widget.config.lyricShowTranslation,
                                  activeColor: Colors.white,
                                  onTap: p.toggleTranslation,
                                ),
                                const GlassButtonGroupSeparator(height: 14),
                                GlassButtonGroupItem(
                                  icon: widget.config.lyricStyle.icon,
                                  label: widget.config.lyricStyle.shortLabel,
                                  active: true,
                                  activeColor: _accent,
                                  onTap: () => showLyricStyleStudio(
                                    context,
                                    config: widget.config,
                                    accentColor: _accent,
                                  ),
                                ),
                              ],
                            ),
                        ],
                      ),
                      const SizedBox(height: 12),
                      Expanded(
                        child: _desktopRightTab == 0
                            ? DepthLyricsView(
                                lyrics: p.lyrics,
                                position: p.position,
                                positionListenable: p.positionNotifier,
                                interpolatedPositionGetter: () => p.interpolatedPosition,
                                activeIndex: p.activeLyricIndex,
                                isPlaying: p.isPlaying,
                                isLoading: p.lyricsLoading,
                                style: widget.config.lyricStyle,
                                fontScale: widget.config.lyricFontScale,
                                blurEnabled: widget.config.allowLyricBlur,
                                alignCenter: widget.config.lyricAlignCenter,
                                offsetMs: widget.config.lyricOffsetMs,
                                tickIntervalMs: widget.config.lyricTickIntervalMs,
                                onSeek: p.seek,
                                showTranslation: widget.config.lyricShowTranslation,
                                accentColor: _accent,
                                lowPower: widget.config.effectiveLowPower,
                                showInlineVinyl: false,
                                trackTitle: track.title,
                                trackArtist: track.artistText,
                                trackCover: track.cover,
                              )
                            : _desktopRightTab == 1
                                ? _buildQueueList()
                                : SongCommentsPanel(
                                    track: track,
                                    config: widget.config,
                                    accentColor: _accent,
                                  ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  Widget _buildTransportRow(PlayerController p) {
    final loopIcon = switch (p.loopMode) {
      PlayLoopMode.listLoop => Icons.repeat_rounded,
      PlayLoopMode.singleLoop => Icons.repeat_one_rounded,
      PlayLoopMode.shuffle => Icons.shuffle_rounded,
    };
    final loopHighlighted = p.loopMode != PlayLoopMode.listLoop;

    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        GlassButton(
          tooltip: p.loopMode.label,
          icon: loopIcon,
          size: GlassButtonSize.md,
          style: loopHighlighted ? GlassSurfaceStyle.hybrid : GlassSurfaceStyle.clear,
          foregroundColor: loopHighlighted ? _accent : Colors.white70,
          onTap: p.cycleLoopMode,
        ),
        GlassButton(
          tooltip: '上一曲',
          icon: Icons.skip_previous_rounded,
          size: GlassButtonSize.lg,
          style: GlassSurfaceStyle.clear,
          foregroundColor: Colors.white,
          onTap: p.previous,
        ),
        GlassPlayOrb(
          isPlaying: p.isPlaying,
          isLoading: p.isLoading,
          onTap: p.togglePlayPause,
          size: 64,
          iconSize: 32,
          accent: _accent,
        ),
        GlassButton(
          tooltip: '下一曲',
          icon: Icons.skip_next_rounded,
          size: GlassButtonSize.lg,
          style: GlassSurfaceStyle.clear,
          foregroundColor: Colors.white,
          onTap: p.next,
        ),
        PopupMenuButton<double>(
          tooltip: '播放倍速',
          color: const Color(0xFF141826),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(16),
            side: BorderSide(color: Colors.white.withValues(alpha: 0.16)),
          ),
          onSelected: p.setSpeed,
          itemBuilder: (_) => const [0.75, 1.0, 1.25, 1.5]
              .map(
                (s) => PopupMenuItem(
                  value: s,
                  child: Row(
                    children: [
                      Text(
                        '${s}x',
                        style: TextStyle(
                          color: p.speed == s ? _accent : Colors.white,
                          fontWeight: p.speed == s ? FontWeight.w700 : FontWeight.w500,
                        ),
                      ),
                      const Spacer(),
                      if (p.speed == s) Icon(Icons.check_rounded, size: 16, color: _accent),
                    ],
                  ),
                ),
              )
              .toList(),
          child: LiquidGlassSurface(
            borderRadius: BorderRadius.circular(15),
            style: GlassSurfaceStyle.hybrid,
            blur: 14,
            opacity: 0.24,
            borderOpacity: 0.30,
            lowPower: widget.config.effectiveLowPower,
            padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 7),
            child: Text(
              '${p.speed}x',
              style: TextStyle(
                color: p.speed == 1.0 ? Colors.white : _accent,
                fontSize: 12.2,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
        ),
      ],
    );
  }

  Widget _buildQueueList({Key? key}) {
    final p = widget.player;
    final hist = widget.history;

    Widget buildBody() {
      if (_queueShowHistory && hist != null) {
        return PlayHistoryCompactList(
          history: hist,
          player: p,
          accentColor: _accent,
        );
      }
      if (p.queue.isEmpty) {
        return Center(
          child: Text(
            '播放队列为空',
            style: TextStyle(color: Colors.white.withValues(alpha: 0.48), fontSize: 14),
          ),
        );
      }

      return ListView.builder(
        physics: const BouncingScrollPhysics(),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        itemExtent: 58,
        itemCount: p.queue.length,
        itemBuilder: (_, idx) {
          final t = p.queue[idx];
          final active = idx == p.currentIndex;
          final tile = ListTile(
            dense: true,
            contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 2),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
            tileColor: Colors.transparent,
            leading: Stack(
              alignment: Alignment.center,
              children: [
                TrackArtwork(url: t.cover, size: 42, borderRadius: 8),
                if (active)
                  Container(
                    width: 42,
                    height: 42,
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(8),
                      color: Colors.black.withValues(alpha: 0.45),
                    ),
                    child: Center(
                      child: MiniEqualizerBars(
                        isPlaying: p.isPlaying,
                        color: _accent,
                        size: 14,
                      ),
                    ),
                  ),
              ],
            ),
            title: Text(
              t.title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: active ? _accent : Colors.white,
                fontSize: 13.8,
                fontWeight: active ? FontWeight.w700 : FontWeight.w500,
              ),
            ),
            subtitle: Text(
              t.artistText,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(color: Colors.white54, fontSize: 11.8),
            ),
            trailing: IconButton(
              icon: const Icon(Icons.close_rounded, size: 17, color: Colors.white38),
              onPressed: () => p.removeFromQueue(idx),
            ),
            onTap: () => p.playTrack(t),
          );
          return Padding(
            padding: const EdgeInsets.only(bottom: 3),
            child: active
                ? LiquidGlassSurface(
                    borderRadius: BorderRadius.circular(14),
                    style: GlassSurfaceStyle.tinted,
                    tint: _accent,
                    opacity: 0.16,
                    borderOpacity: 0.36,
                    blur: 0,
                    lowPower: widget.config.effectiveLowPower,
                    child: tile,
                  )
                : tile,
          );
        },
      );
    }

    if (hist == null) {
      return KeyedSubtree(key: key, child: buildBody());
    }

    return Column(
      key: key,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 6),
          child: Align(
            alignment: Alignment.centerLeft,
            child: ListenableBuilder(
              listenable: hist,
              builder: (_, _) => GlassTabs<bool>(
                value: _queueShowHistory,
                accent: _accent,
                height: 32,
                onChanged: (v) => setState(() => _queueShowHistory = v),
                options: [
                  GlassTabOption(value: false, label: '当前队列 (${p.queue.length})'),
                  GlassTabOption(value: true, label: '最近播放 (${hist.count})'),
                ],
              ),
            ),
          ),
        ),
        Expanded(child: buildBody()),
      ],
    );
  }
}
