import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/physics.dart';
import 'package:flutter/services.dart';

import 'liquid_glass_kit.dart';

/// 全域真实弹簧物理参数规范
class MotionSprings {
  MotionSprings._();

  static const SpringDescription snappy = SpringDescription(mass: 1.0, stiffness: 520, damping: 34);
  static const SpringDescription morph = SpringDescription(mass: 1.0, stiffness: 340, damping: 30);
  static const SpringDescription gentle = SpringDescription(mass: 1.0, stiffness: 180, damping: 26);
  static const SpringDescription detent = SpringDescription(mass: 1.0, stiffness: 680, damping: 40);

  static const Curve smoothOut = Cubic(0.16, 1.0, 0.3, 1.0);
  static const Curve springOut = Cubic(0.22, 1.15, 0.36, 1.0);
}

/// 带真实物理按压缩放回弹与触觉震动的交互封装
class TactilePress extends StatefulWidget {
  const TactilePress({
    super.key,
    required this.child,
    this.onTap,
    this.onLongPress,
    this.pressedScale = 0.94,
    this.haptic = true,
    this.behavior = HitTestBehavior.opaque,
  });

  final Widget child;
  final VoidCallback? onTap;
  final VoidCallback? onLongPress;
  final double pressedScale;
  final bool haptic;
  final HitTestBehavior behavior;

  @override
  State<TactilePress> createState() => _TactilePressState();
}

class _TactilePressState extends State<TactilePress> with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;
  double _scale = 1.0;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController.unbounded(vsync: this)
      ..addListener(() {
        setState(() => _scale = _ctrl.value);
      });
    _ctrl.value = 1.0;
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  void _animateTo(double target) {
    final sim = SpringSimulation(MotionSprings.snappy, _ctrl.value, target, 0);
    _ctrl.animateWith(sim);
  }

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      behavior: widget.behavior,
      onTapDown: widget.onTap == null && widget.onLongPress == null
          ? null
          : (_) => _animateTo(widget.pressedScale),
      onTapUp: (_) => _animateTo(1.0),
      onTapCancel: () => _animateTo(1.0),
      onTap: widget.onTap == null
          ? null
          : () {
              if (widget.haptic) HapticFeedback.lightImpact();
              widget.onTap!();
            },
      onLongPress: widget.onLongPress == null
          ? null
          : () {
              if (widget.haptic) HapticFeedback.mediumImpact();
              _animateTo(1.0);
              widget.onLongPress!();
            },
      child: Transform.scale(
        scale: _scale,
        child: widget.child,
      ),
    );
  }
}

/// 收藏红心粒子爆裂按钮
class HeartBurstButton extends StatefulWidget {
  const HeartBurstButton({
    super.key,
    required this.liked,
    required this.onToggle,
    this.size = 22,
    this.activeColor = const Color(0xFFFF4D6D),
    this.inactiveColor = Colors.white70,
  });

  final bool liked;
  final VoidCallback onToggle;
  final double size;
  final Color activeColor;
  final Color inactiveColor;

  @override
  State<HeartBurstButton> createState() => _HeartBurstButtonState();
}

class _HeartBurstButtonState extends State<HeartBurstButton> with SingleTickerProviderStateMixin {
  late final AnimationController _burst;

  @override
  void initState() {
    super.initState();
    _burst = AnimationController(vsync: this, duration: const Duration(milliseconds: 520));
  }

  @override
  void didUpdateWidget(covariant HeartBurstButton oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!oldWidget.liked && widget.liked) {
      _burst.forward(from: 0);
    }
  }

  @override
  void dispose() {
    _burst.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return TactilePress(
      onTap: () {
        HapticFeedback.lightImpact();
        widget.onToggle();
      },
      haptic: false,
      child: SizedBox(
        width: widget.size + 18,
        height: widget.size + 18,
        child: AnimatedBuilder(
          animation: _burst,
          builder: (context, _) {
            final t = _burst.value;
            final heartScale = t > 0 && t < 1
                ? 1.0 + math.sin(t * math.pi) * 0.28
                : 1.0;
            return CustomPaint(
              painter: t > 0 && t < 1
                  ? _BurstPainter(progress: t, color: widget.activeColor)
                  : null,
              child: Center(
                child: Transform.scale(
                  scale: heartScale,
                  child: Icon(
                    widget.liked ? Icons.favorite_rounded : Icons.favorite_border_rounded,
                    size: widget.size,
                    color: widget.liked ? widget.activeColor : widget.inactiveColor,
                  ),
                ),
              ),
            );
          },
        ),
      ),
    );
  }
}

class _BurstPainter extends CustomPainter {
  _BurstPainter({required this.progress, required this.color});

  final double progress;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final center = Offset(size.width / 2, size.height / 2);
    final maxR = size.width * 0.62;
    final eased = Curves.easeOutCubic.transform(progress);
    final alpha = (1.0 - progress).clamp(0.0, 1.0);
    final paint = Paint()..style = PaintingStyle.fill;

