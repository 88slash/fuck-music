import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'liquid_glass.dart';
import 'motion_physics.dart';

/// Plexamp 风格交互式音律波形进度条：
/// - 根据曲目唯一种子生成有机平滑的音律波峰分布；
/// - 使用 Pan 手势独占控制权，彻底杜绝被父级全屏下拉手势抢占导致的拖不动与回弹闪烁；
/// - 外层高度恒定（不触发布局跳动），松手后锁定目标刻度直到音频引擎 Range seek 落地，零闪烁。
class WaveformScrubber extends StatefulWidget {
  const WaveformScrubber({
    super.key,
    required this.seedKey,
    required this.position,
    required this.duration,
    required this.onSeek,
    this.positionListenable,
    this.activeColor = Colors.white,
    this.inactiveColor = const Color(0x45FFFFFF),
    this.height = 42,
    this.barCount = 68,
    this.showTimeLabels = true,
  });

  final String seedKey;
  final Duration position;
  final Duration duration;
  final ValueChanged<Duration> onSeek;
  final ValueListenable<Duration>? positionListenable;
  final Color activeColor;
  final Color inactiveColor;
  final double height;
  final int barCount;
  final bool showTimeLabels;

  @override
  State<WaveformScrubber> createState() => _WaveformScrubberState();
}

class _WaveformScrubberState extends State<WaveformScrubber> {
  double? _dragRatio;
  bool _didPanMove = false;
  double? _lockedSeekRatio;
  Timer? _lockTimer;
  int _lastTickBucket = -1;
  late List<double> _bars;

  @override
  void initState() {
    super.initState();
    _bars = _generateBars(widget.seedKey, widget.barCount);
  }

