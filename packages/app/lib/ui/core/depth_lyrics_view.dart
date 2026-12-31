import 'dart:async';
import 'dart:math' as math;
import 'dart:ui';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';

import '../../domain/models/app_theme_mode.dart';
import '../../domain/models/music_models.dart';
import 'liquid_glass.dart';
import 'liquid_glass_kit.dart';
import 'motion_physics.dart';
import 'vinyl_turntable.dart';

/// 旗舰级 60/120fps 多风格歌词舞台：
/// - 闭环 RenderBox 绝对坐标锁屏引擎：无论切多少次样式、换字号、跨百行快进，永远 0.0px 精准对准黄金焦点；
/// - 自驱平滑滚动动画器（不占用 DrivenScrollActivity），滚动过程中点击任意歌词照样瞬时响应跳转；
/// - 独立 60/120fps 插值 Ticker 仅刷新当前演唱词与内联间奏呼吸点，非焦点行零重绘；
/// - 前奏 / 间奏三点呼吸点内联排布在歌词流中，彻底杜绝遮挡顶部文字。
class DepthLyricsView extends StatefulWidget {
  const DepthLyricsView({
    super.key,
    required this.lyrics,
    required this.position,
    required this.activeIndex,
    required this.onSeek,
    this.positionListenable,
    this.interpolatedPositionGetter,
    this.isPlaying = false,
    this.isLoading = false,
    this.style = LyricVisualStyle.amllFluid,
    this.fontScale = 1.0,
    this.blurEnabled = true,
    this.alignCenter = false,
    this.offsetMs = 0,
    this.tickIntervalMs = 16,
    this.showTranslation = true,
    this.accentColor = Colors.white,
    this.lowPower = false,
    this.compact = false,
    this.showInlineVinyl = false,
    this.trackTitle,
    this.trackArtist,
    this.trackCover,
  });

  final List<LyricLine> lyrics;
  final Duration position;
  final int activeIndex;
  final ValueChanged<Duration> onSeek;

  final ValueListenable<Duration>? positionListenable;
  final Duration Function()? interpolatedPositionGetter;
  final bool isPlaying;
  final bool isLoading;

  final LyricVisualStyle style;
  final double fontScale;
  final bool blurEnabled;
  final bool alignCenter;
  final int offsetMs;
  final int tickIntervalMs;
  final bool showTranslation;
  final Color accentColor;
  final bool lowPower;
  final bool compact;

  final bool showInlineVinyl;
  final String? trackTitle;
  final String? trackArtist;
  final String? trackCover;

  @override
  State<DepthLyricsView> createState() => _DepthLyricsViewState();
}