    // 环形微光波纹
    if (progress < 0.65) {
      final ringT = progress / 0.65;
      canvas.drawCircle(
        center,
        maxR * 0.65 * ringT,
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2.0 * (1 - ringT)
          ..color = color.withValues(alpha: (1 - ringT) * 0.6),
      );
    }

    // 8 颗极坐标散射微粒
    for (int i = 0; i < 8; i++) {
      final angle = (i * math.pi * 2 / 8) + (i.isEven ? 0.1 : -0.1);
      final dist = maxR * (0.28 + 0.72 * eased);
      final pos = center + Offset(math.cos(angle) * dist, math.sin(angle) * dist);
      final r = (i.isEven ? 2.8 : 1.9) * (1.0 - progress * 0.75);
      paint.color = (i.isEven ? color : Colors.amberAccent).withValues(alpha: alpha);
      canvas.drawCircle(pos, r, paint);
    }
  }

  @override
  bool shouldRepaint(covariant _BurstPainter oldDelegate) => oldDelegate.progress != progress;
}

String formatDuration(Duration d) {
  final total = d.inSeconds.clamp(0, 359999);
  final min = total ~/ 60;
  final sec = total % 60;
  return '${min.toString().padLeft(2, '0')}:${sec.toString().padLeft(2, '0')}';
}

String formatBytes(int bytes) {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return '$bytes B';
  if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
  return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
}

/// 丝滑播放 ↔ 暂停矢量形变微动效图标（GPU 合成，零布局重排）
class AnimatedPlayPauseIcon extends StatefulWidget {
  const AnimatedPlayPauseIcon({
    super.key,
    required this.isPlaying,
    required this.size,
    this.color = Colors.black,
  });

  final bool isPlaying;
  final double size;
  final Color color;

  @override
  State<AnimatedPlayPauseIcon> createState() => _AnimatedPlayPauseIconState();
}

class _AnimatedPlayPauseIconState extends State<AnimatedPlayPauseIcon>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 220),
      value: widget.isPlaying ? 1.0 : 0.0,
    );
  }

  @override
  void didUpdateWidget(covariant AnimatedPlayPauseIcon oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.isPlaying != widget.isPlaying) {
      if (widget.isPlaying) {
        _ctrl.forward();
      } else {
        _ctrl.reverse();
      }
    }
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedIcon(
      icon: AnimatedIcons.play_pause,
      progress: CurvedAnimation(parent: _ctrl, curve: MotionSprings.smoothOut),
      size: widget.size,
      color: widget.color,
    );
  }
}

/// 双击专辑封面飘心微动效容器（双击一键红心 + 中心弹跳高光红心与粒子爆裂）
class CoverDoubleTapHeartOverlay extends StatefulWidget {
  const CoverDoubleTapHeartOverlay({
    super.key,
    required this.child,
    required this.onDoubleTapLike,
    this.heartColor = const Color(0xFFFF4D6D),
  });

  final Widget child;
  final VoidCallback onDoubleTapLike;
  final Color heartColor;

  @override
  State<CoverDoubleTapHeartOverlay> createState() => _CoverDoubleTapHeartOverlayState();
}

class _CoverDoubleTapHeartOverlayState extends State<CoverDoubleTapHeartOverlay>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 680),
    );
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  void _trigger() {
    HapticFeedback.mediumImpact();
    widget.onDoubleTapLike();
    _ctrl.forward(from: 0);
  }

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      behavior: HitTestBehavior.translucent,
      onDoubleTap: _trigger,
      child: Stack(
        alignment: Alignment.center,
        children: [
          widget.child,
          IgnorePointer(
            child: AnimatedBuilder(
              animation: _ctrl,
              builder: (_, _) {
                final t = _ctrl.value;
                if (t <= 0.001 || t >= 0.999) return const SizedBox.shrink();
                final scale = t < 0.32
                    ? MotionSprings.springOut.transform(t / 0.32) * 1.12
                    : 1.12 - ((t - 0.32) / 0.68) * 0.18;
                final opacity = t < 0.2
                    ? (t / 0.2)
                    : (1.0 - ((t - 0.45) / 0.55).clamp(0.0, 1.0));
                return Opacity(
                  opacity: opacity.clamp(0.0, 1.0),
                  child: SizedBox(
                    width: 120,
                    height: 120,
                    child: CustomPaint(
                      painter: _BurstPainter(progress: t, color: widget.heartColor),
                      child: Center(
                        child: Transform.scale(
                          scale: scale.clamp(0.1, 1.4),
                          child: Icon(
                            Icons.favorite_rounded,
                            size: 62,
                            color: widget.heartColor,
                            shadows: [
                              Shadow(color: widget.heartColor.withValues(alpha: 0.65), blurRadius: 24),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

/// 统一液态玻璃悬浮通知胶囊（带弹簧弹出与柔焦消隐，自动替换前一条提示绝不排队卡屏）
void showGlassToast(
  BuildContext context,
  String message, {
  IconData icon = Icons.check_circle_rounded,
  Color? accent,
  Duration duration = const Duration(milliseconds: 2100),
}) {
  showLiquidGlassToast(
    context,
    message,
    icon: icon,
    accent: accent,
    duration: duration,
  );
}