  @override
  void didUpdateWidget(covariant WaveformScrubber oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.seedKey != widget.seedKey || oldWidget.barCount != widget.barCount) {
      _bars = _generateBars(widget.seedKey, widget.barCount);
      _dragRatio = null;
      _lockedSeekRatio = null;
      _lockTimer?.cancel();
    }
  }

  @override
  void dispose() {
    _lockTimer?.cancel();
    super.dispose();
  }

  List<double> _generateBars(String seed, int count) {
    final hash = seed.codeUnits.fold<int>(2166136261, (h, c) => ((h ^ c) * 16777619) & 0x7fffffff);
    final rand = math.Random(hash);
    final raw = List<double>.generate(count, (i) {
      final t = i / math.max(1, count - 1);
      final macro = 0.35 +
          0.32 * math.sin(t * math.pi) +
          0.20 * math.sin(t * math.pi * 3.2 - 0.6).abs();
      final micro = rand.nextDouble() * 0.45;
      return (macro * 0.65 + micro).clamp(0.16, 1.0);
    });
    final smoothed = List<double>.filled(count, 0.3);
    for (int i = 0; i < count; i++) {
      final prev = raw[math.max(0, i - 1)];
      final cur = raw[i];
      final next = raw[math.min(count - 1, i + 1)];
      smoothed[i] = (prev * 0.22 + cur * 0.56 + next * 0.22).clamp(0.16, 1.0);
    }
    return smoothed;
  }

  void _updateDrag(double localX, double width) {
    if (width <= 0) return;
    final ratio = (localX / width).clamp(0.0, 1.0);
    final bucket = (ratio * 36).floor();
    if (bucket != _lastTickBucket) {
      _lastTickBucket = bucket;
      HapticFeedback.selectionClick();
    }
    setState(() {
      _dragRatio = ratio;
      _lockedSeekRatio = null;
    });
  }

  void _commitRatio(double ratio) {
    final totalMs = widget.duration.inMilliseconds;
    _lockTimer?.cancel();
    setState(() {
      _dragRatio = null;
      _lockedSeekRatio = totalMs > 0 ? ratio : null;
      _lastTickBucket = -1;
    });

    if (totalMs > 0) {
      final target = Duration(milliseconds: (totalMs * ratio).round());
      widget.onSeek(target);
      _lockTimer = Timer(const Duration(milliseconds: 1400), () {
        if (mounted && _lockedSeekRatio != null) {
          setState(() => _lockedSeekRatio = null);
        }
      });
    }
  }

  void _commitDrag() {
    final ratio = _dragRatio;
    if (ratio == null) return;
    _commitRatio(ratio);
  }

  @override
  Widget build(BuildContext context) {
    final listenable = widget.positionListenable;
    if (listenable != null) {
      return ValueListenableBuilder<Duration>(
        valueListenable: listenable,
        builder: (context, pos, _) => _buildBody(pos),
      );
    }
    return _buildBody(widget.position);
  }

  Widget _buildBody(Duration livePos) {
    final totalMs = widget.duration.inMilliseconds;
    final liveRatio = totalMs > 0 ? (livePos.inMilliseconds / totalMs).clamp(0.0, 1.0) : 0.0;

    // 当底层播放器进度已经追上锁定的目标位置（±1.5s），提前释放视觉锁
    double? activeLock = _lockedSeekRatio;
    if (activeLock != null && totalMs > 0) {
      final targetMs = (totalMs * activeLock).round();
      if ((livePos.inMilliseconds - targetMs).abs() <= 1500) {
        activeLock = null;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted && _lockedSeekRatio != null) {
            _lockTimer?.cancel();
            setState(() => _lockedSeekRatio = null);
          }
        });
      }
    }

    final effectiveRatio = _dragRatio ?? activeLock ?? liveRatio;
    final displayPos = (_dragRatio != null || activeLock != null)
        ? Duration(milliseconds: (totalMs * effectiveRatio).round())
        : livePos;
    final dragging = _dragRatio != null;

    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        LayoutBuilder(
          builder: (context, constraints) {
            final width = constraints.maxWidth;
            return MouseRegion(
              cursor: SystemMouseCursors.click,
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTapUp: (d) {
                  if (width <= 0) return;
                  HapticFeedback.selectionClick();
                  _commitRatio((d.localPosition.dx / width).clamp(0.0, 1.0));
                },
                onPanDown: (d) {
                  _didPanMove = false;
                  _updateDrag(d.localPosition.dx, width);
                },
                onPanStart: (d) {
                  _didPanMove = true;
                  _updateDrag(d.localPosition.dx, width);
                },
                onPanUpdate: (d) {
                  _didPanMove = true;
                  _updateDrag(d.localPosition.dx, width);
                },
                onPanEnd: (_) {
                  _didPanMove = false;
                  _commitDrag();
                },
                onPanCancel: () {
                  final moved = _didPanMove;
                  _didPanMove = false;
                  if (moved && _dragRatio != null) {
                    _commitDrag();
                  } else if (_dragRatio != null) {
                    setState(() {
                      _dragRatio = null;
                      _lastTickBucket = -1;
                    });
                  }
                },
                child: SizedBox(
                  height: widget.height,
                  width: width,
                  child: Stack(
                    clipBehavior: Clip.none,
                    children: [
                      Positioned.fill(
                        child: CustomPaint(
                          painter: _WaveformPainter(
                            bars: _bars,
                            progress: effectiveRatio,
                            activeColor: widget.activeColor,
                            inactiveColor: widget.inactiveColor,
                            dragging: dragging,
                          ),
                        ),
                      ),
                      // 拖拽波形进度条时在指尖上方浮现液态玻璃透镜时间胶囊，手指绝不遮挡刻度
                      if (dragging && totalMs > 0)
                        Positioned(
                          left: (width * effectiveRatio - 30).clamp(0.0, math.max(0.0, width - 60)),
                          top: -32,
                          child: IgnorePointer(
                            child: LiquidGlassSurface(
                              borderRadius: BorderRadius.circular(13),
                              style: GlassSurfaceStyle.liquid,
                              blur: 8,
                              enableBlur: false,
                              showShadow: true,
                              opacity: 0.78,
                              borderOpacity: 0.55,
                              customRimColor: widget.activeColor,
                              squircle: false,
                              child: SizedBox(
                                width: 60,
                                height: 24,
                                child: Center(
                                  child: Text(
                                    formatDuration(displayPos),
                                    style: const TextStyle(
                                      color: Colors.white,
                                      fontSize: 10.8,
                                      fontWeight: FontWeight.w800,
                                      fontFeatures: [FontFeature.tabularFigures()],
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            );
          },
        ),
        if (widget.showTimeLabels) ...[
          const SizedBox(height: 6),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                formatDuration(displayPos),
                style: TextStyle(
                  fontSize: 11.5,
                  fontFeatures: const [FontFeature.tabularFigures()],
                  color: dragging ? widget.activeColor : Colors.white.withValues(alpha: 0.65),
                  fontWeight: dragging ? FontWeight.w600 : FontWeight.w500,
                ),
              ),
              Text(
                formatDuration(widget.duration),
                style: TextStyle(
                  fontSize: 11.5,
                  fontFeatures: const [FontFeature.tabularFigures()],
                  color: Colors.white.withValues(alpha: 0.50),
                ),
              ),
            ],
          ),
        ],
      ],
    );
  }
}

class _WaveformPainter extends CustomPainter {
  _WaveformPainter({
    required this.bars,
    required this.progress,
    required this.activeColor,
    required this.inactiveColor,
    required this.dragging,
  });

  final List<double> bars;
  final double progress;
  final Color activeColor;
  final Color inactiveColor;
  final bool dragging;

  @override
  void paint(Canvas canvas, Size size) {
    final n = bars.length;
    if (n == 0) return;

    final step = size.width / n;
    final barW = (step * 0.56).clamp(1.8, 4.2);
    final midY = size.height / 2;
    final maxHalfH = size.height * (dragging ? 0.45 : 0.39);
    final playX = size.width * progress;

    final activePaint = Paint()..color = activeColor;
    final inactivePaint = Paint()..color = inactiveColor;

    for (int i = 0; i < n; i++) {
      final cx = i * step + step / 2;
      final distToPlayhead = (cx - playX).abs();
      final focusBoost = dragging && distToPlayhead < 30
          ? 1.0 + (1.0 - distToPlayhead / 30) * 0.24
          : 1.0;

      final halfH = (bars[i] * maxHalfH * focusBoost).clamp(2.2, size.height * 0.47);
      final rect = RRect.fromRectAndRadius(
        Rect.fromCenter(center: Offset(cx, midY), width: barW, height: halfH * 2),
        Radius.circular(barW / 2),
      );
      canvas.drawRRect(rect, cx <= playX ? activePaint : inactivePaint);
    }

    final headPaint = Paint()
      ..color = Colors.white
      ..maskFilter = dragging ? const MaskFilter.blur(BlurStyle.solid, 4) : null;
    canvas.drawRRect(
      RRect.fromRectAndRadius(
        Rect.fromCenter(
          center: Offset(playX.clamp(2, size.width - 2), midY),
          width: dragging ? 3.4 : 2.2,
          height: size.height * (dragging ? 0.92 : 0.76),
        ),
        const Radius.circular(2),
      ),
      headPaint,
    );
  }

  @override
  bool shouldRepaint(covariant _WaveformPainter oldDelegate) =>
      oldDelegate.progress != progress ||
      oldDelegate.dragging != dragging ||
      oldDelegate.activeColor != activeColor ||
      oldDelegate.bars != bars;
}