class _DepthLyricsViewState extends State<DepthLyricsView>
    with TickerProviderStateMixin {
  final ScrollController _scroll = ScrollController();
  final GlobalKey _viewportKey = GlobalKey();
  final Map<int, GlobalKey> _rowKeys = {};
  final Map<int, double> _measuredHeights = {};
  final ValueNotifier<int> _smoothMsNotifier = ValueNotifier<int>(0);

  late final Ticker _ticker;
  late final AnimationController _scrollAnim;
  double _scrollAnimFrom = 0;
  double _scrollAnimTo = 0;

  bool _userScrolling = false;
  Timer? _resumeTimer;

  int _activeIndex = -1;
  int _cascadeToken = 0;
  int _scrollDirection = 1;
  double _viewportHeight = 460;
  int _scrollRequestToken = 0;
  int _lastTickElapsedMs = -100;

  @override
  void initState() {
    super.initState();
    _smoothMsNotifier.value = _computeCurrentMs();
    _activeIndex = _resolveActiveIndex(_smoothMsNotifier.value);
    widget.positionListenable?.addListener(_onExternalPosition);
    _ticker = createTicker(_onTick);
    _scrollAnim = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 560),
    )..addListener(_onScrollAnimTick);
    _syncTickerState();

    if (_activeIndex >= 0 && _usesScrollableList) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        _alignToIndex(_activeIndex, immediate: true);
      });
    }
  }

  @override
  void didUpdateWidget(covariant DepthLyricsView oldWidget) {
    super.didUpdateWidget(oldWidget);

    if (oldWidget.positionListenable != widget.positionListenable) {
      oldWidget.positionListenable?.removeListener(_onExternalPosition);
      widget.positionListenable?.addListener(_onExternalPosition);
    }

    final lyricsChanged = !identical(oldWidget.lyrics, widget.lyrics);
    final styleChanged = oldWidget.style != widget.style ||
        oldWidget.fontScale != widget.fontScale ||
        oldWidget.showTranslation != widget.showTranslation ||
        oldWidget.alignCenter != widget.alignCenter ||
        oldWidget.offsetMs != widget.offsetMs;

    if (lyricsChanged) {
      _scrollAnim.stop();
      _rowKeys.clear();
      _measuredHeights.clear();
      _userScrolling = false;
      _resumeTimer?.cancel();
    } else if (styleChanged) {
      _scrollAnim.stop();
      _measuredHeights.clear();
      _userScrolling = false;
      _resumeTimer?.cancel();
    }

    _syncTickerState();

    final curMs = _computeCurrentMs();
    _smoothMsNotifier.value = curMs;
    final nextIdx = _resolveActiveIndex(curMs);
    final idxChanged = nextIdx != _activeIndex;
    if (idxChanged) {
      _scrollDirection = nextIdx >= _activeIndex ? 1 : -1;
      _cascadeToken++;
      _activeIndex = nextIdx;
    }

    if ((idxChanged || lyricsChanged || styleChanged) &&
        !_userScrolling &&
        _activeIndex >= 0 &&
        _usesScrollableList) {
      final jump = lyricsChanged || styleChanged;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        _alignToIndex(_activeIndex, immediate: jump);
      });
    }
  }

  bool get _usesScrollableList =>
      widget.style != LyricVisualStyle.kineticStage &&
      widget.style != LyricVisualStyle.cinemaSubtitle &&
      widget.style != LyricVisualStyle.zenVertical;

  void _syncTickerState() {
    final shouldTick = widget.isPlaying && widget.lyrics.isNotEmpty && !widget.lowPower;
    if (shouldTick && !_ticker.isActive) {
      _ticker.start();
    } else if (!shouldTick && _ticker.isActive) {
      _ticker.stop();
    }
  }

  void _onScrollAnimTick() {
    if (!mounted || !_scroll.hasClients || _userScrolling) {
      _scrollAnim.stop();
      return;
    }
    final t = MotionSprings.smoothOut.transform(_scrollAnim.value);
    final maxExtent = _scroll.position.maxScrollExtent;
    final nextOffset = (_scrollAnimFrom + (_scrollAnimTo - _scrollAnimFrom) * t).clamp(0.0, maxExtent);
    _scroll.jumpTo(nextOffset);
  }

  int _computeCurrentMs() {
    final base = widget.interpolatedPositionGetter != null
        ? widget.interpolatedPositionGetter!()
        : (widget.positionListenable?.value ?? widget.position);
    return math.max(0, base.inMilliseconds + widget.offsetMs);
  }

  void _onExternalPosition() {
    final ms = _computeCurrentMs();
    _smoothMsNotifier.value = ms;
    _checkActiveIndexChange(ms);
  }

  void _onTick(Duration elapsed) {
    final elapsedMs = elapsed.inMilliseconds;
    // 按平台性能档位节流（桌面 60fps / 安卓平衡 30fps / 极速 20fps），显著降低低端机逐字扫光 CPU 消耗
    if (elapsedMs - _lastTickElapsedMs < widget.tickIntervalMs) return;
    _lastTickElapsedMs = elapsedMs;
    final ms = _computeCurrentMs();
    if ((ms - _smoothMsNotifier.value).abs() >= 12) {
      _smoothMsNotifier.value = ms;
    }
    _checkActiveIndexChange(ms);
  }

  int _resolveActiveIndex(int posMs) {
    if (widget.lyrics.isEmpty) return -1;
    if (widget.positionListenable == null &&
        widget.interpolatedPositionGetter == null &&
        widget.activeIndex >= 0) {
      return widget.activeIndex.clamp(0, widget.lyrics.length - 1);
    }
    final targetMs = posMs + 95;
    int low = 0;
    int high = widget.lyrics.length - 1;
    int ans = -1;
    while (low <= high) {
      final mid = (low + high) >> 1;
      if (widget.lyrics[mid].time.inMilliseconds <= targetMs) {
        ans = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return ans;
  }

  void _checkActiveIndexChange(int posMs) {
    final nextIdx = _resolveActiveIndex(posMs);
    if (nextIdx == _activeIndex) return;
    final bigJump = (nextIdx - _activeIndex).abs() > 4;
    setState(() {
      _scrollDirection = nextIdx >= _activeIndex ? 1 : -1;
      _cascadeToken++;
      _activeIndex = nextIdx;
    });
    if (!_userScrolling && nextIdx >= 0 && _usesScrollableList) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        _alignToIndex(nextIdx, immediate: bigJump);
      });
    }
  }

  double get _topPadding {
    if (widget.compact) return 44;
    return switch (widget.style) {
      LyricVisualStyle.vinylRecord => _viewportHeight * 0.30,
      LyricVisualStyle.karaokeCenter => _viewportHeight * 0.34,
      _ => _viewportHeight * 0.28,
    };
  }

  double get _bottomPadding => widget.compact ? 88 : _viewportHeight * 0.52;

  double get _focusRatio => switch (widget.style) {
        LyricVisualStyle.vinylRecord => 0.42,
        LyricVisualStyle.karaokeCenter => 0.44,
        _ => 0.34,
      };

  double get _averageRowHeight {
    if (_measuredHeights.isEmpty) {
      final base = widget.compact ? 56.0 : 88.0;
      return base * widget.fontScale;
    }
    double sum = 0;
    for (final h in _measuredHeights.values) {
      sum += h;
    }
    return sum / _measuredHeights.length;
  }

  /// 精准测量目标行在视口内的实际像素偏移误差；若该行当前已挂载，返回需要滚动到的绝对准确偏移量。
  double? _exactOffsetForMountedRow(int idx) {
    final rowCtx = _rowKeys[idx]?.currentContext;
    final vpCtx = _viewportKey.currentContext;
    if (rowCtx == null || vpCtx == null || !_scroll.hasClients) return null;
    final rowBox = rowCtx.findRenderObject();
    final vpBox = vpCtx.findRenderObject();
    if (rowBox is! RenderBox || vpBox is! RenderBox || !rowBox.hasSize || !vpBox.hasSize) {
      return null;
    }
    final vpHeight = vpBox.size.height;
    final rowTopInVp = rowBox.localToGlobal(Offset.zero, ancestor: vpBox).dy;
    final desiredTopInVp = vpHeight * _focusRatio - rowBox.size.height * 0.5;
    final delta = rowTopInVp - desiredTopInVp;
    return (_scroll.offset + delta).clamp(0.0, _scroll.position.maxScrollExtent);
  }

  /// 闭环绝对坐标锁屏：已挂载直接按 RenderBox 零误差对齐；未挂载先按实测均值迫近，再逐帧收敛至 0.0px 误差。
  void _alignToIndex(int idx, {bool immediate = false}) {
    if (!mounted || !_scroll.hasClients || idx < 0 || idx >= widget.lyrics.length) return;
    final token = ++_scrollRequestToken;
    _convergeToIndex(idx, token: token, immediate: immediate, retriesLeft: 6);
  }

  void _convergeToIndex(
    int idx, {
    required int token,
    required bool immediate,
    required int retriesLeft,
  }) {
    if (!mounted || !_scroll.hasClients || _userScrolling || token != _scrollRequestToken) return;

    final exact = _exactOffsetForMountedRow(idx);
    if (exact != null) {
      final diff = (exact - _scroll.offset).abs();
      if (immediate || diff < 3.0) {
        _scrollAnim.stop();
        if (diff >= 1.5) _scroll.jumpTo(exact);
      } else {
        _scrollAnimFrom = _scroll.offset;
        _scrollAnimTo = exact;
        _scrollAnim
          ..duration = Duration(milliseconds: (420 + diff.clamp(0, 320) * 0.5).round())
          ..forward(from: 0.0);
      }
      // 布局字体缩放动画（AnimatedContainer）完成后做一次二次校验，确保绝不跑偏
      if (retriesLeft > 0 && immediate) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (!mounted || token != _scrollRequestToken || _userScrolling) return;
          final check = _exactOffsetForMountedRow(idx);
          if (check != null && (check - _scroll.offset).abs() > 4.0) {
            _scroll.jumpTo(check);
          }
        });
      }
      return;
    }

    // 目标行在屏幕外尚未构建：先根据当前视口已挂载行号与目标行号的距离估算精准一步跳过去
    final avgH = _averageRowHeight;
    double estTarget;
    int? anchorIdx;
    double? anchorOffset;
    for (final entry in _rowKeys.entries) {
      final ctx = entry.value.currentContext;
      if (ctx != null) {
        final box = ctx.findRenderObject();
        final vpBox = _viewportKey.currentContext?.findRenderObject();
        if (box is RenderBox && vpBox is RenderBox && box.hasSize && vpBox.hasSize) {
          anchorIdx = entry.key;
          final rowTopInVp = box.localToGlobal(Offset.zero, ancestor: vpBox).dy;
          final desiredTopInVp = vpBox.size.height * _focusRatio - box.size.height * 0.5;
          anchorOffset = _scroll.offset + (rowTopInVp - desiredTopInVp);
          break;
        }
      }
    }

    if (anchorIdx != null && anchorOffset != null) {
      estTarget = anchorOffset + (idx - anchorIdx) * avgH;
    } else {
      estTarget = _topPadding + idx * avgH - _viewportHeight * _focusRatio;
    }

    final clamped = estTarget.clamp(0.0, _scroll.position.maxScrollExtent);
    _scrollAnim.stop();
    _scroll.jumpTo(clamped);

    if (retriesLeft > 0) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        _convergeToIndex(
          idx,
          token: token,
          immediate: immediate,
          retriesLeft: retriesLeft - 1,
        );
      });
    }
  }

  void _onUserScrollStart() {
    _scrollAnim.stop();
    _resumeTimer?.cancel();
    if (!_userScrolling) {
      setState(() => _userScrolling = true);
    }
  }

  void _onUserScrollEnd() {
    _resumeTimer?.cancel();
    _resumeTimer = Timer(const Duration(milliseconds: 2400), () {
      if (!mounted) return;
      setState(() => _userScrolling = false);
      if (_activeIndex >= 0 && _usesScrollableList) {
        _alignToIndex(_activeIndex, immediate: false);
      }
    });
  }

  void _onLineTap(LyricLine line) {
    HapticFeedback.selectionClick();
    _scrollAnim.stop();
    _resumeTimer?.cancel();
    setState(() => _userScrolling = false);
    final rawTargetMs = math.max(0, line.time.inMilliseconds - widget.offsetMs);
    widget.onSeek(Duration(milliseconds: rawTargetMs));
  }

  @override
  void dispose() {
    widget.positionListenable?.removeListener(_onExternalPosition);
    _resumeTimer?.cancel();
    _scrollAnim.dispose();
    _ticker.dispose();
    _smoothMsNotifier.dispose();
    _scroll.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (widget.isLoading && widget.lyrics.isEmpty) {
      return _LyricsLoadingShimmer(accentColor: widget.accentColor);
    }

    if (widget.lyrics.isEmpty) {
      if (widget.style == LyricVisualStyle.vinylRecord && widget.showInlineVinyl) {
        return Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            VinylTurntableWidget(
              coverUrl: widget.trackCover,
              isPlaying: widget.isPlaying,
              accentColor: widget.accentColor,
              size: widget.compact ? 150 : 230,
              lowPower: widget.lowPower,
            ),
            const SizedBox(height: 20),
            Text(
              '纯音乐 · 静享黑胶质感',
              style: TextStyle(color: Colors.white.withValues(alpha: 0.5), fontSize: 13.5),
            ),
          ],
        );
      }
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.lyrics_outlined, size: 36, color: Colors.white.withValues(alpha: 0.30)),
            const SizedBox(height: 10),
            Text(
              '纯音乐或暂无滚动歌词',
              style: TextStyle(color: Colors.white.withValues(alpha: 0.45), fontSize: 14),
            ),
          ],
        ),
      );
    }

    if (widget.style == LyricVisualStyle.kineticStage) {
      return _KineticStageView(
        lyrics: widget.lyrics,
        activeIndex: _activeIndex,
        smoothMsListenable: _smoothMsNotifier,
        fontScale: widget.fontScale,
        showTranslation: widget.showTranslation,
        accentColor: widget.accentColor,
        compact: widget.compact,
        onSeekLine: _onLineTap,
      );
    }

    if (widget.style == LyricVisualStyle.cinemaSubtitle) {
      return _CinemaSubtitleStageView(
        lyrics: widget.lyrics,
        activeIndex: _activeIndex,
        smoothMsListenable: _smoothMsNotifier,
        fontScale: widget.fontScale,
        showTranslation: widget.showTranslation,
        accentColor: widget.accentColor,
        compact: widget.compact,
        trackTitle: widget.trackTitle,
        trackArtist: widget.trackArtist,
        onSeekLine: _onLineTap,
      );
    }

    if (widget.style == LyricVisualStyle.zenVertical) {
      return _ZenVerticalStageView(
        lyrics: widget.lyrics,
        activeIndex: _activeIndex,
        smoothMsListenable: _smoothMsNotifier,
        fontScale: widget.fontScale,
        showTranslation: widget.showTranslation,
        accentColor: widget.accentColor,
        compact: widget.compact,
        trackTitle: widget.trackTitle,
        trackArtist: widget.trackArtist,
        onSeekLine: _onLineTap,
      );
    }

    Widget stage = LayoutBuilder(
      builder: (context, constraints) {
        final nextH = constraints.maxHeight > 80 ? constraints.maxHeight : 460.0;
        if ((nextH - _viewportHeight).abs() > 8) {
          _viewportHeight = nextH;
          if (!_userScrolling && _activeIndex >= 0) {
            WidgetsBinding.instance.addPostFrameCallback((_) {
              _alignToIndex(_activeIndex, immediate: true);
            });
          }
        }

        final showIntroDotsSlot = widget.lyrics.isNotEmpty &&
            widget.lyrics.first.time.inMilliseconds > 2600;

        return Stack(
          fit: StackFit.expand,
          children: [
            if (widget.style == LyricVisualStyle.editorialPoster && !widget.compact)
              _EditorialBackdropOverlay(
                activeIndex: _activeIndex,
                totalCount: widget.lyrics.length,
                trackTitle: widget.trackTitle,
                trackArtist: widget.trackArtist,
                accentColor: widget.accentColor,
              ),

            if (widget.style == LyricVisualStyle.studioTimecode && !widget.compact)
              Positioned(
                top: 0,
                left: 12,
                right: 12,
                child: _StudioTelemetryBar(
                  smoothMsListenable: _smoothMsNotifier,
                  activeIndex: _activeIndex,
                  totalCount: widget.lyrics.length,
                  offsetMs: widget.offsetMs,
                  accentColor: widget.accentColor,
                ),
              ),

            Padding(
              padding: EdgeInsets.only(
                top: widget.style == LyricVisualStyle.studioTimecode && !widget.compact ? 28 : 0,
              ),
              child: _wrapEdgeFade(
                viewportKey: _viewportKey,
                disableMask: widget.lowPower,
                child: NotificationListener<ScrollNotification>(
                  onNotification: (n) {
                    if (n is ScrollStartNotification && n.dragDetails != null) {
                      _onUserScrollStart();
                    } else if (n is ScrollEndNotification && _userScrolling) {
                      _onUserScrollEnd();
                    }
                    return false;
                  },
                  child: ListView.builder(
                    controller: _scroll,
                    physics: const BouncingScrollPhysics(),
                    padding: EdgeInsets.only(
                      top: _topPadding,
                      bottom: _bottomPadding,
                      left: widget.compact ? 8 : 16,
                      right: widget.compact ? 8 : 16,
                    ),
                    itemCount: widget.lyrics.length + (showIntroDotsSlot ? 1 : 0),
                    itemBuilder: (context, rawIdx) {
                      if (showIntroDotsSlot && rawIdx == 0) {
                        return _InlineInterludeDots(
                          startMs: 0,
                          endMs: widget.lyrics.first.time.inMilliseconds,
                          smoothMsListenable: _smoothMsNotifier,
                          accentColor: widget.accentColor,
                          centered: _isCenteredLayout,
                          isIntro: true,
                        );
                      }
                      final index = showIntroDotsSlot ? rawIdx - 1 : rawIdx;
                      return _buildLyricRow(index);
                    },
                  ),
                ),
              ),
            ),

            if (_userScrolling && _activeIndex >= 0)
              Positioned(
                right: 14,
                bottom: 14,
                child: GlassButton(
                  icon: Icons.my_location_rounded,
                  label: '回到当前',
                  size: GlassButtonSize.sm,
                  style: GlassSurfaceStyle.hybrid,
                  foregroundColor: Colors.white,
                  onTap: () {
                    _resumeTimer?.cancel();
                    setState(() => _userScrolling = false);
                    _alignToIndex(_activeIndex, immediate: false);
                  },
                ),
              ),
          ],
        );
      },
    );

    if (widget.style == LyricVisualStyle.vinylRecord && widget.showInlineVinyl) {
      return Column(
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 6, bottom: 8),
            child: VinylTurntableWidget(
              coverUrl: widget.trackCover,
              isPlaying: widget.isPlaying,
              accentColor: widget.accentColor,
              size: widget.compact ? 142 : 216,
              lowPower: widget.lowPower,
            ),
          ),
          Expanded(child: stage),
        ],
      );
    }

    return stage;
  }

  bool get _isCenteredLayout =>
      widget.alignCenter ||
      widget.style == LyricVisualStyle.karaokeCenter ||
      widget.style == LyricVisualStyle.vinylRecord ||
      widget.style == LyricVisualStyle.neonGlow;

  /// 低功耗/极速模式跳过全屏 ShaderMask 离屏 FBO 拷贝，大幅降低低端安卓 GPU 负载
  Widget _wrapEdgeFade({
    required GlobalKey viewportKey,
    required bool disableMask,
    required Widget child,
  }) {
    if (disableMask) {
      return KeyedSubtree(key: viewportKey, child: child);
    }
    return ShaderMask(
      key: viewportKey,
      shaderCallback: (rect) => const LinearGradient(
        begin: Alignment.topCenter,
        end: Alignment.bottomCenter,
        colors: [
          Colors.transparent,
          Colors.white,
          Colors.white,
          Colors.transparent,
        ],
        stops: [0.0, 0.13, 0.85, 1.0],
      ).createShader(rect),
      blendMode: BlendMode.dstIn,
      child: child,
    );
  }

  /// 估算当前行的真实人声演唱时长（ms）：
  /// - 若存在真实逐字时间戳，直接取末字结束时间；
  /// - 标准 LRC 在长间奏前按字数估算人声时长，避免逐字扫光在 7~12 秒间奏里缓慢拖尾并与三点呼吸点撞车。
  int _estimateVocalDurationMs(LyricLine line, int nextStartMs) {
    final startMs = line.time.inMilliseconds;
    final rawGap = (nextStartMs - startMs).clamp(650, 12000);
    if (line.words.isNotEmpty && line.words.last.endTime != null) {
      final exact = line.words.last.endTime!.inMilliseconds - startMs;
      if (exact >= 350 && exact <= rawGap) return exact;
    }
    if (rawGap <= 5600) return rawGap;

    // 统计有效发声单位（中文每字约 1 单位，英文单词按长度折算）
    final trimmed = line.text.trim();
    int units = 0;
    for (final rune in trimmed.runes) {
      if (rune > 0x2E7F) {
        units += 2;
      } else if (rune != 0x20) {
        units += 1;
      }
    }
    final estimated = (units * 135).clamp(2200, 4800);
    return math.min(estimated, rawGap - 1800).clamp(1400, rawGap);
  }

  Widget _buildLyricRow(int index) {
    final line = widget.lyrics[index];
    final isActive = index == _activeIndex;
    final distance = _activeIndex >= 0 ? (index - _activeIndex).abs() : index;
    final hasNext = index + 1 < widget.lyrics.length;
    final nextStartMs = hasNext
        ? widget.lyrics[index + 1].time.inMilliseconds
        : line.time.inMilliseconds + 4400;
    final vocalDurationMs = _estimateVocalDurationMs(line, nextStartMs);
    final interludeStartMs = line.time.inMilliseconds + vocalDurationMs + 320;
    final hasLongInterludeAfter =
        hasNext && (nextStartMs - interludeStartMs) >= 2400;

    final styleAllowsBlur = widget.style == LyricVisualStyle.amllFluid ||
        widget.style == LyricVisualStyle.editorialPoster ||
        widget.style == LyricVisualStyle.vinylRecord ||
        widget.style == LyricVisualStyle.glassCardFlow ||
        widget.style == LyricVisualStyle.neonGlow;
    final double blurSigma = (!styleAllowsBlur ||
            !widget.blurEnabled ||
            _userScrolling ||
            widget.lowPower ||
            isActive)
        ? 0.0
        : distance == 1
            ? 0.72
            : distance == 2
                ? 1.65
                : 2.65;

    final double opacity = _userScrolling
        ? (isActive ? 1.0 : 0.70)
        : isActive
            ? 1.0
            : switch (widget.style) {
                LyricVisualStyle.karaokeCenter => distance == 1 ? 0.56 : 0.28,
                LyricVisualStyle.studioTimecode => distance == 1 ? 0.58 : 0.30,
                LyricVisualStyle.neonGlow => distance == 1 ? 0.44 : 0.22,
                LyricVisualStyle.glassCardFlow => distance == 1 ? 0.50 : 0.24,
                _ => distance == 1
                    ? 0.52
                    : distance == 2
                        ? 0.31
                        : 0.17,
              };

    final double baseActiveSize = switch (widget.style) {
      LyricVisualStyle.editorialPoster => widget.compact ? 20.0 : 28.0,
      LyricVisualStyle.karaokeCenter => widget.compact ? 19.5 : 26.0,
      LyricVisualStyle.neonGlow => widget.compact ? 20.0 : 27.5,
      LyricVisualStyle.glassCardFlow => widget.compact ? 19.0 : 25.0,
      LyricVisualStyle.studioTimecode => widget.compact ? 17.5 : 22.0,
      LyricVisualStyle.vinylRecord => widget.compact ? 18.5 : 24.0,
      _ => widget.compact ? 19.5 : 26.5,
    };
    final double baseInactiveSize = switch (widget.style) {
      LyricVisualStyle.editorialPoster => widget.compact ? 15.0 : 19.5,
      LyricVisualStyle.studioTimecode => widget.compact ? 14.5 : 17.5,
      LyricVisualStyle.glassCardFlow => widget.compact ? 14.5 : 18.5,
      _ => widget.compact ? 15.5 : 20.5,
    };

    final fontSize = (isActive ? baseActiveSize : baseInactiveSize) * widget.fontScale;
    final textAlign = _isCenteredLayout ? TextAlign.center : TextAlign.left;
    final crossAlign = _isCenteredLayout ? CrossAxisAlignment.center : CrossAxisAlignment.start;

    Widget content = _buildStyledRowContent(
      index: index,
      line: line,
      isActive: isActive,
      vocalDurationMs: vocalDurationMs,
      fontSize: fontSize,
      opacity: opacity,
      textAlign: textAlign,
      crossAlign: crossAlign,
    );

    if (blurSigma > 0.05) {
      content = ImageFiltered(
        imageFilter: ImageFilter.blur(sigmaX: blurSigma, sigmaY: blurSigma),
        child: content,
      );
    }

    final cascadeEnabled = !widget.lowPower && !_userScrolling && distance <= 5;
    final Widget rowBody = cascadeEnabled
        ? _CascadeSpringWrapper(
            cascadeToken: _cascadeToken,
            distance: distance,
            direction: _scrollDirection,
            child: content,
          )
        : content;

    final rowKey = _rowKeys.putIfAbsent(index, GlobalKey.new);

    return RepaintBoundary(
      child: _MeasureHeightBox(
        onHeight: (h) {
          if (h > 10 && (_measuredHeights[index] == null || (_measuredHeights[index]! - h).abs() > 2)) {
            _measuredHeights[index] = h;
          }
        },
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: crossAlign,
          children: [
            GestureDetector(
              key: rowKey,
              behavior: HitTestBehavior.opaque,
              onTap: () => _onLineTap(line),
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 320),
                curve: MotionSprings.smoothOut,
                padding: widget.style == LyricVisualStyle.glassCardFlow && isActive
                    ? EdgeInsets.zero
                    : EdgeInsets.symmetric(
                        vertical: (widget.compact ? 8.5 : 12.5) * widget.fontScale.clamp(0.9, 1.18),
                        horizontal: widget.style == LyricVisualStyle.karaokeCenter
                            ? 14
                            : widget.style == LyricVisualStyle.neonGlow
                                ? 14
                                : 10,
                      ),
                margin: (widget.style == LyricVisualStyle.karaokeCenter ||
                            widget.style == LyricVisualStyle.glassCardFlow) &&
                        isActive
                    ? const EdgeInsets.symmetric(vertical: 6)
                    : EdgeInsets.zero,
                decoration: widget.style == LyricVisualStyle.karaokeCenter && isActive
                    ? BoxDecoration(
                        borderRadius: BorderRadius.circular(18),
                        color: Colors.white.withValues(alpha: 0.09),
                        border: Border.all(
                          color: widget.accentColor.withValues(alpha: 0.34),
                          width: 0.8,
                        ),
                      )
                    : null,
                transformAlignment: _isCenteredLayout ? Alignment.center : Alignment.centerLeft,
                transform: Matrix4.diagonal3Values(
                  isActive ? 1.032 : 0.985,
                  isActive ? 1.032 : 0.985,
                  1.0,
                ),
                child: widget.style == LyricVisualStyle.glassCardFlow && isActive
                    ? LiquidGlassSurface(
                        borderRadius: BorderRadius.circular(22),
                        style: GlassSurfaceStyle.tinted,
                        tint: widget.accentColor,
                        customRimColor: Color.lerp(Colors.white, widget.accentColor, 0.34),
                        opacity: 0.19,
                        borderOpacity: 0.48,
                        blur: widget.lowPower ? 0 : 18,
                        showShadow: true,
                        lowPower: widget.lowPower,
                        padding: EdgeInsets.symmetric(
                          vertical: (widget.compact ? 9.5 : 13.5) * widget.fontScale.clamp(0.9, 1.18),
                          horizontal: 16,
                        ),
                        child: rowBody,
                      )
                    : rowBody,
              ),
            ),
            // 长间奏三点呼吸点仅在当前句演唱扫光结束后才柔和浮现，绝不撞车或叠字
            if (isActive && hasLongInterludeAfter)
              _InlineInterludeDots(
                startMs: interludeStartMs,
                endMs: nextStartMs,
                smoothMsListenable: _smoothMsNotifier,
                accentColor: widget.accentColor,
                centered: _isCenteredLayout,
                isIntro: false,
              ),
          ],
        ),
      ),
    );
  }

  Widget _buildStyledRowContent({
    required int index,
    required LyricLine line,
    required bool isActive,
    required int vocalDurationMs,
    required double fontSize,
    required double opacity,
    required TextAlign textAlign,
    required CrossAxisAlignment crossAlign,
  }) {
    final mainTextWidget = isActive
        ? ValueListenableBuilder<int>(
            valueListenable: _smoothMsNotifier,
            builder: (_, curMs, _) {
              final startMs = line.time.inMilliseconds;
              final progress = ((curMs - startMs) / vocalDurationMs).clamp(0.0, 1.0);
              return _FluidSweepLyricText(
                line: line,
                curMs: curMs,
                progress: progress,
                fontSize: fontSize,
                accentColor: widget.accentColor,
                textAlign: textAlign,
                style: widget.style,
              );
            },
          )
        : Text(
            line.text,
            textAlign: textAlign,
            style: TextStyle(
              fontSize: fontSize,
              height: 1.32,
              fontWeight: widget.style == LyricVisualStyle.editorialPoster
                  ? FontWeight.w600
                  : FontWeight.w700,
              letterSpacing: widget.style == LyricVisualStyle.editorialPoster ? 0.3 : -0.3,
              fontStyle: widget.style == LyricVisualStyle.editorialPoster && index.isOdd
                  ? FontStyle.italic
                  : FontStyle.normal,
              color: Colors.white.withValues(alpha: opacity),
            ),
          );

    final translationWidget =
        (widget.showTranslation && line.translation != null && line.translation!.isNotEmpty)
            ? Padding(
                padding: const EdgeInsets.only(top: 5),
                child: Text(
                  line.translation!,
                  textAlign: textAlign,
                  style: TextStyle(
                    fontSize: (widget.compact ? 12.5 : 14.5) * widget.fontScale,
                    height: 1.36,
                    fontWeight: isActive ? FontWeight.w500 : FontWeight.w400,
                    fontStyle: widget.style == LyricVisualStyle.editorialPoster
                        ? FontStyle.italic
                        : FontStyle.normal,
                    color: Colors.white.withValues(alpha: isActive ? 0.80 : opacity * 0.78),
                  ),
                ),
              )
            : null;

    if (widget.style == LyricVisualStyle.studioTimecode) {
      return Container(
        padding: const EdgeInsets.only(bottom: 6),
        decoration: BoxDecoration(
          border: Border(
            bottom: BorderSide(
              color: Colors.white.withValues(alpha: isActive ? 0.14 : 0.045),
              width: 0.7,
            ),
          ),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            AnimatedContainer(
              duration: const Duration(milliseconds: 240),
              width: 3,
              height: isActive ? 26 * widget.fontScale : 14,
              margin: const EdgeInsets.only(top: 4, right: 10),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(2),
                color: isActive ? widget.accentColor : Colors.white.withValues(alpha: 0.14),
                boxShadow: isActive
                    ? [BoxShadow(color: widget.accentColor.withValues(alpha: 0.7), blurRadius: 10)]
                    : null,
              ),
            ),
            Padding(
              padding: const EdgeInsets.only(top: 4, right: 12),
              child: Text(
                '[${formatDuration(line.time)}]',
                style: TextStyle(
                  fontFamily: 'monospace',
                  fontSize: (widget.compact ? 10.5 : 11.8) * widget.fontScale.clamp(0.9, 1.15),
                  fontWeight: isActive ? FontWeight.w700 : FontWeight.w500,
                  fontFeatures: const [FontFeature.tabularFigures()],
                  color: isActive
                      ? widget.accentColor
                      : Colors.white.withValues(alpha: opacity * 0.65),
                ),
              ),
            ),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  mainTextWidget,
                  ?translationWidget,
                ],
              ),
            ),
          ],
        ),
      );
    }

    if (widget.style == LyricVisualStyle.editorialPoster) {
      return Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment:
            _isCenteredLayout ? MainAxisAlignment.center : MainAxisAlignment.start,
        children: [
          if (!_isCenteredLayout)
            AnimatedContainer(
              duration: const Duration(milliseconds: 300),
              width: isActive ? 2.5 : 0,
              height: isActive ? 34 * widget.fontScale : 0,
              margin: EdgeInsets.only(top: 4, right: isActive ? 14 : 0),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(2),
                color: widget.accentColor,
              ),
            ),
          Expanded(
            child: Column(
              crossAxisAlignment: crossAlign,
              children: [
                if (isActive && !widget.compact)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 4),
                    child: Text(
                      'VERSE ${(index + 1).toString().padLeft(2, '0')}',
                      style: TextStyle(
                        color: widget.accentColor.withValues(alpha: 0.82),
                        fontSize: 10,
                        fontWeight: FontWeight.w700,
                        letterSpacing: 2.2,
                      ),
                    ),
                  ),
                mainTextWidget,
                ?translationWidget,
              ],
            ),
          ),
        ],
      );
    }

    if (widget.style == LyricVisualStyle.neonGlow) {
      final secondaryNeon = HSLColor.fromColor(widget.accentColor)
          .withHue((HSLColor.fromColor(widget.accentColor).hue + 145) % 360)
          .withSaturation(0.92)
          .withLightness(0.62)
          .toColor();
      return SizedBox(
        width: double.infinity,
        child: Column(
          crossAxisAlignment: crossAlign,
          children: [
            mainTextWidget,
            if (isActive)
              ValueListenableBuilder<int>(
                valueListenable: _smoothMsNotifier,
                builder: (_, curMs, _) {
                  final startMs = line.time.inMilliseconds;
                  final progress = ((curMs - startMs) / vocalDurationMs).clamp(0.0, 1.0);
                  return Padding(
                    padding: const EdgeInsets.only(top: 8, bottom: 2),
                    child: Align(
                      alignment: _isCenteredLayout ? Alignment.center : Alignment.centerLeft,
                      child: Container(
                        width: widget.compact ? 110 : 168,
                        height: 2.8,
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(4),
                          color: Colors.white.withValues(alpha: 0.12),
                        ),
                        child: Align(
                          alignment: Alignment.centerLeft,
                          child: FractionallySizedBox(
                            widthFactor: progress.clamp(0.06, 1.0),
                            child: Container(
                              decoration: BoxDecoration(
                                borderRadius: BorderRadius.circular(4),
                                gradient: LinearGradient(
                                  colors: [widget.accentColor, secondaryNeon],
                                ),
                                boxShadow: [
                                  BoxShadow(
                                    color: widget.accentColor.withValues(alpha: 0.85),
                                    blurRadius: 10,
                                  ),
                                  BoxShadow(
                                    color: secondaryNeon.withValues(alpha: 0.65),
                                    blurRadius: 16,
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  );
                },
              ),
            ?translationWidget,
          ],
        ),
      );
    }

    if (widget.style == LyricVisualStyle.glassCardFlow) {
      return SizedBox(
        width: double.infinity,
        child: Column(
          crossAxisAlignment: crossAlign,
          children: [
            if (isActive) ...[
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    width: 6.5,
                    height: 6.5,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: widget.accentColor,
                      boxShadow: [
                        BoxShadow(color: widget.accentColor.withValues(alpha: 0.85), blurRadius: 8),
                      ],
                    ),
                  ),
                  const SizedBox(width: 6),
                  Text(
                    formatDuration(line.time),
                    style: TextStyle(
                      fontFamily: 'monospace',
                      fontSize: 10.5,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 0.8,
                      color: Color.lerp(Colors.white, widget.accentColor, 0.45),
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 6),
            ],
            mainTextWidget,
            ?translationWidget,
            if (isActive) ...[
              const SizedBox(height: 10),
              ValueListenableBuilder<int>(
                valueListenable: _smoothMsNotifier,
                builder: (_, curMs, _) {
                  final startMs = line.time.inMilliseconds;
                  final progress = ((curMs - startMs) / vocalDurationMs).clamp(0.0, 1.0);
                  return ClipRRect(
                    borderRadius: BorderRadius.circular(2),
                    child: LinearProgressIndicator(
                      value: progress,
                      minHeight: 2.2,
                      backgroundColor: Colors.white.withValues(alpha: 0.12),
                      color: Color.lerp(Colors.white, widget.accentColor, 0.55),
                    ),
                  );
                },
              ),
            ],
          ],
        ),
      );
    }

    return SizedBox(
      width: double.infinity,
      child: Column(
        crossAxisAlignment: crossAlign,
        children: [
          mainTextWidget,
          ?translationWidget,
        ],
      ),
    );
  }
}

/// 120fps 逐词/逐字双层光学扫光与轻浮引擎：
/// - 彻底杜绝 ShaderMask(srcIn) 叠加 TextStyle.shadows 产生的矩形暗块与切边瑕疵；
/// - 底层绘制高对比清晰未唱字与按进度柔和呼吸的霓虹外光晕（不进裁剪蒙版）；
/// - 顶层仅对无阴影纯字形执行 dstIn 羽化渐变扫光，斜体字尾加安全留白，边缘丝滑锐利。
class _FluidSweepLyricText extends StatelessWidget {
  const _FluidSweepLyricText({
    required this.line,
    required this.curMs,
    required this.progress,
    required this.fontSize,
    required this.accentColor,
    required this.textAlign,
    required this.style,
  });

  final LyricLine line;
  final int curMs;
  final double progress;
  final double fontSize;
  final Color accentColor;
  final TextAlign textAlign;
  final LyricVisualStyle style;

  double _wordProgress(LyricWord w) {
    if (w.startTime != null && w.endTime != null) {
      final s = w.startTime!.inMilliseconds;
      final e = math.max(s + 80, w.endTime!.inMilliseconds);
      return ((curMs - s) / (e - s)).clamp(0.0, 1.0);
    }
    final span = math.max(0.015, w.endFraction - w.startFraction);
    return ((progress - w.startFraction) / span).clamp(0.0, 1.0);
  }

  @override
  Widget build(BuildContext context) {
    final isKaraoke = style == LyricVisualStyle.karaokeCenter;
    final isKinetic = style == LyricVisualStyle.kineticStage;
    final isNeon = style == LyricVisualStyle.neonGlow;

    // 已唱字高亮色：以高明度纯白为核，融合少量主题色，深色背景上始终通透夺目
    final litColor = isKaraoke
        ? Color.lerp(Colors.white, accentColor, 0.24)!
        : isNeon
            ? Color.lerp(Colors.white, accentColor, 0.14)!
            : Colors.white;

    // 未唱字底色：始终以高亮度白为基调（避免暗紫/暗蓝主题色在深底上发黑看不清）
    final unlitColor = isNeon
        ? Color.lerp(Colors.white, accentColor, 0.12)!.withValues(alpha: 0.56)
        : isKaraoke
            ? Colors.white.withValues(alpha: 0.48)
            : Colors.white.withValues(alpha: 0.50);

    final baseTextStyle = TextStyle(
      fontSize: fontSize,
      height: 1.32,
      fontWeight: FontWeight.w800,
      fontStyle: isNeon ? FontStyle.italic : FontStyle.normal,
      letterSpacing: style == LyricVisualStyle.editorialPoster
          ? 0.2
          : isNeon
              ? 0.35
              : -0.45,
      color: Colors.white,
    );

    final secondaryNeon = isNeon
        ? HSLColor.fromColor(accentColor)
            .withHue((HSLColor.fromColor(accentColor).hue + 145) % 360)
            .withSaturation(0.90)
            .withLightness(0.64)
            .toColor()
        : accentColor;

    final litShadows = isNeon
        ? [
            Shadow(color: Colors.white.withValues(alpha: 0.55), blurRadius: 5),
            Shadow(color: accentColor.withValues(alpha: 0.68), blurRadius: 14),
            Shadow(
              color: secondaryNeon.withValues(alpha: 0.44),
              blurRadius: 22,
              offset: const Offset(1.0, 0.8),
            ),
          ]
        : [
            Shadow(
              color: accentColor.withValues(alpha: isKaraoke || isKinetic ? 0.48 : 0.34),
              blurRadius: isKinetic ? 20 : 14,
            ),
            Shadow(
              color: Colors.white.withValues(alpha: 0.20),
              blurRadius: 6,
            ),
          ];

    final words = line.words;
    if (words.isNotEmpty && words.length <= 36) {
      final wrapAlign = textAlign == TextAlign.center
          ? WrapAlignment.center
          : WrapAlignment.start;

      return Semantics(
        label: line.text,
        child: Wrap(
          alignment: wrapAlign,
          runAlignment: wrapAlign,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            for (int i = 0; i < words.length; i++)
              _buildWordWidget(
                words[i],
                baseTextStyle,
                litColor,
                unlitColor,
                litShadows,
                isKinetic,
                isNeon && i == words.length - 1,
              ),
          ],
        ),
      );
    }

    final p = (0.04 + progress * 0.96).clamp(0.0, 1.0);
    return _buildDualLayerSweepText(
      text: line.text,
      baseStyle: baseTextStyle,
      litColor: litColor,
      unlitColor: unlitColor,
      litShadows: litShadows,
      progress: p,
      textAlign: textAlign,
      italicPadRight: isNeon ? 4.0 : 0.0,
    );
  }

  /// 双层零瑕疵光学扫光：
  /// 1. 底层：无裁剪的清晰未唱字 + 随进度柔化的发光晕（彻底消灭暗块与外发光硬切）；
  /// 2. 顶层：无阴影纯字形 dstIn 羽化渐变遮罩，斜体右端留白防止字尾被截断。
  Widget _buildDualLayerSweepText({
    required String text,
    required TextStyle baseStyle,
    required Color litColor,
    required Color unlitColor,
    required List<Shadow> litShadows,
    required double progress,
    required TextAlign textAlign,
    required double italicPadRight,
  }) {
    final p = progress.clamp(0.0, 1.0);
    final softEdge = (p + 0.20).clamp(0.0, 1.0);
    final glowScale = (p * p).clamp(0.0, 1.0);
    final scaledShadows = glowScale > 0.04
        ? [
            for (final s in litShadows)
              Shadow(
                color: s.color.withValues(alpha: (s.color.a * glowScale).clamp(0.0, 1.0)),
                blurRadius: s.blurRadius,
                offset: s.offset,
              ),
          ]
        : null;

    final pad = italicPadRight > 0 ? EdgeInsets.only(right: italicPadRight) : EdgeInsets.zero;

    return Stack(
      clipBehavior: Clip.none,
      children: [
        // 底层：清晰未唱字 + 柔滑外发光（不进 ShaderMask，绝不会出现暗紫方框）
        Padding(
          padding: pad,
          child: Text(
            text,
            textAlign: textAlign,
            style: baseStyle.copyWith(
              color: unlitColor,
              shadows: scaledShadows,
            ),
          ),
        ),
        // 顶层：纯字形羽化扫光（无 shadows，边缘丝滑锐利）
        Positioned.fill(
          child: IgnorePointer(
            child: ShaderMask(
              shaderCallback: (bounds) => LinearGradient(
                begin: Alignment.centerLeft,
                end: Alignment.centerRight,
                colors: const [Colors.white, Colors.white, Colors.transparent],
                stops: [0.0, p, softEdge],
              ).createShader(bounds),
              blendMode: BlendMode.dstIn,
              child: Padding(
                padding: pad,
                child: Text(
                  text,
                  textAlign: textAlign,
                  style: baseStyle.copyWith(color: litColor),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }

  Widget _buildWordWidget(
    LyricWord w,
    TextStyle baseStyle,
    Color litColor,
    Color unlitColor,
    List<Shadow> litShadows,
    bool isKinetic,
    bool padItalicTail,
  ) {
    final wp = _wordProgress(w);
    final italicPad = padItalicTail ? 3.5 : 0.0;

    if (wp <= 0.001) {
      return Padding(
        padding: EdgeInsets.only(right: italicPad),
        child: Text(w.text, style: baseStyle.copyWith(color: unlitColor)),
      );
    }

    if (wp >= 0.999) {
      return Transform.translate(
        offset: const Offset(0, -1.0),
        child: Padding(
          padding: EdgeInsets.only(right: italicPad),
          child: Text(
            w.text,
            style: baseStyle.copyWith(color: litColor, shadows: litShadows),
          ),
        ),
      );
    }

    // 连续平滑浮起曲线：wp=0 时 0.0px，中段轻浮，wp=1 时无缝衔接 -1.0px（消除旧版末帧跳变）
    final liftY = -1.0 * wp - (isKinetic ? 2.6 : 1.6) * math.sin(wp * math.pi);
    final wordScale = 1.0 + (isKinetic ? 0.042 : 0.020) * math.sin(wp * math.pi);

    return Transform.translate(
      offset: Offset(0, liftY),
      child: Transform.scale(
        scale: wordScale,
        alignment: Alignment.bottomCenter,
        child: _buildDualLayerSweepText(
          text: w.text,
          baseStyle: baseStyle,
          litColor: litColor,
          unlitColor: unlitColor,
          litShadows: litShadows,
          progress: wp,
          textAlign: TextAlign.left,
          italicPadRight: italicPad,
        ),
      ),
    );
  }
}

/// AMLL 级联弹簧波浪包装器
class _CascadeSpringWrapper extends StatefulWidget {
  const _CascadeSpringWrapper({
    required this.cascadeToken,
    required this.distance,
    required this.direction,
    required this.child,
  });

  final int cascadeToken;
  final int distance;
  final int direction;
  final Widget child;

  @override
  State<_CascadeSpringWrapper> createState() => _CascadeSpringWrapperState();
}

class _CascadeSpringWrapperState extends State<_CascadeSpringWrapper>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;
  Timer? _delayTimer;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(
      vsync: this,
      value: 1.0,
      duration: const Duration(milliseconds: 420),
    );
  }

  @override
  void didUpdateWidget(covariant _CascadeSpringWrapper oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.cascadeToken != widget.cascadeToken) {
      _delayTimer?.cancel();
      final delayMs = (widget.distance * 34).clamp(0, 170);
      if (delayMs == 0) {
        _ctrl.forward(from: 0.0);
      } else {
        _ctrl.value = 0.0;
        _delayTimer = Timer(Duration(milliseconds: delayMs), () {
          if (mounted) _ctrl.forward(from: 0.0);
        });
      }
    }
  }

  @override
  void dispose() {
    _delayTimer?.cancel();
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _ctrl,
      builder: (_, child) {
        final t = MotionSprings.smoothOut.transform(_ctrl.value);
        final dy = (1.0 - t) * 7.5 * widget.direction;
        return Transform.translate(offset: Offset(0, dy), child: child);
      },
      child: widget.child,
    );
  }
}

/// 内联式 AMLL 三点间奏呼吸提示（顺滑展开/折叠于歌词流内，永不遮挡歌词）
class _InlineInterludeDots extends StatelessWidget {
  const _InlineInterludeDots({
    required this.startMs,
    required this.endMs,
    required this.smoothMsListenable,
    required this.accentColor,
    required this.centered,
    required this.isIntro,
  });

  final int startMs;
  final int endMs;
  final ValueListenable<int> smoothMsListenable;
  final Color accentColor;
  final bool centered;
  final bool isIntro;

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<int>(
      valueListenable: smoothMsListenable,
      builder: (_, curMs, _) {
        final active = curMs >= startMs && curMs < endMs - 220;
        final span = math.max(800, endMs - 220 - startMs);
        final p = active ? ((curMs - startMs) / span).clamp(0.0, 1.0) : 0.0;
        final breath = 0.88 + 0.12 * math.sin(curMs / 360.0);

        return AnimatedSize(
          duration: const Duration(milliseconds: 340),
          curve: MotionSprings.smoothOut,
          child: active
              ? Padding(
                  padding: EdgeInsets.fromLTRB(
                    centered ? 0 : 10,
                    isIntro ? 4 : 10,
                    centered ? 0 : 10,
                    isIntro ? 16 : 6,
                  ),
                  child: Align(
                    alignment: centered ? Alignment.center : Alignment.centerLeft,
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: List.generate(3, (i) {
                        final segStart = i / 3.0;
                        final segFill = ((p - segStart) * 3.0).clamp(0.0, 1.0);
                        final scale = (0.78 + 0.34 * segFill) * breath;
                        return Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 5),
                          child: Transform.scale(
                            scale: scale,
                            child: Container(
                              width: 9.5,
                              height: 9.5,
                              decoration: BoxDecoration(
                                shape: BoxShape.circle,
                                color: Color.lerp(
                                  Colors.white.withValues(alpha: 0.24),
                                  Colors.white,
                                  segFill,
                                ),
                                boxShadow: segFill > 0.2
                                    ? [
                                        BoxShadow(
                                          color: accentColor.withValues(alpha: 0.55 * segFill),
                                          blurRadius: 12,
                                        ),
                                      ]
                                    : null,
                              ),
                            ),
                          ),
                        );
                      }),
                    ),
                  ),
                )
              : const SizedBox.shrink(),
        );
      },
    );
  }
}

/// 风格 3：MV 巨幕动态排版（Kinetic Stage）
class _KineticStageView extends StatelessWidget {
  const _KineticStageView({
    required this.lyrics,
    required this.activeIndex,
    required this.smoothMsListenable,
    required this.fontScale,
    required this.showTranslation,
    required this.accentColor,
    required this.compact,
    required this.onSeekLine,
  });

  final List<LyricLine> lyrics;
  final int activeIndex;
  final ValueListenable<int> smoothMsListenable;
  final double fontScale;
  final bool showTranslation;
  final Color accentColor;
  final bool compact;
  final ValueChanged<LyricLine> onSeekLine;

  @override
  Widget build(BuildContext context) {
    final safeIdx = activeIndex.clamp(0, lyrics.length - 1);
    final current = lyrics[safeIdx];
    final prev = safeIdx > 0 ? lyrics[safeIdx - 1] : null;
    final next = safeIdx + 1 < lyrics.length ? lyrics[safeIdx + 1] : null;
    final nextStartMs = next != null
        ? next.time.inMilliseconds
        : current.time.inMilliseconds + 4400;

    return Padding(
      padding: EdgeInsets.symmetric(horizontal: compact ? 14 : 28, vertical: compact ? 12 : 24),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          SizedBox(
            height: compact ? 34 : 46,
            child: prev == null
                ? const SizedBox.shrink()
                : GestureDetector(
                    onTap: () => onSeekLine(prev),
                    child: Center(
                      child: Text(
                        prev.text,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          color: Colors.white.withValues(alpha: 0.24),
                          fontSize: (compact ? 13 : 16) * fontScale,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ),
          ),
          SizedBox(height: compact ? 14 : 26),
          Expanded(
            child: LayoutBuilder(
              builder: (_, box) => Center(
                child: AnimatedSwitcher(
                  duration: const Duration(milliseconds: 420),
                  switchInCurve: MotionSprings.springOut,
                  switchOutCurve: Curves.easeIn,
                  transitionBuilder: (child, anim) {
                    return FadeTransition(
                      opacity: anim,
                      child: ScaleTransition(
                        scale: Tween<double>(begin: 0.90, end: 1.0).animate(anim),
                        child: SlideTransition(
                          position: Tween<Offset>(
                            begin: const Offset(0, 0.12),
                            end: Offset.zero,
                          ).animate(anim),
                          child: child,
                        ),
                      ),
                    );
                  },
                  child: FittedBox(
                    key: ValueKey('kinetic_$safeIdx'),
                    fit: BoxFit.scaleDown,
                    alignment: Alignment.center,
                    child: SizedBox(
                      width: box.maxWidth,
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          ValueListenableBuilder<int>(
                            valueListenable: smoothMsListenable,
                            builder: (_, curMs, _) {
                              final startMs = current.time.inMilliseconds;
                              final span = (nextStartMs - startMs).clamp(650, 12000);
                              final progress = ((curMs - startMs) / span).clamp(0.0, 1.0);
                              return Column(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  _FluidSweepLyricText(
                                    line: current,
                                    curMs: curMs,
                                    progress: progress,
                                    fontSize: (compact ? 25 : 40) * fontScale,
                                    accentColor: accentColor,
                                    textAlign: TextAlign.center,
                                    style: LyricVisualStyle.kineticStage,
                                  ),
                                  SizedBox(height: compact ? 12 : 18),
                                  SizedBox(
                                    width: compact ? 96 : 148,
                                    height: 3,
                                    child: ClipRRect(
                                      borderRadius: BorderRadius.circular(2),
                                      child: LinearProgressIndicator(
                                        value: progress,
                                        backgroundColor: Colors.white.withValues(alpha: 0.12),
                                        color: accentColor,
                                      ),
                                    ),
                                  ),
                                ],
                              );
                            },
                          ),
                          if (showTranslation &&
                              current.translation != null &&
                              current.translation!.isNotEmpty) ...[
                            SizedBox(height: compact ? 10 : 16),
                            Text(
                              current.translation!,
                              textAlign: TextAlign.center,
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                color: Colors.white.withValues(alpha: 0.72),
                                fontSize: (compact ? 14 : 18.5) * fontScale,
                                fontWeight: FontWeight.w500,
                                height: 1.4,
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
          SizedBox(height: compact ? 14 : 24),
          SizedBox(
            height: compact ? 38 : 52,
            child: next == null
                ? const SizedBox.shrink()
                : GestureDetector(
                    onTap: () => onSeekLine(next),
                    child: Center(
                      child: Text(
                        next.text,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          color: Colors.white.withValues(alpha: 0.36),
                          fontSize: (compact ? 13.5 : 17) * fontScale,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ),
          ),
        ],
      ),
    );
  }
}

/// 风格 5 装饰层：杂志内页巨型章节水印 + 极细标线
class _EditorialBackdropOverlay extends StatelessWidget {
  const _EditorialBackdropOverlay({
    required this.activeIndex,
    required this.totalCount,
    required this.accentColor,
    this.trackTitle,
    this.trackArtist,
  });

  final int activeIndex;
  final int totalCount;
  final Color accentColor;
  final String? trackTitle;
  final String? trackArtist;

  @override
  Widget build(BuildContext context) {
    final displayNum = (activeIndex + 1).clamp(1, math.max(1, totalCount)).toString().padLeft(2, '0');
    return IgnorePointer(
      child: Stack(
        children: [
          Positioned(
            right: 12,
            bottom: 18,
            child: AnimatedSwitcher(
              duration: const Duration(milliseconds: 360),
              child: Text(
                displayNum,
                key: ValueKey('ed_$displayNum'),
                style: TextStyle(
                  fontSize: 132,
                  fontWeight: FontWeight.w900,
                  height: 0.9,
                  letterSpacing: -6,
                  color: Colors.white.withValues(alpha: 0.045),
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
            ),
          ),
          Positioned(
            top: 0,
            left: 16,
            right: 16,
            child: Column(
              children: [
                Row(
                  children: [
                    Text(
                      'LINER NOTES',
                      style: TextStyle(
                        color: accentColor.withValues(alpha: 0.72),
                        fontSize: 10,
                        fontWeight: FontWeight.w800,
                        letterSpacing: 2.4,
                      ),
                    ),
                    const Spacer(),
                    if (trackTitle != null && trackTitle!.isNotEmpty)
                      Flexible(
                        child: Text(
                          '${trackTitle!.toUpperCase()}${trackArtist != null ? ' — $trackArtist' : ''}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            color: Colors.white.withValues(alpha: 0.34),
                            fontSize: 10,
                            letterSpacing: 1.2,
                          ),
                        ),
                      ),
                  ],
                ),
                const SizedBox(height: 6),
                Divider(height: 1, color: Colors.white.withValues(alpha: 0.10)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// 风格 6 顶部工业录音室时间码遥测条
class _StudioTelemetryBar extends StatelessWidget {
  const _StudioTelemetryBar({
    required this.smoothMsListenable,
    required this.activeIndex,
    required this.totalCount,
    required this.offsetMs,
    required this.accentColor,
  });

  final ValueListenable<int> smoothMsListenable;
  final int activeIndex;
  final int totalCount;
  final int offsetMs;
  final Color accentColor;

  @override
  Widget build(BuildContext context) {
    return Container(
      height: 24,
      padding: const EdgeInsets.symmetric(horizontal: 10),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(8),
        color: Colors.white.withValues(alpha: 0.045),
        border: Border.all(color: Colors.white.withValues(alpha: 0.08), width: 0.7),
      ),
      child: Row(
        children: [
          Container(
            width: 6,
            height: 6,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: accentColor,
              boxShadow: [BoxShadow(color: accentColor.withValues(alpha: 0.8), blurRadius: 6)],
            ),
          ),
          const SizedBox(width: 7),
          const Text(
            'TC SYNC',
            style: TextStyle(
              fontFamily: 'monospace',
              color: Colors.white60,
              fontSize: 10,
              fontWeight: FontWeight.w700,
              letterSpacing: 1.0,
            ),
          ),
          const SizedBox(width: 10),
          ValueListenableBuilder<int>(
            valueListenable: smoothMsListenable,
            builder: (_, ms, _) {
              final d = Duration(milliseconds: ms);
              final frac = ((ms % 1000) ~/ 10).toString().padLeft(2, '0');
              return Text(
                '${formatDuration(d)}.$frac',
                style: TextStyle(
                  fontFamily: 'monospace',
                  color: accentColor,
                  fontSize: 10.5,
                  fontWeight: FontWeight.w700,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              );
            },
          ),
          const Spacer(),
          if (offsetMs != 0)
            Padding(
              padding: const EdgeInsets.only(right: 10),
              child: Text(
                'OFFSET ${offsetMs > 0 ? '+' : ''}${(offsetMs / 1000).toStringAsFixed(2)}s',
                style: const TextStyle(
                  fontFamily: 'monospace',
                  color: Colors.amberAccent,
                  fontSize: 10,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          Text(
            'LN ${(activeIndex + 1).clamp(0, totalCount).toString().padLeft(2, '0')}/${totalCount.toString().padLeft(2, '0')}',
            style: const TextStyle(
              fontFamily: 'monospace',
              color: Colors.white54,
              fontSize: 10,
              fontFeatures: [FontFeature.tabularFigures()],
            ),
          ),
        ],
      ),
    );
  }
}

/// 歌词加载中的柔光呼吸骨架屏
class _LyricsLoadingShimmer extends StatefulWidget {
  const _LyricsLoadingShimmer({required this.accentColor});

  final Color accentColor;

  @override
  State<_LyricsLoadingShimmer> createState() => _LyricsLoadingShimmerState();
}

class _LyricsLoadingShimmerState extends State<_LyricsLoadingShimmer>
    with SingleTickerProviderStateMixin {
  late final AnimationController _pulse;

  @override
  void initState() {
    super.initState();
    _pulse = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1300),
    )..repeat(reverse: true);
  }

  @override
  void dispose() {
    _pulse.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    const widths = [0.62, 0.84, 0.72, 0.56, 0.78];
    return Center(
      child: AnimatedBuilder(
        animation: _pulse,
        builder: (_, _) {
          final alpha = 0.07 + _pulse.value * 0.11;
          return Padding(
            padding: const EdgeInsets.symmetric(horizontal: 26),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                for (int i = 0; i < widths.length; i++)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 11),
                    child: FractionallySizedBox(
                      widthFactor: widths[i],
                      child: Container(
                        height: i == 1 ? 22 : 16,
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(8),
                          color: (i == 1 ? widget.accentColor : Colors.white)
                              .withValues(alpha: i == 1 ? alpha * 1.4 : alpha),
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          );
        },
      ),
    );
  }
}

/// 轻量行高测量器
class _MeasureHeightBox extends StatefulWidget {
  const _MeasureHeightBox({
    required this.onHeight,
    required this.child,
  });

  final ValueChanged<double> onHeight;
  final Widget child;

  @override
  State<_MeasureHeightBox> createState() => _MeasureHeightBoxState();
}

class _MeasureHeightBoxState extends State<_MeasureHeightBox> {
  double _lastH = -1;
  bool _scheduled = false;

  void _scheduleReport() {
    if (_scheduled) return;
    _scheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _scheduled = false;
      if (!mounted) return;
      final box = context.findRenderObject();
      if (box is RenderBox && box.hasSize) {
        final h = box.size.height;
        if ((h - _lastH).abs() > 1.5) {
          _lastH = h;
          widget.onHeight(h);
        }
      }
    });
  }

  @override
  void initState() {
    super.initState();
    _scheduleReport();
  }

  @override
  void didUpdateWidget(covariant _MeasureHeightBox oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (_lastH < 0) _scheduleReport();
  }

  @override
  Widget build(BuildContext context) {
    return widget.child;
  }
}

/// 风格 7：宽银幕电影字幕（2.39:1 遮幅黑边 · 胶片场记头 · 影院双语下三分之一字幕）
class _CinemaSubtitleStageView extends StatelessWidget {
  const _CinemaSubtitleStageView({
    required this.lyrics,
    required this.activeIndex,
    required this.smoothMsListenable,
    required this.fontScale,
    required this.showTranslation,
    required this.accentColor,
    required this.compact,
    required this.onSeekLine,
    this.trackTitle,
    this.trackArtist,
  });

  final List<LyricLine> lyrics;
  final int activeIndex;
  final ValueListenable<int> smoothMsListenable;
  final double fontScale;
  final bool showTranslation;
  final Color accentColor;
  final bool compact;
  final ValueChanged<LyricLine> onSeekLine;
  final String? trackTitle;
  final String? trackArtist;

  @override
  Widget build(BuildContext context) {
    final safeIdx = activeIndex.clamp(0, lyrics.length - 1);
    final current = lyrics[safeIdx];
    final prev = safeIdx > 0 ? lyrics[safeIdx - 1] : null;
    final next = safeIdx + 1 < lyrics.length ? lyrics[safeIdx + 1] : null;
    final nextStartMs = next != null
        ? next.time.inMilliseconds
        : current.time.inMilliseconds + 4400;

    return LayoutBuilder(
      builder: (context, constraints) {
        final barH = (constraints.maxHeight * (compact ? 0.11 : 0.135)).clamp(24.0, 56.0);
        final sceneNum = (safeIdx + 1).toString().padLeft(2, '0');
        const subtitleBg = Color(0xFF050507);

        return ClipRRect(
          borderRadius: BorderRadius.circular(compact ? 14 : 20),
          child: Container(
            decoration: BoxDecoration(
              border: Border.all(color: Colors.white.withValues(alpha: 0.10), width: 0.7),
              borderRadius: BorderRadius.circular(compact ? 14 : 20),
              gradient: RadialGradient(
                center: const Alignment(0, -0.15),
                radius: 1.15,
                colors: [
                  accentColor.withValues(alpha: 0.16),
                  Colors.black.withValues(alpha: 0.56),
                ],
              ),
            ),
            child: Column(
              children: [
                // 顶部 2.39:1 电影遮幅黑边 + 胶片场记条
                Container(
                  height: barH,
                  width: double.infinity,
                  padding: EdgeInsets.symmetric(horizontal: compact ? 12 : 18),
                  decoration: BoxDecoration(
                    color: subtitleBg,
                    border: Border(
                      bottom: BorderSide(color: Colors.white.withValues(alpha: 0.10), width: 0.6),
                    ),
                  ),
                  child: Row(
                    children: [
                      Container(
                        width: 6,
                        height: 6,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: accentColor,
                          boxShadow: [BoxShadow(color: accentColor.withValues(alpha: 0.8), blurRadius: 6)],
                        ),
                      ),
                      const SizedBox(width: 7),
                      Text(
                        'SCENE $sceneNum · 24FPS',
                        style: TextStyle(
                          fontFamily: 'monospace',
                          color: Colors.white.withValues(alpha: 0.65),
                          fontSize: compact ? 9.5 : 10.5,
                          fontWeight: FontWeight.w700,
                          letterSpacing: 1.4,
                          fontFeatures: const [FontFeature.tabularFigures()],
                        ),
                      ),
                      const Spacer(),
                      if (trackTitle != null && trackTitle!.isNotEmpty)
                        Flexible(
                          child: Text(
                            trackArtist != null && trackArtist!.isNotEmpty
                                ? '$trackTitle · $trackArtist'
                                : trackTitle!,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              color: Colors.white.withValues(alpha: 0.42),
                              fontSize: compact ? 9.5 : 10.8,
                              letterSpacing: 0.6,
                            ),
                          ),
                        ),
                    ],
                  ),
                ),

                // 中间银幕视窗：微弱上下句提示 + 下三分之一电影黄金字幕区
                Expanded(
                  child: Padding(
                    padding: EdgeInsets.symmetric(
                      horizontal: compact ? 14 : 26,
                      vertical: compact ? 10 : 18,
                    ),
                    child: Column(
                      children: [
                        if (prev != null)
                          GestureDetector(
                            onTap: () => onSeekLine(prev),
                            child: Text(
                              prev.text,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                color: Colors.white.withValues(alpha: 0.20),
                                fontSize: (compact ? 11.5 : 13.5) * fontScale,
                                letterSpacing: 0.6,
                              ),
                            ),
                          ),
                        const Spacer(),
                        // 影院下三分之一字幕主舞台
                        Flexible(
                          flex: 4,
                          child: Center(
                            child: AnimatedSwitcher(
                              duration: const Duration(milliseconds: 360),
                              switchInCurve: MotionSprings.smoothOut,
                              switchOutCurve: Curves.easeOut,
                              transitionBuilder: (child, anim) => FadeTransition(
                                opacity: anim,
                                child: SlideTransition(
                                  position: Tween<Offset>(
                                    begin: const Offset(0, 0.08),
                                    end: Offset.zero,
                                  ).animate(anim),
                                  child: child,
                                ),
                              ),
                              child: FittedBox(
                                key: ValueKey('cinema_$safeIdx'),
                                fit: BoxFit.scaleDown,
                                child: ConstrainedBox(
                                  constraints: BoxConstraints(
                                    maxWidth: (constraints.maxWidth - (compact ? 28 : 52)).clamp(120, 720),
                                  ),
                                  child: Column(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Text(
                                        current.text,
                                        textAlign: TextAlign.center,
                                        style: TextStyle(
                                          color: const Color(0xFFFAF6EC),
                                          fontSize: (compact ? 19.5 : 27.0) * fontScale,
                                          fontWeight: FontWeight.w700,
                                          height: 1.35,
                                          letterSpacing: 1.1,
                                          shadows: const [
                                            Shadow(color: Colors.black, blurRadius: 12, offset: Offset(0, 2)),
                                            Shadow(color: Colors.black87, blurRadius: 4, offset: Offset(0, 1)),
                                          ],
                                        ),
                                      ),
                                      if (showTranslation &&
                                          current.translation != null &&
                                          current.translation!.isNotEmpty) ...[
                                        SizedBox(height: compact ? 6 : 10),
                                        Text(
                                          current.translation!,
                                          textAlign: TextAlign.center,
                                          maxLines: 2,
                                          overflow: TextOverflow.ellipsis,
                                          style: TextStyle(
                                            color: const Color(0xFFF0E4C8).withValues(alpha: 0.80),
                                            fontSize: (compact ? 12.5 : 15.5) * fontScale,
                                            fontWeight: FontWeight.w500,
                                            letterSpacing: 0.8,
                                            height: 1.35,
                                            shadows: const [
                                              Shadow(color: Colors.black, blurRadius: 8, offset: Offset(0, 1)),
                                            ],
                                          ),
                                        ),
                                      ],
                                    ],
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(height: 10),
                        if (next != null)
                          GestureDetector(
                            onTap: () => onSeekLine(next),
                            child: Text(
                              next.text,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                color: Colors.white.withValues(alpha: 0.30),
                                fontSize: (compact ? 11.5 : 13.5) * fontScale,
                                letterSpacing: 0.5,
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                ),

                // 底部 2.39:1 遮幅黑边 + 时间码 + 极细银幕进度条
                Container(
                  height: barH,
                  width: double.infinity,
                  padding: EdgeInsets.symmetric(horizontal: compact ? 12 : 18),
                  decoration: BoxDecoration(
                    color: subtitleBg,
                    border: Border(
                      top: BorderSide(color: Colors.white.withValues(alpha: 0.10), width: 0.6),
                    ),
                  ),
                  child: ValueListenableBuilder<int>(
                    valueListenable: smoothMsListenable,
                    builder: (_, curMs, _) {
                      final startMs = current.time.inMilliseconds;
                      final span = (nextStartMs - startMs).clamp(650, 12000);
                      final progress = ((curMs - startMs) / span).clamp(0.0, 1.0);
                      return Row(
                        children: [
                          Text(
                            formatDuration(current.time),
                            style: TextStyle(
                              fontFamily: 'monospace',
                              color: Colors.white.withValues(alpha: 0.52),
                              fontSize: compact ? 9.5 : 10.5,
                              fontFeatures: const [FontFeature.tabularFigures()],
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: ClipRRect(
                              borderRadius: BorderRadius.circular(2),
                              child: LinearProgressIndicator(
                                value: progress,
                                minHeight: 2.2,
                                backgroundColor: Colors.white.withValues(alpha: 0.12),
                                color: Color.lerp(const Color(0xFFF6E3B4), accentColor, 0.45),
                              ),
                            ),
                          ),
                          const SizedBox(width: 12),
                          Text(
                            '${safeIdx + 1}/${lyrics.length}',
                            style: TextStyle(
                              fontFamily: 'monospace',
                              color: Colors.white.withValues(alpha: 0.44),
                              fontSize: compact ? 9.5 : 10.5,
                              fontFeatures: const [FontFeature.tabularFigures()],
                            ),
                          ),
                        ],
                      );
                    },
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}

/// 风格 10：东方诗笺竖排（右起左行横向卷轴 · 中文直排/英文优雅旋排 · 朱砂竖印聚焦）
class _ZenVerticalStageView extends StatefulWidget {
  const _ZenVerticalStageView({
    required this.lyrics,
    required this.activeIndex,
    required this.smoothMsListenable,
    required this.fontScale,
    required this.showTranslation,
    required this.accentColor,
    required this.compact,
    required this.onSeekLine,
    this.trackTitle,
    this.trackArtist,
  });

  final List<LyricLine> lyrics;
  final int activeIndex;
  final ValueListenable<int> smoothMsListenable;
  final double fontScale;
  final bool showTranslation;
  final Color accentColor;
  final bool compact;
  final ValueChanged<LyricLine> onSeekLine;
  final String? trackTitle;
  final String? trackArtist;

  @override
  State<_ZenVerticalStageView> createState() => _ZenVerticalStageViewState();
}

class _ZenVerticalStageViewState extends State<_ZenVerticalStageView> {
  static final _cjkRegex = RegExp(r'[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]');
  final ScrollController _hScroll = ScrollController();
  bool _userDragging = false;
  Timer? _resumeTimer;
  double _viewportW = 360;

  double get _itemExtent => widget.compact ? 74.0 : 104.0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToActive(immediate: true));
  }

  @override
  void didUpdateWidget(covariant _ZenVerticalStageView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if ((oldWidget.activeIndex != widget.activeIndex ||
            !identical(oldWidget.lyrics, widget.lyrics)) &&
        !_userDragging) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToActive(immediate: false));
    }
  }

  void _scrollToActive({required bool immediate}) {
    if (!mounted || !_hScroll.hasClients || widget.lyrics.isEmpty) return;
    final safeIdx = widget.activeIndex.clamp(0, widget.lyrics.length - 1);
    final sidePad = (_viewportW * 0.38).clamp(32.0, 220.0);
    final raw = sidePad + safeIdx * _itemExtent - (_viewportW - _itemExtent) * 0.5;
    final target = raw.clamp(0.0, _hScroll.position.maxScrollExtent);
    if (immediate) {
      _hScroll.jumpTo(target);
    } else {
      _hScroll.animateTo(
        target,
        duration: const Duration(milliseconds: 460),
        curve: MotionSprings.smoothOut,
      );
    }
  }

  @override
  void dispose() {
    _resumeTimer?.cancel();
    _hScroll.dispose();
    super.dispose();
  }

  String _toVerticalChar(String ch) {
    return switch (ch) {
      '—' || '-' => '│',
      '…' => '⋮',
      '(' || '（' => '︵',
      ')' || '）' => '︶',
      '《' => '︽',
      '》' => '︾',
      '「' => '﹁',
      '」' => '﹂',
      _ => ch,
    };
  }

  Widget _buildVerticalLineText({
    required String text,
    required double fontSize,
    required Color color,
    required bool isActive,
    required double maxColumnHeight,
    required Color sealColor,
  }) {
    final trimmed = text.trim();
    if (trimmed.isEmpty) return const SizedBox.shrink();
    final hasCjk = _cjkRegex.hasMatch(trimmed);

    if (!hasCjk) {
      // 纯外文/英文歌采用优雅竖向旋排，避免单词被拆碎
      return SizedBox(
        height: maxColumnHeight,
        child: Center(
          child: RotatedBox(
            quarterTurns: 1,
            child: Text(
              trimmed,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              textAlign: TextAlign.center,
              style: TextStyle(
                color: color,
                fontSize: fontSize * 0.84,
                fontWeight: isActive ? FontWeight.w700 : FontWeight.w500,
                letterSpacing: 0.6,
                height: 1.25,
                shadows: isActive
                    ? [Shadow(color: sealColor.withValues(alpha: 0.45), blurRadius: 12)]
                    : null,
              ),
            ),
          ),
        ),
      );
    }

    final chars = trimmed.runes.map((r) => _toVerticalChar(String.fromCharCode(r))).toList();
    final charStep = fontSize * 1.24;
    final maxPerCol = math.max(5, (maxColumnHeight / charStep).floor());
    final cols = <List<String>>[];
    for (int i = 0; i < chars.length; i += maxPerCol) {
      cols.add(chars.sublist(i, math.min(chars.length, i + maxPerCol)));
    }
    // 最多显示 2 折列，确保超长诗句永不溢出
    final visibleCols = cols.length > 2 ? cols.sublist(0, 2) : cols;

    // 传统自右向左折行
    return Row(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      textDirection: TextDirection.rtl,
      children: [
        for (int c = 0; c < visibleCols.length; c++)
          Padding(
            padding: EdgeInsets.only(left: c > 0 ? 4 : 0),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                for (final ch in visibleCols[c])
                  Text(
                    ch,
                    style: TextStyle(
                      color: color,
                      fontSize: fontSize,
                      fontWeight: isActive ? FontWeight.w800 : FontWeight.w500,
                      height: 1.18,
                      shadows: isActive
                          ? [Shadow(color: sealColor.withValues(alpha: 0.45), blurRadius: 12)]
                          : null,
                    ),
                  ),
              ],
            ),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final sealColor = Color.lerp(const Color(0xFFD94A4A), widget.accentColor, 0.45)!;

    return LayoutBuilder(
      builder: (context, constraints) {
        _viewportW = constraints.maxWidth > 120 ? constraints.maxWidth : 360.0;
        final stageH = constraints.maxHeight > 120 ? constraints.maxHeight : 380.0;
        final colHeight = (stageH - (widget.compact ? 42.0 : 76.0)).clamp(90.0, 440.0);
        final sidePad = (_viewportW * 0.38).clamp(32.0, 220.0);

        return Stack(
          fit: StackFit.expand,
          children: [
            // 顶部极简诗笺题头
            if (!widget.compact && widget.trackTitle != null && widget.trackTitle!.isNotEmpty)
              Positioned(
                top: 4,
                left: 16,
                right: 16,
                child: Row(
                  children: [
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(4),
                        border: Border.all(color: sealColor.withValues(alpha: 0.72), width: 0.8),
                        color: sealColor.withValues(alpha: 0.16),
                      ),
                      child: Text(
                        '乐笺',
                        style: TextStyle(
                          color: sealColor,
                          fontSize: 10,
                          fontWeight: FontWeight.w800,
                          letterSpacing: 1.2,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        '${widget.trackTitle!}${widget.trackArtist != null ? ' · ${widget.trackArtist!}' : ''}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          color: Colors.white.withValues(alpha: 0.42),
                          fontSize: 11,
                          letterSpacing: 1.0,
                        ),
                      ),
                    ),
                  ],
                ),
              ),

            // 左右柔光羽化 + 右起左行横向卷轴
            Padding(
              padding: EdgeInsets.only(top: widget.compact ? 8 : 30, bottom: 8),
              child: ShaderMask(
                shaderCallback: (rect) => const LinearGradient(
                  begin: Alignment.centerLeft,
                  end: Alignment.centerRight,
                  colors: [
                    Colors.transparent,
                    Colors.white,
                    Colors.white,
                    Colors.transparent,
                  ],
                  stops: [0.0, 0.12, 0.88, 1.0],
                ).createShader(rect),
                blendMode: BlendMode.dstIn,
                child: NotificationListener<ScrollNotification>(
                  onNotification: (n) {
                    if (n is ScrollStartNotification && n.dragDetails != null) {
                      _resumeTimer?.cancel();
                      _userDragging = true;
                    } else if (n is ScrollEndNotification && _userDragging) {
                      _resumeTimer?.cancel();
                      _resumeTimer = Timer(const Duration(milliseconds: 2200), () {
                        if (!mounted) return;
                        _userDragging = false;
                        _scrollToActive(immediate: false);
                      });
                    }
                    return false;
                  },
                  child: ListView.builder(
                    controller: _hScroll,
                    scrollDirection: Axis.horizontal,
                    reverse: true, // 传统东方自右向左展开
                    physics: const BouncingScrollPhysics(),
                    padding: EdgeInsets.symmetric(horizontal: sidePad),
                    itemCount: widget.lyrics.length,
                    itemExtent: _itemExtent,
                    itemBuilder: (_, index) {
                      final line = widget.lyrics[index];
                      final isActive = index == widget.activeIndex;
                      final dist = widget.activeIndex >= 0 ? (index - widget.activeIndex).abs() : index;
                      final alpha = isActive
                          ? 0.98
                          : dist == 1
                              ? 0.46
                              : dist == 2
                                  ? 0.25
                                  : 0.14;
                      final mainSize =
                          ((isActive ? (widget.compact ? 17.0 : 21.5) : (widget.compact ? 13.5 : 16.0)) *
                                  widget.fontScale)
                              .clamp(12.0, 28.0);

                      return GestureDetector(
                        behavior: HitTestBehavior.opaque,
                        onTap: () {
                          _userDragging = false;
                          widget.onSeekLine(line);
                        },
                        child: Center(
                          child: AnimatedContainer(
                            duration: const Duration(milliseconds: 280),
                            curve: MotionSprings.smoothOut,
                            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 10),
                            decoration: isActive
                                ? BoxDecoration(
                                    borderRadius: BorderRadius.circular(14),
                                    color: Colors.white.withValues(alpha: 0.08),
                                    border: Border.all(
                                      color: sealColor.withValues(alpha: 0.44),
                                      width: 0.9,
                                    ),
                                  )
                                : null,
                            child: FittedBox(
                              fit: BoxFit.scaleDown,
                              alignment: Alignment.center,
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                crossAxisAlignment: CrossAxisAlignment.start,
                                textDirection: TextDirection.rtl,
                                children: [
                                  // 朱砂竖印导轨
                                  if (isActive)
                                    Container(
                                      width: 2.2,
                                      height: (colHeight * 0.48).clamp(36.0, 140.0),
                                      margin: const EdgeInsets.only(left: 5, top: 4),
                                      decoration: BoxDecoration(
                                        borderRadius: BorderRadius.circular(2),
                                        gradient: LinearGradient(
                                          begin: Alignment.topCenter,
                                          end: Alignment.bottomCenter,
                                          colors: [sealColor, sealColor.withValues(alpha: 0.15)],
                                        ),
                                      ),
                                    ),
                                  // 主歌词竖排
                                  _buildVerticalLineText(
                                    text: line.text,
                                    fontSize: mainSize,
                                    color: Colors.white.withValues(alpha: alpha),
                                    isActive: isActive,
                                    maxColumnHeight: colHeight,
                                    sealColor: sealColor,
                                  ),
                                  // 激活列附带柔和副译文小竖列
                                  if (isActive &&
                                      widget.showTranslation &&
                                      !widget.compact &&
                                      line.translation != null &&
                                      line.translation!.isNotEmpty) ...[
                                    const SizedBox(width: 4),
                                    _buildVerticalLineText(
                                      text: line.translation!,
                                      fontSize: (11.5 * widget.fontScale).clamp(10.0, 15.0),
                                      color: Colors.white.withValues(alpha: 0.62),
                                      isActive: false,
                                      maxColumnHeight: colHeight * 0.92,
                                      sealColor: sealColor,
                                    ),
                                  ],
                                ],
                              ),
                            ),
                          ),
                        ),
                      );
                    },
                  ),
                ),
              ),
            ),
          ],
        );
      },
    );
  }
}
