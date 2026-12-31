import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/physics.dart';

import 'motion_physics.dart';
import 'track_artwork.dart';

/// Hi-Fi 拟物黑胶唱机组件（汲取椒盐音乐 / 网易云黑胶 / Technics SL-1200 灵感）：
/// - 16 秒/圈柔顺匀速旋转（暂停时平滑止转保持当前角度，不突兀归零）；
/// - 精密微纹唱片沟槽 + 各向异性锥形反光高光（光源恒定，唱片与专辑圆标在下方旋转）；
/// - 金属 S 型唱臂带真实弹簧起落物理动画：播放时轻落沟槽，暂停时抬臂归位。
class VinylTurntableWidget extends StatefulWidget {
  const VinylTurntableWidget({
    super.key,
    required this.coverUrl,
    required this.isPlaying,
    required this.accentColor,
    this.size = 300,
    this.showTonearm = true,
    this.lowPower = false,
  });

  final String? coverUrl;
  final bool isPlaying;
  final Color accentColor;
  final double size;
  final bool showTonearm;
  final bool lowPower;

  @override
  State<VinylTurntableWidget> createState() => _VinylTurntableWidgetState();
}

class _VinylTurntableWidgetState extends State<VinylTurntableWidget>
    with TickerProviderStateMixin {
  late final AnimationController _spinCtrl;
  late final AnimationController _armCtrl;

  @override
  void initState() {
    super.initState();
    _spinCtrl = AnimationController(
      vsync: this,
      duration: const Duration(seconds: 18),
    );
    _armCtrl = AnimationController(
      vsync: this,
      value: widget.isPlaying ? 1.0 : 0.0,
      lowerBound: 0.0,
      upperBound: 1.0,
    );
    if (widget.isPlaying && !widget.lowPower) {
      _spinCtrl.repeat();
    }
  }

  @override
  void didUpdateWidget(covariant VinylTurntableWidget oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.isPlaying != widget.isPlaying || oldWidget.lowPower != widget.lowPower) {
      if (widget.isPlaying && !widget.lowPower) {
        if (!_spinCtrl.isAnimating) {
          _spinCtrl.repeat();
        }
      } else {
        _spinCtrl.stop(canceled: false);
      }
      final target = widget.isPlaying ? 1.0 : 0.0;
      final sim = SpringSimulation(MotionSprings.gentle, _armCtrl.value, target, 0);
      _armCtrl.animateWith(sim);
    }
  }

  @override
  void dispose() {
    _spinCtrl.dispose();
    _armCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.size;
    final discSize = widget.showTonearm ? s * 0.86 : s * 0.94;
    final labelSize = discSize * 0.43;

    return RepaintBoundary(
      child: SizedBox(
        width: s,
        height: s,
        child: Stack(
          clipBehavior: Clip.none,
          alignment: Alignment.center,
          children: [
            // 底部唱盘托盘与主题柔光环境晕
            Container(
              width: discSize + 18,
              height: discSize + 18,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: Colors.white.withValues(alpha: 0.045),
                border: Border.all(
                  color: Colors.white.withValues(alpha: 0.10),
                  width: 1.2,
                ),
                boxShadow: [
                  BoxShadow(
                    color: Colors.black.withValues(alpha: 0.62),
                    blurRadius: 42,
                    spreadRadius: 4,
                    offset: const Offset(0, 18),
                  ),
                  BoxShadow(
                    color: widget.accentColor.withValues(alpha: widget.isPlaying ? 0.24 : 0.10),
                    blurRadius: 52,
                    spreadRadius: -6,
                  ),
                ],
              ),
            ),

            // 旋转黑胶主体（内嵌 RepaintBoundary 纹理缓存，旋转时 GPU 零重绘 44 道沟槽！）
            AnimatedBuilder(
              animation: _spinCtrl,
              builder: (_, child) => Transform.rotate(
                angle: _spinCtrl.value * math.pi * 2,
                child: child,
              ),
              child: RepaintBoundary(
                child: SizedBox(
                  width: discSize,
                  height: discSize,
                  child: Stack(
                    alignment: Alignment.center,
                    children: [
                      CustomPaint(
                        size: Size.square(discSize),
                        painter: _VinylGroovesPainter(accentColor: widget.accentColor),
                      ),
                      // 圆形封面贴标
                      Container(
                        width: labelSize + 6,
                        height: labelSize + 6,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: const Color(0xFF14151C),
                          border: Border.all(
                            color: Colors.white.withValues(alpha: 0.16),
                            width: 1.5,
                          ),
                        ),
                        padding: const EdgeInsets.all(2.5),
                        child: ClipOval(
                          child: TrackArtwork(
                            url: widget.coverUrl,
                            size: labelSize,
                            borderRadius: labelSize / 2,
                            highRes: !widget.lowPower,
                          ),
                        ),
                      ),
                      // 精密金属中心轴心孔
                      Container(
                        width: discSize * 0.068,
                        height: discSize * 0.068,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          gradient: const LinearGradient(
                            begin: Alignment.topLeft,
                            end: Alignment.bottomRight,
                            colors: [Color(0xFFE7EAF2), Color(0xFF6B7180)],
                          ),
                          border: Border.all(color: Colors.black87, width: 1.4),
                          boxShadow: const [
                            BoxShadow(color: Colors.black54, blurRadius: 4),
                          ],
                        ),
                        child: Center(
                          child: Container(
                            width: discSize * 0.024,
                            height: discSize * 0.024,
                            decoration: const BoxDecoration(
                              shape: BoxShape.circle,
                              color: Color(0xFF14151B),
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),

            // 恒定光源锥形各向异性高光层（位于唱片上方不随唱片自转，呈现真实黑胶光学折射）
            IgnorePointer(
              child: SizedBox(
                width: discSize,
                height: discSize,
                child: CustomPaint(
                  painter: _VinylSpecularOverlayPainter(),
                ),
              ),
            ),

            // 右上角精密金属 S 型唱臂（随播放状态弹簧起落）
            if (widget.showTonearm)
              Positioned(
                top: -s * 0.02,
                right: s * 0.02,
                child: IgnorePointer(
                  child: AnimatedBuilder(
                    animation: _armCtrl,
                    builder: (_, _) {
                      // 0.0（暂停抬臂归位）→ -0.46 rad；1.0（播放落针沟槽）→ 0.05 rad
                      final angle = -0.46 + _armCtrl.value * 0.51;
                      return SizedBox(
                        width: s * 0.36,
                        height: s * 0.62,
                        child: CustomPaint(
                          painter: _TonearmPainter(
                            angle: angle,
                            accentColor: widget.accentColor,
                            isPlaying: widget.isPlaying,
                          ),
                        ),
                      );
                    },
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _VinylGroovesPainter extends CustomPainter {
  _VinylGroovesPainter({required this.accentColor});

  final Color accentColor;

  @override
  void paint(Canvas canvas, Size size) {
    final center = Offset(size.width / 2, size.height / 2);
    final radius = size.width / 2;

    // 唱片本体黑胶哑光基底
    final basePaint = Paint()
      ..shader = const RadialGradient(
        colors: [
          Color(0xFF1C1D24),
          Color(0xFF0E0F14),
          Color(0xFF171820),
          Color(0xFF0A0B0F),
        ],
        stops: [0.0, 0.45, 0.78, 1.0],
      ).createShader(Rect.fromCircle(center: center, radius: radius));
    canvas.drawCircle(center, radius, basePaint);

    // 44 道精细同心音轨沟槽（含 3 道曲目分隔亮环）
    final groovePaint = Paint()..style = PaintingStyle.stroke;
    final startR = radius * 0.48;
    final endR = radius * 0.965;
    const count = 44;
    for (int i = 0; i < count; i++) {
      final t = i / (count - 1);
      final r = startR + (endR - startR) * t;
      final isTrackBreak = i == 11 || i == 24 || i == 36;
      groovePaint
        ..strokeWidth = isTrackBreak ? 1.15 : 0.55
        ..color = isTrackBreak
            ? Colors.white.withValues(alpha: 0.13)
            : (i.isEven
                ? Colors.white.withValues(alpha: 0.055)
                : Colors.black.withValues(alpha: 0.45));
      canvas.drawCircle(center, r, groovePaint);
    }

    // 唱片外缘斜角金属高光边
    canvas.drawCircle(
      center,
      radius - 0.8,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.6
        ..color = Colors.white.withValues(alpha: 0.15),
    );
  }

  @override
  bool shouldRepaint(covariant _VinylGroovesPainter oldDelegate) =>
      oldDelegate.accentColor != accentColor;
}

class _VinylSpecularOverlayPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final center = Offset(size.width / 2, size.height / 2);
    final radius = size.width / 2;

    // 环形裁切，只作用在唱片沟槽环带区域，不遮挡中间高清封面贴标
    final ringPath = Path()
      ..addOval(Rect.fromCircle(center: center, radius: radius))
      ..addOval(Rect.fromCircle(center: center, radius: radius * 0.46))
      ..fillType = PathFillType.evenOdd;

    canvas.save();
    canvas.clipPath(ringPath);

    final sweep = Paint()
      ..shader = SweepGradient(
        startAngle: 0,
        endAngle: math.pi * 2,
        colors: [
          Colors.transparent,
          Colors.white.withValues(alpha: 0.14),
          Colors.transparent,
          Colors.transparent,
          Colors.white.withValues(alpha: 0.12),
          Colors.transparent,
        ],
        stops: const [0.02, 0.13, 0.26, 0.52, 0.64, 0.78],
      ).createShader(Rect.fromCircle(center: center, radius: radius));
    canvas.drawCircle(center, radius, sweep);
    canvas.restore();
  }

  @override
  bool shouldRepaint(covariant _VinylSpecularOverlayPainter oldDelegate) => false;
}

class _TonearmPainter extends CustomPainter {
  _TonearmPainter({
    required this.angle,
    required this.accentColor,
    required this.isPlaying,
  });

  final double angle;
  final Color accentColor;
  final bool isPlaying;

  @override
  void paint(Canvas canvas, Size size) {
    final pivot = Offset(size.width * 0.62, size.height * 0.12);

    // 1. 精密金属云台底座
    final baseR = size.width * 0.23;
    canvas.drawCircle(
      pivot + const Offset(0, 4),
      baseR,
      Paint()
        ..color = Colors.black.withValues(alpha: 0.52)
        ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 8),
    );
    canvas.drawCircle(
      pivot,
      baseR,
      Paint()
        ..shader = const LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xFF454957), Color(0xFF1A1C24)],
        ).createShader(Rect.fromCircle(center: pivot, radius: baseR)),
    );
    canvas.drawCircle(
      pivot,
      baseR * 0.64,
      Paint()
        ..shader = const LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xFFD5DAE5), Color(0xFF696F7E)],
        ).createShader(Rect.fromCircle(center: pivot, radius: baseR * 0.64)),
    );
    canvas.drawCircle(pivot, baseR * 0.26, Paint()..color = const Color(0xFF181A22));

    // 2. 绕轴心旋转的金属 S 型唱臂 + 唱头盒
    canvas.save();
    canvas.translate(pivot.dx, pivot.dy);
    canvas.rotate(angle);

    final armLen = size.height * 0.72;
    final elbow = Offset(-size.width * 0.04, armLen * 0.64);
    final tip = Offset(-size.width * 0.25, armLen);

    // 配重块（轴心上方）
    final counterRect = RRect.fromRectAndRadius(
      Rect.fromCenter(center: Offset(0, -baseR * 0.78), width: baseR * 0.78, height: baseR * 0.66),
      const Radius.circular(4),
    );
    canvas.drawRRect(counterRect, Paint()..color = const Color(0xFF2B2E39));

    // 唱臂投影
    final shadowPath = Path()
      ..moveTo(2, 4)
      ..lineTo(elbow.dx + 3, elbow.dy + 4)
      ..lineTo(tip.dx + 3, tip.dy + 4);
    canvas.drawPath(
      shadowPath,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 5.5
        ..strokeCap = StrokeCap.round
        ..strokeJoin = StrokeJoin.round
        ..color = Colors.black.withValues(alpha: 0.45)
        ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 4),
    );

    // 拉丝铝合金臂管
    final armPath = Path()
      ..moveTo(0, 0)
      ..lineTo(elbow.dx, elbow.dy)
      ..lineTo(tip.dx, tip.dy);
    canvas.drawPath(
      armPath,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 4.6
        ..strokeCap = StrokeCap.round
        ..strokeJoin = StrokeJoin.round
        ..shader = const LinearGradient(
          colors: [Color(0xFFECEFF6), Color(0xFF8C92A3)],
        ).createShader(Rect.fromPoints(Offset.zero, tip)),
    );

    // 唱头壳（Headshell）
    canvas.save();
    canvas.translate(tip.dx, tip.dy);
    canvas.rotate(0.42);
    final shellRect = RRect.fromRectAndRadius(
      Rect.fromCenter(center: const Offset(0, 6), width: 13, height: 22),
      const Radius.circular(3.5),
    );
    canvas.drawRRect(
      shellRect,
      Paint()
        ..shader = const LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [Color(0xFF333642), Color(0xFF14151C)],
        ).createShader(shellRect.outerRect),
    );
    canvas.drawRRect(
      shellRect,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 0.8
        ..color = Colors.white.withValues(alpha: 0.22),
    );
    // 唱针状态微光指示点
    canvas.drawCircle(
      const Offset(0, 14),
      2.3,
      Paint()..color = isPlaying ? accentColor : Colors.white38,
    );
    canvas.restore();

    canvas.restore();
  }

  @override
  bool shouldRepaint(covariant _TonearmPainter oldDelegate) =>
      oldDelegate.angle != angle ||
      oldDelegate.accentColor != accentColor ||
      oldDelegate.isPlaying != isPlaying;
}
