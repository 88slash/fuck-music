import 'dart:async';
import 'dart:io';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';

import 'liquid_glass.dart';
import 'liquid_glass_physics.dart';
import 'motion_physics.dart';

// ============================================================================
// 1. GlassLetterSwap & GlassCheckDrawIcon (from glass-action-button.tsx)
// ============================================================================

/// Animates plain text letter-by-letter out of blur & dark when [text] changes
/// (`data-glass-letter` / `GlassSwap` from liquidglass.onemorethink.dev).
class GlassLetterSwap extends StatefulWidget {
  const GlassLetterSwap({
    super.key,
    required this.text,
    required this.style,
    this.animate = true,
    this.maxLines = 1,
  });

  final String text;
  final TextStyle style;
  final bool animate;
  final int maxLines;

  @override
  State<GlassLetterSwap> createState() => _GlassLetterSwapState();
}

class _GlassLetterSwapState extends State<GlassLetterSwap>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;
  bool _hasChanged = false;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(
      vsync: this,
      duration: _durationFor(widget.text),
      value: 1.0,
    );
  }

  Duration _durationFor(String text) {
    final chars = text.runes.length;
    final ms = 250 + math.max(0, chars - 1) * 14;
    return Duration(milliseconds: ms.clamp(250, 560));
  }

  @override
  void didUpdateWidget(covariant GlassLetterSwap oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.text != widget.text) {
      _hasChanged = true;
      if (widget.animate) {
        _ctrl.duration = _durationFor(widget.text);
        _ctrl.forward(from: 0.0);
      } else {
        _ctrl.value = 1.0;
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
    if (!_hasChanged || !widget.animate) {
      return Text(
        widget.text,
        maxLines: widget.maxLines,
        overflow: TextOverflow.ellipsis,
        softWrap: false,
        style: widget.style,
      );
    }

    final chars = widget.text.characters.toList(growable: false);
    final totalMs = (_ctrl.duration?.inMilliseconds ?? 260).toDouble();

    return AnimatedBuilder(
      animation: _ctrl,
      builder: (_, _) {
        if (_ctrl.value >= 0.999) {
          return Text(
            widget.text,
            maxLines: widget.maxLines,
            overflow: TextOverflow.ellipsis,
            softWrap: false,
            style: widget.style,
          );
        }
        final nowMs = _ctrl.value * totalMs;
        return Row(
          mainAxisSize: MainAxisSize.min,
          children: List.generate(chars.length, (i) {
            final startMs = i * 14.0;
            final t = ((nowMs - startMs) / 250.0).clamp(0.0, 1.0);
            final eased = const Cubic(0.23, 1.0, 0.32, 1.0).transform(t);
            final blur = (1.0 - eased) * 5.0;
            final dy = (1.0 - eased) * 3.0;
            Widget glyph = Text(chars[i], style: widget.style);
            if (blur > 0.25) {
              glyph = ImageFiltered(
                imageFilter: ui.ImageFilter.blur(sigmaX: blur, sigmaY: blur),
                child: glyph,
              );
            }
            return Opacity(
              opacity: eased.clamp(0.0, 1.0),
              child: Transform.translate(
                offset: Offset(0, dy),
                child: glyph,
              ),
            );
          }),
        );
      },
    );
  }
}

/// Self-drawing vector checkmark (`glass-draw` from glass-action-button.tsx).
class GlassCheckDrawIcon extends StatefulWidget {
  const GlassCheckDrawIcon({
    super.key,
    required this.color,
    this.size = 17,
    this.strokeWidth = 2.4,
  });

  final Color color;
  final double size;
  final double strokeWidth;

  @override
  State<GlassCheckDrawIcon> createState() => _GlassCheckDrawIconState();
}

class _GlassCheckDrawIconState extends State<GlassCheckDrawIcon>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 520),
    )..forward();
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: widget.size,
      height: widget.size,
      child: AnimatedBuilder(
        animation: _ctrl,
        builder: (_, _) {
          // 120ms lead delay matching `animation: glass-draw .42s cubic-bezier(.65,0,.35,1) .12s both`
          final raw = ((_ctrl.value - 0.18) / 0.82).clamp(0.0, 1.0);
          final progress = const Cubic(0.65, 0.0, 0.35, 1.0).transform(raw);
          return CustomPaint(
            painter: _CheckDrawPainter(
              progress: progress,
              color: widget.color,
              strokeWidth: widget.strokeWidth,
            ),
          );
        },
      ),
    );
  }
}

class _CheckDrawPainter extends CustomPainter {
  _CheckDrawPainter({
    required this.progress,
    required this.color,
    required this.strokeWidth,
  });

  final double progress;
  final Color color;
  final double strokeWidth;

  @override
  void paint(Canvas canvas, Size size) {
    if (progress <= 0.001) return;
    final sx = size.width / 24.0;
    final sy = size.height / 24.0;
    final fullPath = Path()
      ..moveTo(4.5 * sx, 12.75 * sy)
      ..lineTo(10.5 * sx, 18.75 * sy)
      ..lineTo(19.5 * sx, 5.25 * sy);

    final metrics = fullPath.computeMetrics().toList();
    if (metrics.isEmpty) return;
    final metric = metrics.first;
    final sub = metric.extractPath(0, metric.length * progress);

    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = strokeWidth
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;

    canvas.drawPath(sub, paint);
  }

  @override
  bool shouldRepaint(covariant _CheckDrawPainter oldDelegate) =>
      oldDelegate.progress != progress || oldDelegate.color != color;
}

// ============================================================================
// 2. GlassActionButton (https://liquidglass.onemorethink.dev/docs/action-button)
// ============================================================================

enum GlassActionState { idle, pending, success }

enum GlassActionSize { sm, md, lg }

/// Flagship Liquid Glass Action Button modeled directly after
/// https://liquidglass.onemorethink.dev/docs/action-button:
///
/// - **Idle**: `[ Label ]   ( → )` — the action arrow/icon floats apart as a separate
///   circular liquid glass droplet with a gooey metaball liquid bridge while separating.
/// - **Pending**: Press melts the droplet smoothly into the pill body (`dropletIn` spring),
///   collapses the gap, swaps the label letter-by-letter out of blur, and spins a crisp loader.
/// - **Success**: Stays merged; a checkmark draws itself in (`GlassCheckDrawIcon`), the glass
///   swells with a spring pulse + internal luminance glow (`GLOW`), holds briefly, and optionally
///   splits back out into a droplet after [resetAfter] or when [resetKey] changes.
class GlassActionButton extends StatefulWidget {
  const GlassActionButton({
    super.key,
    required this.label,
    required this.onAction,
    this.pendingLabel,
    this.successLabel,
    this.errorLabel,
    this.onActionError,
    this.icon = Icons.arrow_forward_rounded,
    this.resetAfter = const Duration(milliseconds: 2200),
    this.resetKey,
    this.style = GlassSurfaceStyle.hybrid,
    this.size = GlassActionSize.md,
    this.tintColor,
    this.foregroundColor,
    this.fullWidth = false,
    this.enabled = true,
  });

  final String label;
  final FutureOr<void> Function() onAction;
  final String? pendingLabel;
  final String? successLabel;
  final String? errorLabel;
  final void Function(Object error)? onActionError;
  final IconData icon;
  final Duration? resetAfter;
  final Object? resetKey;
  final GlassSurfaceStyle style;
  final GlassActionSize size;
  final Color? tintColor;
  final Color? foregroundColor;
  final bool fullWidth;
  final bool enabled;

  @override
  State<GlassActionButton> createState() => _GlassActionButtonState();
}

class _GlassActionButtonState extends State<GlassActionButton>
    with TickerProviderStateMixin {
  GlassActionState _state = GlassActionState.idle;
  bool _failed = false;
  int _runId = 0;
  Timer? _resetTimer;
  Timer? _pulseHoldTimer;

  // Physics springs (stopped completely at rest!)
  late final Ticker _ticker;
  Duration _lastTick = Duration.zero;
  final GlassSpringState _apartSpring = GlassSpringState(1.0); // 1 = droplet apart, 0 = merged
  final GlassSpringState _pressSpring = GlassSpringState(0.0);
  final GlassSpringState _swellSpring = GlassSpringState(0.0);
  final GlassSpringState _glowSpring = GlassSpringState(0.0);
  final GlassSpringState _hoverX = GlassSpringState(1.0);
  final GlassSpringState _hoverY = GlassSpringState(1.0);

  bool _isPressed = false;
  bool _isHovered = false;
  bool _pulseActive = false;
  Offset? _pressLocal;

  late final AnimationController _spinCtrl;

  double get _height => switch (widget.size) {
        GlassActionSize.sm => 36.0,
        GlassActionSize.md => 42.0,
        GlassActionSize.lg => 48.0,
      };

  double get _fontSize => switch (widget.size) {
        GlassActionSize.sm => 12.8,
        GlassActionSize.md => 13.8,
        GlassActionSize.lg => 15.0,
      };

  double get _iconSize => switch (widget.size) {
        GlassActionSize.sm => 15.0,
        GlassActionSize.md => 17.0,
        GlassActionSize.lg => 19.0,
      };

  double get _leftPad => switch (widget.size) {
        GlassActionSize.sm => 16.0,
        GlassActionSize.md => 20.0,
        GlassActionSize.lg => 24.0,
      };

  /// Distance between pill body's right edge and the floating droplet's left edge when apart.
  double get _dropletGap => switch (widget.size) {
        GlassActionSize.sm => 8.0,
        GlassActionSize.md => 10.0,
        GlassActionSize.lg => 12.0,
      };

  @override
  void initState() {
    super.initState();
    _ticker = createTicker(_onTick);
    _spinCtrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 800),
    );
  }

  @override
  void didUpdateWidget(covariant GlassActionButton oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.resetKey != widget.resetKey) {
      _runId++;
      _resetTimer?.cancel();
      _pulseHoldTimer?.cancel();
      _spinCtrl.stop();
      setState(() {
        _state = GlassActionState.idle;
        _failed = false;
        _pulseActive = false;
      });
      _wake();
    }
  }

  @override
  void dispose() {
    _resetTimer?.cancel();
    _pulseHoldTimer?.cancel();
    _ticker.dispose();
    _spinCtrl.dispose();
    super.dispose();
  }

  void _wake() {
    if (!_ticker.isActive) {
      _lastTick = Duration.zero;
      _ticker.start();
    }
  }

  void _onTick(Duration elapsed) {
    final dt = _lastTick == Duration.zero
        ? 1.0 / 60.0
        : (elapsed - _lastTick).inMicroseconds / 1e6;
    _lastTick = elapsed;

    final apartTarget = _state == GlassActionState.idle ? 1.0 : 0.0;
    final apartSpec = apartTarget > 0.5
        ? LiquidGlassSprings.dropletOut
        : LiquidGlassSprings.dropletIn;

    final m1 = stepGlassSpring(_apartSpring, apartTarget, apartSpec, dt);
    final m2 = stepGlassSpring(
      _pressSpring,
      _isPressed ? 1.0 : 0.0,
      LiquidGlassSprings.press,
      dt,
    );
    final m3 = stepGlassSpring(
      _swellSpring,
      _pulseActive ? 1.0 : 0.0,
      LiquidGlassSprings.press,
      dt,
    );
    final glowTarget = (_isPressed || _pulseActive) ? 1.0 : 0.0;
    final m4 = stepGlassSpring(
      _glowSpring,
      glowTarget,
      glowTarget > 0.5 ? LiquidGlassSprings.glowRise : LiquidGlassSprings.glowFade,
      dt,
    );
    final m5 = stepGlassSpring(
      _hoverX,
      _isHovered && !_isPressed ? 1.028 : 1.0,
      LiquidGlassSprings.hoverX,
      dt,
    );
    final m6 = stepGlassSpring(
      _hoverY,
      _isHovered && !_isPressed ? 1.036 : 1.0,
      LiquidGlassSprings.hoverY,
      dt,
    );

    if (mounted) setState(() {});
    if (!(m1 || m2 || m3 || m4 || m5 || m6)) {
      _ticker.stop();
    }
  }

  Future<void> _trigger() async {
    if (!widget.enabled || _state != GlassActionState.idle) return;
    HapticFeedback.lightImpact();
    final id = ++_runId;
    _resetTimer?.cancel();
    _pulseHoldTimer?.cancel();

    setState(() {
      _failed = false;
      _state = GlassActionState.pending;
    });
    _spinCtrl.repeat();
    _wake();

    try {
      await Future<void>.sync(widget.onAction);
      if (!mounted || id != _runId) return;
      HapticFeedback.mediumImpact();
      _spinCtrl.stop();
      setState(() {
        _state = GlassActionState.success;
        _pulseActive = true;
      });
      _wake();

      // Swell hold matching `SUCCESS_WAIT` (0.6s after check draws in)
      _pulseHoldTimer = Timer(const Duration(milliseconds: 950), () {
        if (!mounted || id != _runId) return;
        setState(() => _pulseActive = false);
        _wake();
      });

      if (widget.resetAfter != null && widget.resetAfter! > Duration.zero) {
        _resetTimer = Timer(widget.resetAfter!, () {
          if (!mounted || id != _runId) return;
          setState(() {
            _state = GlassActionState.idle;
            _pulseActive = false;
          });
          _wake();
        });
      }
    } catch (e) {
      if (mounted && id == _runId) {
        HapticFeedback.heavyImpact();
        _spinCtrl.stop();
        setState(() {
          _state = GlassActionState.idle;
          _failed = true;
          _pulseActive = false;
        });
        _wake();
      }
      widget.onActionError?.call(e);
    }
  }

  String get _activeLabel => switch (_state) {
        GlassActionState.pending => widget.pendingLabel ?? widget.label,
        GlassActionState.success => widget.successLabel ?? widget.label,
        GlassActionState.idle => _failed ? (widget.errorLabel ?? widget.label) : widget.label,
      };

  @override
  Widget build(BuildContext context) {
    final activeTheme = LiquidGlassThemeScope.of(context);
    final isTinted = widget.style == GlassSurfaceStyle.tinted;
    final h = _height;
    final apart = _apartSpring.x.clamp(-0.08, 1.12);
    final apartClamped = apart.clamp(0.0, 1.0);

    final baseTint = widget.tintColor ??
        (isTinted ? Colors.white : activeTheme.glassTint);
    final isBrightTint = isTinted && baseTint.computeLuminance() > 0.52;
    final fgColor = widget.foregroundColor ??
        (isBrightTint ? const Color(0xFF0B0C12) : Colors.white);
    final rimColor = isTinted
        ? Color.lerp(Colors.white, baseTint, 0.22)!
        : activeTheme.rimTint;

    // Swell on success pulse + slight tactile squeeze on press + out-of-phase hover wobble
    final pressScale = 1.0 - _pressSpring.x * 0.035 + _swellSpring.x * 0.048;
    final sx = pressScale * _hoverX.x;
    final sy = pressScale * _hoverY.x;

    // When apart: pill body has symmetric left/right padding (`_leftPad`) + `_dropletGap` + droplet (`h`).
    // When merged: icon sits cleanly inside the pill's right cap (`h * 0.92`).
    final mergedIconSlot = h * 0.92;
    final apartSlot = _leftPad + _dropletGap + h;
    final rightSlotWidth = mergedIconSlot + (apartSlot - mergedIconSlot) * apartClamped;

    final glowAmount = (_glowSpring.x * 1.45 + _swellSpring.x * 0.95).clamp(0.0, 2.2);

    Widget iconChild;
    switch (_state) {
      case GlassActionState.pending:
        iconChild = RotationTransition(
          key: const ValueKey('pending'),
          turns: _spinCtrl,
          child: SizedBox(
            width: _iconSize,
            height: _iconSize,
            child: CustomPaint(
              painter: _GlassArcSpinnerPainter(color: fgColor, strokeWidth: 2.2),
            ),
          ),
        );
      case GlassActionState.success:
        iconChild = GlassCheckDrawIcon(
          key: const ValueKey('success'),
          color: fgColor,
          size: _iconSize + 1,
          strokeWidth: 2.4,
        );
      case GlassActionState.idle:
        iconChild = Icon(
          widget.icon,
          key: const ValueKey('idle'),
          size: _iconSize,
          color: fgColor,
        );
    }

    final contentRow = Row(
      mainAxisSize: widget.fullWidth ? MainAxisSize.max : MainAxisSize.min,
      children: [
        SizedBox(width: _leftPad),
        if (widget.fullWidth) ...[
          Expanded(
            child: Center(
              child: AnimatedSize(
                duration: const Duration(milliseconds: 260),
                curve: const Cubic(0.2, 0.8, 0.2, 1.0),
                child: GlassLetterSwap(
                  text: _activeLabel,
                  style: TextStyle(
                    color: fgColor,
                    fontSize: _fontSize,
                    fontWeight: FontWeight.w700,
                    letterSpacing: -0.2,
                  ),
                ),
              ),
            ),
          ),
          SizedBox(width: rightSlotWidth),
        ] else ...[
          AnimatedSize(
            duration: const Duration(milliseconds: 260),
            curve: const Cubic(0.2, 0.8, 0.2, 1.0),
            child: GlassLetterSwap(
              text: _activeLabel,
              style: TextStyle(
                color: fgColor,
                fontSize: _fontSize,
                fontWeight: FontWeight.w700,
                letterSpacing: -0.2,
              ),
            ),
          ),
          SizedBox(width: rightSlotWidth),
        ],
      ],
    );

    final body = Opacity(
      opacity: widget.enabled ? 1.0 : 0.45,
      child: Transform(
        alignment: Alignment.center,
        transform: Matrix4.diagonal3Values(sx, sy, 1.0),
        child: SizedBox(
          height: h,
          width: widget.fullWidth ? double.infinity : null,
          child: Stack(
            clipBehavior: Clip.none,
            alignment: Alignment.centerLeft,
            children: [
              // Real Impeller GPU Backdrop Refraction + SDF/Metaball droplet glass renderer
              Positioned.fill(
                child: _GlassActionDropletLayer(
                  apart: apart,
                  dropletGap: _dropletGap,
                  tintColor: baseTint,
                  rimColor: rimColor,
                  isTinted: isTinted,
                  isBrightTint: isBrightTint,
                  glowLocal: _pressLocal,
                  glowAmount: glowAmount,
                  swell: _swellSpring.x.clamp(0.0, 1.0),
                ),
              ),
              // Label row
              SizedBox(height: h, child: contentRow),
              // Icon riding inside the floating droplet (shifts slightly inward when merged)
              Positioned(
                right: (1.0 - apartClamped) * 3.0,
                top: 0,
                bottom: 0,
                width: h,
                child: Center(
                  child: AnimatedSwitcher(
                    duration: const Duration(milliseconds: 240),
                    switchInCurve: const Cubic(0.23, 1.0, 0.32, 1.0),
                    transitionBuilder: (child, anim) => FadeTransition(
                      opacity: anim,
                      child: ScaleTransition(
                        scale: Tween<double>(begin: 0.72, end: 1.0).animate(anim),
                        child: child,
                      ),
                    ),
                    child: iconChild,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );

    return MouseRegion(
      cursor: widget.enabled && _state == GlassActionState.idle
          ? SystemMouseCursors.click
          : SystemMouseCursors.basic,
      onEnter: (_) {
        if (!_isHovered) {
          _isHovered = true;
          _wake();
        }
      },
      onExit: (_) {
        if (_isHovered) {
          _isHovered = false;
          _wake();
        }
      },
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: widget.enabled && _state == GlassActionState.idle
            ? (d) {
                _isPressed = true;
                _pressLocal = d.localPosition;
                _wake();
              }
            : null,
        onTapUp: (_) {
          _isPressed = false;
          _wake();
        },
        onTapCancel: () {
          _isPressed = false;
          _wake();
        },
        onTap: widget.enabled && _state == GlassActionState.idle ? _trigger : null,
        child: body,
      ),
    );
  }
}

class _GlassArcSpinnerPainter extends CustomPainter {
  _GlassArcSpinnerPainter({required this.color, required this.strokeWidth});

  final Color color;
  final double strokeWidth;

  @override
  void paint(Canvas canvas, Size size) {
    final rect = Offset.zero & size;
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = strokeWidth
      ..strokeCap = StrokeCap.round;
    canvas.drawArc(rect.deflate(strokeWidth * 0.6), -math.pi / 2, math.pi * 1.48, false, paint);
  }

  @override
  bool shouldRepaint(covariant _GlassArcSpinnerPainter oldDelegate) =>
      oldDelegate.color != color;
}

/// Paints the ActionButton's pill body + separating circular droplet + analytical gooey
/// liquid metaball bridge when they are within cohesion range, complete with Liquid Glass
/// top sheen, inner depth bevel, Fresnel dual-pole specular rim, warm caustic & press glow!
class _GlassActionDropletPainter extends CustomPainter {
  _GlassActionDropletPainter({
    required this.apart,
    required this.dropletGap,
    required this.tintColor,
    required this.rimColor,
    required this.isTinted,
    required this.isBrightTint,
    required this.glowAmount,
    required this.swell,
    this.glowLocal,
  });

  final double apart;
  final double dropletGap;
  final Color tintColor;
  final Color rimColor;
  final bool isTinted;
  final bool isBrightTint;
  final double glowAmount;
  final double swell;
  final Offset? glowLocal;

  Path _buildUnifiedPath(Size size) {
    final h = size.height;
    final r = h / 2.0;
    final sep = apart.clamp(0.0, 1.0);

    // Merged: one seamless pill covering the whole width
    if (sep <= 0.01) {
      return Path()..addRRect(RRect.fromRectAndRadius(Offset.zero & size, Radius.circular(r)));
    }

    // Droplet circle center is at (size.width - r, r), radius = r
    final dropCx = size.width - r;
    // Pill body ends left of the droplet by (dropletGap + h) * sep ... wait:
    // At sep = 1.0, pill right edge is at size.width - h - dropletGap;
    // At sep = 0.0, pill right edge is at size.width (completely swallowing the droplet).
    final bodyRight = size.width - (h + dropletGap) * sep;
    final bodyWidth = math.max(h, bodyRight);
    final bodyRRect = RRect.fromRectAndRadius(
      Rect.fromLTWH(0, 0, bodyWidth, h),
      Radius.circular(r),
    );
    final dropRect = Rect.fromCircle(center: Offset(dropCx, r), radius: r);

    final path = Path()
      ..addRRect(bodyRRect)
      ..addOval(dropRect);

    // Analytical gooey metaball liquid neck bridge while droplet is splitting/merging!
    // Bridge exists while gap between right cap center (bodyWidth - r) and dropCx is within cohesion threshold.
    final capCx = bodyWidth - r;
    final centerDist = (dropCx - capCx).abs();
    final maxBridgeDist = h + dropletGap * 0.85;
    if (centerDist > 1.0 && centerDist < maxBridgeDist) {
      final t = (1.0 - (centerDist / maxBridgeDist)).clamp(0.0, 1.0);
      // Neck thickness pinches smoothly to a liquid thread before snapping apart
      final waistHalfH = r * math.pow(t, 0.72).toDouble();
      final midX = (capCx + dropCx) * 0.5;
      final bridge = Path()
        ..moveTo(capCx, 0)
        ..quadraticBezierTo(midX, r - waistHalfH, dropCx, 0)
        ..lineTo(dropCx, h)
        ..quadraticBezierTo(midX, r + waistHalfH, capCx, h)
        ..close();
      return Path.combine(PathOperation.union, path, bridge);
    }

    return path;
  }

  @override
  void paint(Canvas canvas, Size size) {
    if (size.width < 4 || size.height < 4) return;
    final path = _buildUnifiedPath(size);
    final rect = Offset.zero & size;

    // 1. Multi-layer soft optical drop shadow
    canvas.drawShadow(
      path.shift(const Offset(0, 5)),
      Colors.black.withValues(alpha: isTinted ? 0.34 : 0.44),
      14,
      true,
    );

    // 2. Optical Liquid Glass body fill
    final fillPaint = Paint()..style = PaintingStyle.fill;
    if (isTinted) {
      final top = Color.alphaBlend(
        Colors.white.withValues(alpha: isBrightTint ? 0.25 : 0.22),
        tintColor.withValues(alpha: 0.94),
      );
      final mid = tintColor.withValues(alpha: 0.88);
      final bot = Color.alphaBlend(
        Colors.black.withValues(alpha: 0.14),
        tintColor.withValues(alpha: 0.92),
      );
      fillPaint.shader = LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [top, mid, bot],
        stops: const [0.0, 0.5, 1.0],
      ).createShader(rect);
    } else {
      final base = tintColor.withValues(alpha: 0.48);
      fillPaint.shader = LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [
          Color.alphaBlend(rimColor.withValues(alpha: 0.16), base),
          Color.alphaBlend(Colors.white.withValues(alpha: 0.045), base),
          Color.alphaBlend(rimColor.withValues(alpha: 0.09), base),
        ],
        stops: const [0.0, 0.52, 1.0],
      ).createShader(rect);
    }
    canvas.drawPath(path, fillPaint);

    // 3. Clipped optical internal effects (top specular sheen, warm caustic, press glow)
    canvas.save();
    canvas.clipPath(path);

    // Top curved reflection sheen
    final topRect = Rect.fromLTWH(0, 0, size.width, size.height * 0.52);
    canvas.drawRect(
      topRect,
      Paint()
        ..shader = LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [
            Colors.white.withValues(alpha: isBrightTint ? 0.45 : 0.22),
            Colors.transparent,
          ],
        ).createShader(topRect),
    );

    // Warm bottom caustic
    if (!isBrightTint) {
      final cRect = Rect.fromLTWH(size.width * 0.08, size.height * 0.50, size.width * 0.84, size.height * 0.55);
      canvas.drawRect(
        cRect,
        Paint()
          ..shader = RadialGradient(
            center: const Alignment(0, 1.0),
            radius: 1.0,
            colors: [
              const Color(0xFFFFEFE0).withValues(alpha: 0.12 + swell * 0.08),
              Colors.transparent,
            ],
          ).createShader(cRect),
      );
    }

    // Press internal luminance glow (`GLOW`)
    if (glowAmount > 0.01) {
      final center = glowLocal ?? Offset(size.width * 0.5, size.height * 0.5);
      final rad = math.max(size.width, size.height) * 0.85;
      canvas.drawCircle(
        center,
        rad,
        Paint()
          ..blendMode = BlendMode.plus
          ..shader = RadialGradient(
            colors: [
              Colors.white.withValues(alpha: (glowAmount * 0.22).clamp(0.0, 0.38)),
              rimColor.withValues(alpha: (glowAmount * 0.10).clamp(0.0, 0.20)),
              Colors.transparent,
            ],
            stops: const [0.0, 0.45, 1.0],
          ).createShader(Rect.fromCircle(center: center, radius: rad)),
      );
    }

    canvas.restore();

    // 4. Dual-pole Fresnel specular rim stroke (follows exact unified body+droplet contour!)
    final rimPaint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.15
      ..shader = LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: [
          rimColor.withValues(alpha: isBrightTint ? 0.90 : 0.56),
          rimColor.withValues(alpha: 0.14),
          rimColor.withValues(alpha: 0.10),
          rimColor.withValues(alpha: isBrightTint ? 0.55 : 0.36),
        ],
        stops: const [0.0, 0.35, 0.68, 1.0],
      ).createShader(rect);
    canvas.drawPath(path, rimPaint);
  }

  @override
  bool shouldRepaint(covariant _GlassActionDropletPainter oldDelegate) =>
      oldDelegate.apart != apart ||
      oldDelegate.tintColor != tintColor ||
      oldDelegate.rimColor != rimColor ||
      oldDelegate.isTinted != isTinted ||
      oldDelegate.glowAmount != glowAmount ||
      oldDelegate.glowLocal != glowLocal ||
      oldDelegate.swell != swell;
}

// ============================================================================
// 3. GlassButton (with Hover Wobble, Rubber-Band Pull & Press Luminance Glow)
// ============================================================================

enum GlassButtonSize { sm, md, lg }

/// Interactive Liquid Glass button modeled after liquidglass.onemorethink.dev `/docs/button`:
/// - Out-of-phase hover wobble (`hoverX` / `hoverY`)
/// - Press internal luminance glow (`GLOW`) at the exact touch point
/// - Rubber-band gel drag pull & stretch (`pull: true`)
/// - `GlassLetterSwap` when [label] changes dynamically
class GlassButton extends StatefulWidget {
  const GlassButton({
    super.key,
    this.label,
    this.child,
    this.icon,
    this.iconAtEnd = false,
    this.onTap,
    this.style = GlassSurfaceStyle.hybrid,
    this.size = GlassButtonSize.md,
    this.tintColor,
    this.surfaceOpacity,
    this.foregroundColor,
    this.borderRadius,
    this.padding,
    this.pull = true,
    this.fullWidth = false,
    this.enableBlur = false,
    this.tooltip,
  });

  final String? label;
  final Widget? child;
  final IconData? icon;
  final bool iconAtEnd;
  final VoidCallback? onTap;
  final GlassSurfaceStyle style;
  final GlassButtonSize size;
  final Color? tintColor;
  final double? surfaceOpacity;
  final Color? foregroundColor;
  final BorderRadius? borderRadius;
  final EdgeInsetsGeometry? padding;
  final bool pull;
  final bool fullWidth;
  final bool enableBlur;
  final String? tooltip;

  @override
  State<GlassButton> createState() => _GlassButtonState();
}

class _GlassButtonState extends State<GlassButton> with SingleTickerProviderStateMixin {
  late final Ticker _ticker;
  Duration _lastTick = Duration.zero;

  final GlassSpringState _press = GlassSpringState(0.0);
  final GlassSpringState _glow = GlassSpringState(0.0);
  final GlassSpringState _hoverX = GlassSpringState(1.0);
  final GlassSpringState _hoverY = GlassSpringState(1.0);
  final GlassSpringState _pullX = GlassSpringState(0.0);
  final GlassSpringState _pullY = GlassSpringState(0.0);

  bool _pressed = false;
  bool _hovered = false;
  Offset? _pressStart;
  Offset? _pressLocal;
  Offset _pullTarget = Offset.zero;

  @override
  void initState() {
    super.initState();
    _ticker = createTicker(_onTick);
  }

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }

  void _wake() {
    if (!_ticker.isActive) {
      _lastTick = Duration.zero;
      _ticker.start();
    }
  }

  void _onTick(Duration elapsed) {
    final dt = _lastTick == Duration.zero
        ? 1.0 / 60.0
        : (elapsed - _lastTick).inMicroseconds / 1e6;
    _lastTick = elapsed;

    final m1 = stepGlassSpring(_press, _pressed ? 1.0 : 0.0, LiquidGlassSprings.press, dt);
    final m2 = stepGlassSpring(
      _glow,
      _pressed ? 1.0 : 0.0,
      _pressed ? LiquidGlassSprings.glowRise : LiquidGlassSprings.glowFade,
      dt,
    );
    final m3 = stepGlassSpring(
      _hoverX,
      _hovered && !_pressed ? 1.032 : 1.0,
      LiquidGlassSprings.hoverX,
      dt,
    );
    final m4 = stepGlassSpring(
      _hoverY,
      _hovered && !_pressed ? 1.04 : 1.0,
      LiquidGlassSprings.hoverY,
      dt,
    );
    final pullSpec = _pressed ? LiquidGlassSprings.pullFollow : LiquidGlassSprings.pullRelease;
    final m5 = stepGlassSpring(_pullX, _pullTarget.dx, pullSpec, dt);
    final m6 = stepGlassSpring(_pullY, _pullTarget.dy, pullSpec, dt);

    if (mounted) setState(() {});
    if (!(m1 || m2 || m3 || m4 || m5 || m6)) {
      _ticker.stop();
    }
  }

  double get _height => switch (widget.size) {
        GlassButtonSize.sm => 32.0,
        GlassButtonSize.md => 40.0,
        GlassButtonSize.lg => 46.0,
      };

  double get _fontSize => switch (widget.size) {
        GlassButtonSize.sm => 12.2,
        GlassButtonSize.md => 13.5,
        GlassButtonSize.lg => 14.5,
      };

  double get _iconSize => switch (widget.size) {
        GlassButtonSize.sm => 14.5,
        GlassButtonSize.md => 17.0,
        GlassButtonSize.lg => 19.0,
      };

  @override
  Widget build(BuildContext context) {
    final activeTheme = LiquidGlassThemeScope.of(context);
    final enabled = widget.onTap != null;
    final isTinted = widget.style == GlassSurfaceStyle.tinted;
    final baseTint = widget.tintColor ??
        (isTinted ? Colors.white : activeTheme.glassTint);
    final isBrightTint = isTinted && baseTint.computeLuminance() > 0.52;
    final fgColor = widget.foregroundColor ??
        (isBrightTint ? const Color(0xFF0B0C12) : Colors.white);

    final radius = widget.borderRadius ?? BorderRadius.circular(_height / 2);
    final isIconOnly = widget.label == null && widget.child == null && widget.icon != null;
    final resolvedPad = widget.padding ??
        (isIconOnly
            ? EdgeInsets.zero
            : EdgeInsets.symmetric(
                horizontal: switch (widget.size) {
                  GlassButtonSize.sm => 12.0,
                  GlassButtonSize.md => 16.0,
                  GlassButtonSize.lg => 20.0,
                },
              ));

    // Gel stretch along pull direction (`PULL` in engine.ts)
    final stretchX = 1.0 + (_pullX.x.abs() * 0.012).clamp(0.0, 0.10) - (_pullY.x.abs() * 0.005).clamp(0.0, 0.05);
    final stretchY = 1.0 + (_pullY.x.abs() * 0.012).clamp(0.0, 0.10) - (_pullX.x.abs() * 0.005).clamp(0.0, 0.05);
    final pressScale = 1.0 - _press.x * 0.038;
    final sx = pressScale * _hoverX.x * stretchX;
    final sy = pressScale * _hoverY.x * stretchY;

    Widget inner;
    if (widget.child != null) {
      inner = widget.child!;
    } else if (isIconOnly) {
      inner = Icon(widget.icon, size: _iconSize, color: fgColor);
    } else {
      final textStyle = TextStyle(
        color: fgColor,
        fontSize: _fontSize,
        fontWeight: isBrightTint ? FontWeight.w800 : FontWeight.w600,
        letterSpacing: -0.15,
      );
      inner = Row(
        mainAxisSize: widget.fullWidth ? MainAxisSize.max : MainAxisSize.min,
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          if (widget.icon != null && !widget.iconAtEnd) ...[
            Icon(widget.icon, size: _iconSize, color: fgColor),
            if (widget.label != null) const SizedBox(width: 6),
          ],
          if (widget.label != null)
            Flexible(
              child: GlassLetterSwap(
                text: widget.label!,
                style: textStyle,
              ),
            ),
          if (widget.icon != null && widget.iconAtEnd) ...[
            if (widget.label != null) const SizedBox(width: 6),
            Icon(widget.icon, size: _iconSize, color: fgColor),
          ],
        ],
      );
    }

    Widget btn = Opacity(
      opacity: enabled ? 1.0 : 0.44,
      child: Transform.translate(
        offset: Offset(_pullX.x, _pullY.x),
        child: Transform(
          alignment: Alignment.center,
          transform: Matrix4.diagonal3Values(sx, sy, 1.0),
          child: SizedBox(
            width: widget.fullWidth
                ? double.infinity
                : (isIconOnly ? _height : null),
            height: _height,
            child: LiquidGlassSurface(
              borderRadius: radius,
              style: widget.style,
              blur: widget.enableBlur ? 18 : 0,
              enableBlur: widget.enableBlur,
              useShader: widget.enableBlur,
              showShadow: isTinted || widget.enableBlur,
              tint: baseTint,
              opacity: widget.surfaceOpacity ?? (isTinted ? 0.92 : 0.36),
              borderOpacity: isTinted ? 0.44 : 0.28,
              customRimColor: isTinted && !isBrightTint ? baseTint : null,
              caustic: isBrightTint ? 0.0 : 0.08,
              squircle: false,
              padding: resolvedPad,
              pressGlowLocal: _pressLocal,
              pressGlowAmount: _glow.x * 1.4,
              child: Center(widthFactor: widget.fullWidth ? null : 1.0, child: inner),
            ),
          ),
        ),
      ),
    );

    btn = MouseRegion(
      cursor: enabled ? SystemMouseCursors.click : SystemMouseCursors.basic,
      onEnter: (_) {
        if (!_hovered) {
          _hovered = true;
          _wake();
        }
      },
      onExit: (_) {
        if (_hovered) {
          _hovered = false;
          _wake();
        }
      },
      child: Listener(
        behavior: HitTestBehavior.opaque,
        onPointerDown: enabled
            ? (e) {
                _pressed = true;
                _pressStart = e.position;
                _pressLocal = e.localPosition;
                _pullTarget = Offset.zero;
                _wake();
              }
            : null,
        onPointerMove: enabled && widget.pull
            ? (e) {
                if (!_pressed || _pressStart == null) return;
                final delta = e.position - _pressStart!;
                _pullTarget = Offset(
                  rubberBandPull(delta.dx, 7.0),
                  rubberBandPull(delta.dy, 5.5),
                );
                _wake();
              }
            : null,
        onPointerUp: (_) {
          if (_pressed) {
            _pressed = false;
            _pullTarget = Offset.zero;
            _wake();
          }
        },
        onPointerCancel: (_) {
          if (_pressed) {
            _pressed = false;
            _pullTarget = Offset.zero;
            _wake();
          }
        },
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: enabled
              ? () {
                  HapticFeedback.lightImpact();
                  widget.onTap!();
                }
              : null,
          child: btn,
        ),
      ),
    );

    if (widget.tooltip != null) {
      return Tooltip(message: widget.tooltip!, child: btn);
    }
    return btn;
  }
}

// ============================================================================
// 4. GlassButtonGroup (from glass-button-group.tsx)
// ============================================================================

/// Related actions fused into ONE shared Liquid Glass capsule body with hairline dividers.
class GlassButtonGroup extends StatelessWidget {
  const GlassButtonGroup({
    super.key,
    required this.children,
    this.height = 36,
    this.enableBlur = false,
    this.borderRadius,
  });

  final List<Widget> children;
  final double height;
  final bool enableBlur;
  final BorderRadius? borderRadius;

  @override
  Widget build(BuildContext context) {
    final radius = borderRadius ?? BorderRadius.circular(height / 2);
    return LiquidGlassSurface(
      borderRadius: radius,
      style: GlassSurfaceStyle.hybrid,
      blur: enableBlur ? 18 : 0,
      enableBlur: enableBlur,
      useShader: enableBlur,
      showShadow: enableBlur,
      opacity: 0.34,
      borderOpacity: 0.28,
      squircle: false,
      padding: const EdgeInsets.symmetric(horizontal: 3, vertical: 2),
      child: SizedBox(
        height: height - 4,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: children,
        ),
      ),
    );
  }
}

class GlassButtonGroupItem extends StatefulWidget {
  const GlassButtonGroupItem({
    super.key,
    this.icon,
    this.label,
    this.onTap,
    this.active = false,
    this.activeColor,
    this.tooltip,
    this.spinning = false,
  });

  final IconData? icon;
  final String? label;
  final VoidCallback? onTap;
  final bool active;
  final Color? activeColor;
  final String? tooltip;
  final bool spinning;

  @override
  State<GlassButtonGroupItem> createState() => _GlassButtonGroupItemState();
}

class _GlassButtonGroupItemState extends State<GlassButtonGroupItem> {
  bool _hovered = false;
  bool _pressed = false;

  @override
  Widget build(BuildContext context) {
    final enabled = widget.onTap != null && !widget.spinning;
    final fg = widget.active
        ? (widget.activeColor ?? Colors.white)
        : Colors.white.withValues(alpha: _hovered ? 0.96 : 0.78);

    Widget item = MouseRegion(
      cursor: enabled ? SystemMouseCursors.click : SystemMouseCursors.basic,
      onEnter: (_) => setState(() => _hovered = true),
      onExit: (_) => setState(() => _hovered = false),
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: enabled ? (_) => setState(() => _pressed = true) : null,
        onTapUp: (_) => setState(() => _pressed = false),
        onTapCancel: () => setState(() => _pressed = false),
        onTap: enabled
            ? () {
                HapticFeedback.selectionClick();
                widget.onTap!();
              }
            : null,
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 160),
          padding: EdgeInsets.symmetric(
            horizontal: widget.label != null ? 10 : 8,
            vertical: 4,
          ),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(16),
            color: _pressed
                ? Colors.white.withValues(alpha: 0.18)
                : widget.active
                    ? (widget.activeColor ?? Colors.white).withValues(alpha: 0.18)
                    : _hovered
                        ? Colors.white.withValues(alpha: 0.09)
                        : Colors.transparent,
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (widget.spinning)
                const SizedBox(
                  width: 14,
                  height: 14,
                  child: CircularProgressIndicator(strokeWidth: 1.7, color: Colors.white),
                )
              else if (widget.icon != null)
                Icon(widget.icon, size: 16, color: fg),
              if (widget.label != null) ...[
                if (widget.icon != null || widget.spinning) const SizedBox(width: 5),
                Text(
                  widget.label!,
                  style: TextStyle(
                    color: fg,
                    fontSize: 12,
                    fontWeight: widget.active ? FontWeight.w700 : FontWeight.w600,
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );

    if (widget.tooltip != null) {
      return Tooltip(message: widget.tooltip!, child: item);
    }
    return item;
  }
}

class GlassButtonGroupSeparator extends StatelessWidget {
  const GlassButtonGroupSeparator({super.key, this.height = 14});

  final double height;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 0.8,
      height: height,
      margin: const EdgeInsets.symmetric(horizontal: 2),
      color: Colors.white.withValues(alpha: 0.18),
    );
  }
}

// ============================================================================
// 5. GlassTabBar (Floating Capsule with Lifted Refracting Lens & Flex Motion)
// ============================================================================

class GlassTabBarItemData {
  const GlassTabBarItemData({
    required this.icon,
    required this.label,
    this.showDot = false,
  });

  final IconData icon;
  final String label;
  final bool showDot;
}

/// Flagship Floating Liquid Glass Tab Bar modeled directly after
/// liquidglass.onemorethink.dev `/docs/tab-bar`:
/// - Hybrid frosted floating capsule
/// - Press OR drag across tabs: the selection lifts into an enlarged (+14px) crystal-clear
///   magnifying lens with velocity-driven flex squash-and-stretch (`GlassTabBarMotion`)
/// - Dragging past either end elastically stretches the bar and springs back on release!
class GlassTabBar extends StatefulWidget {
  const GlassTabBar({
    super.key,
    required this.items,
    required this.selectedIndex,
    required this.onSelected,
    required this.accent,
    this.height = 58,
    this.lowPower = false,
  });

  final List<GlassTabBarItemData> items;
  final int selectedIndex;
  final ValueChanged<int> onSelected;
  final Color accent;
  final double height;
  final bool lowPower;

  @override
  State<GlassTabBar> createState() => _GlassTabBarState();
}

class _GlassTabBarState extends State<GlassTabBar> with SingleTickerProviderStateMixin {
  late final Ticker _ticker;
  Duration _lastTick = Duration.zero;
  GlassTabBarMotion? _motion;
  double _lastWidth = 0.0;

  static const double _rowInset = 6.0;
  static const double _pillPadV = 4.0;

  @override
  void initState() {
    super.initState();
    _ticker = createTicker(_onTick);
  }

  @override
  void didUpdateWidget(covariant GlassTabBar oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.selectedIndex != widget.selectedIndex && _motion != null) {
      _motion!.selectExternal(widget.selectedIndex, liftLens: true);
      _wake();
    }
  }

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }

  void _wake() {
    if (!_ticker.isActive) {
      _lastTick = Duration.zero;
      _ticker.start();
    }
  }

  void _onTick(Duration elapsed) {
    final dt = _lastTick == Duration.zero
        ? 1.0 / 60.0
        : (elapsed - _lastTick).inMicroseconds / 1e6;
    _lastTick = elapsed;

    final moving = _motion?.step(dt) ?? false;
    if (mounted) setState(() {});
    if (!moving) {
      _ticker.stop();
    }
  }

  void _syncLayout(double width) {
    if (width <= 0 || widget.items.isEmpty) return;
    final count = widget.items.length;
    final innerW = math.max(1.0, width - _rowInset * 2);
    final slotW = innerW / count;
    final slots = List.generate(
      count,
      (i) => GlassTabSlot(
        centerX: _rowInset + slotW * (i + 0.5),
        width: slotW + 4.0,
      ),
    );
    if (_motion == null) {
      _motion = GlassTabBarMotion(
        barWidth: width,
        barHeight: widget.height,
        slots: slots,
        selectedIndex: widget.selectedIndex,
      );
      _lastWidth = width;
    } else if ((width - _lastWidth).abs() > 0.5 || slots.length != count) {
      _lastWidth = width;
      _motion!.updateLayout(width, widget.height, slots);
    }
  }

  @override
  Widget build(BuildContext context) {
    final activeTheme = LiquidGlassThemeScope.of(context);
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth;
        _syncLayout(width);
        final m = _motion!;
        final up = m.lensUp;
        final lensW = m.lensWidth.clamp(48.0, width + 18.0);
        final restH = widget.height - _pillPadV * 2;
        final lensH = ((restH + m.lensGrowPx) * m.lensHeightScale).clamp(38.0, widget.height + 20.0);
        final lensLeft = m.lensCenterX - lensW / 2.0;
        final lensTop = (widget.height - lensH) / 2.0;
        final highlightedIndex = m.hoveredIndex;

        return Transform.translate(
          offset: Offset(m.barOffsetX, m.barOffsetY),
          child: Transform(
            alignment: Alignment.center,
            transform: Matrix4.diagonal3Values(m.barScaleX, m.barScaleY, 1.0),
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onPanDown: (d) {
                HapticFeedback.selectionClick();
                m.press(d.localPosition.dx, d.localPosition.dy);
                _wake();
              },
              onPanUpdate: (d) {
                final prevOver = m.hoveredIndex;
                m.move(d.localPosition.dx, d.localPosition.dy);
                if (m.hoveredIndex != prevOver) {
                  HapticFeedback.selectionClick();
                }
                _wake();
              },
              onPanEnd: (_) {
                final chosen = m.release(commit: true);
                _wake();
                widget.onSelected(chosen);
              },
              onPanCancel: () {
                final chosen = m.release(commit: true);
                _wake();
                widget.onSelected(chosen);
              },
              child: SizedBox(
                height: widget.height,
                child: Stack(
                  clipBehavior: Clip.none,
                  children: [
                    // Main floating hybrid frosted glass capsule
                    Positioned.fill(
                      child: LiquidGlassSurface(
                        borderRadius: BorderRadius.circular(widget.height / 2),
                        style: GlassSurfaceStyle.hybrid,
                        blur: 24,
                        tint: activeTheme.glassTint,
                        opacity: 0.56,
                        borderOpacity: 0.30,
                        lowPower: widget.lowPower,
                        squircle: false,
                        child: const SizedBox.expand(),
                      ),
                    ),

                    // Resting subtle tinted glass pill (fades out smoothly as lifted lens rises)
                    if (up < 0.96)
                      Positioned(
                        left: lensLeft.clamp(4.0, math.max(4.0, width - lensW - 4.0)),
                        top: _pillPadV,
                        width: lensW.clamp(44.0, width - 8.0),
                        height: restH,
                        child: IgnorePointer(
                          child: Opacity(
                            opacity: (1.0 - up).clamp(0.0, 1.0),
                            child: DecoratedBox(
                              decoration: BoxDecoration(
                                borderRadius: BorderRadius.circular(restH / 2),
                                gradient: LinearGradient(
                                  begin: Alignment.topLeft,
                                  end: Alignment.bottomRight,
                                  colors: [
                                    widget.accent.withValues(alpha: 0.24),
                                    Colors.white.withValues(alpha: 0.13),
                                  ],
                                ),
                                border: Border.all(
                                  color: widget.accent.withValues(alpha: 0.38),
                                  width: 0.85,
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),

                    // Tab items (icon + label)
                    Positioned.fill(
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: _rowInset),
                        child: Row(
                          children: List.generate(widget.items.length, (i) {
                            final item = widget.items[i];
                            final active = highlightedIndex == i;
                            final scale = active ? (1.06 + up * 0.08) : 1.0;
                            return Expanded(
                              child: Column(
                                mainAxisAlignment: MainAxisAlignment.center,
                                children: [
                                  Stack(
                                    clipBehavior: Clip.none,
                                    children: [
                                      Transform.scale(
                                        scale: scale,
                                        child: Icon(
                                          item.icon,
                                          size: 20.5,
                                          color: active
                                              ? widget.accent
                                              : Colors.white.withValues(alpha: 0.58),
                                        ),
                                      ),
                                      if (item.showDot)
                                        Positioned(
                                          right: -6,
                                          top: -2,
                                          child: Container(
                                            width: 7,
                                            height: 7,
                                            decoration: BoxDecoration(
                                              shape: BoxShape.circle,
                                              color: widget.accent,
                                              boxShadow: [
                                                BoxShadow(
                                                  color: widget.accent.withValues(alpha: 0.7),
                                                  blurRadius: 6,
                                                ),
                                              ],
                                            ),
                                          ),
                                        ),
                                    ],
                                  ),
                                  const SizedBox(height: 2.5),
                                  Text(
                                    item.label,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      color: active
                                          ? Colors.white
                                          : Colors.white.withValues(alpha: 0.56),
                                      fontSize: 10.5,
                                      fontWeight: active ? FontWeight.w700 : FontWeight.w500,
                                    ),
                                  ),
                                ],
                              ),
                            );
                          }),
                        ),
                      ),
                    ),

                    // Lifted crystal-clear refracting optical lens hovering over active tab during tap/drag!
                    if (up > 0.015)
                      Positioned(
                        left: lensLeft,
                        top: lensTop,
                        width: lensW,
                        height: lensH,
                        child: IgnorePointer(
                          child: Opacity(
                            opacity: up.clamp(0.0, 1.0),
                            child: LiquidGlassSurface(
                              borderRadius: BorderRadius.circular(lensH / 2),
                              style: GlassSurfaceStyle.clear,
                              blur: 0,
                              enableBlur: !widget.lowPower,
                              useShader: !widget.lowPower,
                              squircle: false,
                              refraction: 18.0 * up,
                              dispersion: 0.28 * up,
                              magnify: 0.14 * up,
                              caustic: 0.14 * up,
                              borderOpacity: 0.44,
                              customRimColor: Colors.white,
                              pressGlowAmount: 0.35 * up,
                              child: const SizedBox.expand(),
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}

// ============================================================================
// 6. GlassTabs (Segmented Control with Sliding Refracting Glass Lens)
// ============================================================================

class GlassTabOption<T> {
  const GlassTabOption({
    required this.value,
    required this.label,
    this.icon,
  });

  final T value;
  final String label;
  final IconData? icon;
}

/// Segmented control whose active selection slides as a liquid glass lens
/// (`/docs/tabs` from liquidglass.onemorethink.dev). Supports both tap & horizontal drag!
class GlassTabs<T> extends StatefulWidget {
  const GlassTabs({
    super.key,
    required this.options,
    required this.value,
    required this.onChanged,
    this.accent,
    this.height = 36,
    this.expand = false,
  });

  final List<GlassTabOption<T>> options;
  final T value;
  final ValueChanged<T> onChanged;
  final Color? accent;
  final double height;
  final bool expand;

  @override
  State<GlassTabs<T>> createState() => _GlassTabsState<T>();
}

class _GlassTabsState<T> extends State<GlassTabs<T>> with SingleTickerProviderStateMixin {
  late final Ticker _ticker;
  Duration _lastTick = Duration.zero;

  final GlassSpringState _pos = GlassSpringState(0.0); // 0 .. count-1
  final GlassSpringState _lift = GlassSpringState(0.0);
  final GlassSpringState _flash = GlassSpringState(0.0);

  bool _dragging = false;
  double? _dragIndex;

  int get _selectedIndex {
    final idx = widget.options.indexWhere((o) => o.value == widget.value);
    return idx < 0 ? 0 : idx;
  }

  @override
  void initState() {
    super.initState();
    _pos.snap(_selectedIndex.toDouble());
    _ticker = createTicker(_onTick);
  }

  @override
  void didUpdateWidget(covariant GlassTabs<T> oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.value != widget.value && !_dragging) {
      _flash.x = 0.85;
      _wake();
    }
  }

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }

  void _wake() {
    if (!_ticker.isActive) {
      _lastTick = Duration.zero;
      _ticker.start();
    }
  }

  void _onTick(Duration elapsed) {
    final dt = _lastTick == Duration.zero
        ? 1.0 / 60.0
        : (elapsed - _lastTick).inMicroseconds / 1e6;
    _lastTick = elapsed;

    final target = _dragIndex ?? _selectedIndex.toDouble();
    final spec = _dragging ? LiquidGlassSprings.drag : LiquidGlassSprings.slide;
    final m1 = stepGlassSpring(_pos, target, spec, dt);
    final travelling = (_pos.x - target).abs() > 0.06 || _pos.v.abs() > 0.5;
    final m2 = stepGlassSpring(
      _lift,
      (_dragging || travelling) ? 1.0 : 0.0,
      LiquidGlassSprings.press,
      dt,
    );
    final m3 = stepGlassSpring(_flash, 0.0, LiquidGlassSprings.glowFade, dt);

    if (mounted) setState(() {});
    if (!(m1 || m2 || m3)) {
      _ticker.stop();
    }
  }

  @override
  Widget build(BuildContext context) {
    if (widget.options.isEmpty) return const SizedBox.shrink();
    final count = widget.options.length;
    final activeTheme = LiquidGlassThemeScope.of(context);
    final accent = widget.accent ?? activeTheme.rimTint;

    Widget buildTrack(double? totalWidth) {
      const pad = 3.0;
      final innerH = widget.height - pad * 2;
      final lift = _lift.x.clamp(0.0, 1.0);
      final velStretch = (_pos.v.abs() * 0.024).clamp(0.0, 0.14);

      return LayoutBuilder(
        builder: (context, constraints) {
          final w = totalWidth ??
              (constraints.hasBoundedWidth && constraints.maxWidth.isFinite
                  ? constraints.maxWidth
                  : count * 88.0);
          final innerW = math.max(1.0, w - pad * 2);
          final slotW = innerW / count;
          final clampedPos = _pos.x.clamp(0.0, math.max(0.0, (count - 1).toDouble()));
          final lensW = slotW * (1.0 + lift * 0.06 + velStretch);
          final lensH = innerH * (1.0 + lift * 0.12 - velStretch * 0.35);
          final centerX = pad + slotW * (clampedPos + 0.5);
          final lensLeft = (centerX - lensW / 2.0).clamp(1.0, math.max(1.0, w - lensW - 1.0)).toDouble();
          final lensTop = (widget.height - lensH) / 2.0;

          void handleDrag(double dx) {
            final idx = ((dx - pad) / slotW - 0.5).clamp(0.0, (count - 1).toDouble());
            _dragIndex = idx;
            _wake();
          }

          void commitDrag() {
            final idx = (_dragIndex ?? _selectedIndex.toDouble())
                .round()
                .clamp(0, count - 1);
            _dragging = false;
            _dragIndex = null;
            _flash.x = 0.9;
            _wake();
            if (widget.options[idx].value != widget.value) {
              HapticFeedback.selectionClick();
              widget.onChanged(widget.options[idx].value);
            }
          }

          return GestureDetector(
            behavior: HitTestBehavior.opaque,
            onHorizontalDragStart: (d) {
              _dragging = true;
              handleDrag(d.localPosition.dx);
            },
            onHorizontalDragUpdate: (d) => handleDrag(d.localPosition.dx),
            onHorizontalDragEnd: (_) => commitDrag(),
            onHorizontalDragCancel: commitDrag,
            child: SizedBox(
              width: w,
              height: widget.height,
              child: Stack(
                clipBehavior: Clip.none,
                children: [
                  // Frosted glass pill track
                  Positioned.fill(
                    child: LiquidGlassSurface(
                      borderRadius: BorderRadius.circular(widget.height / 2),
                      style: GlassSurfaceStyle.frosted,
                      blur: 0,
                      enableBlur: false,
                      showShadow: false,
                      opacity: 0.36,
                      borderOpacity: 0.22,
                      squircle: false,
                      child: const SizedBox.expand(),
                    ),
                  ),

                  // Sliding crystal liquid glass lens
                  Positioned(
                    left: lensLeft,
                    top: lensTop,
                    width: lensW,
                    height: lensH,
                    child: IgnorePointer(
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(lensH / 2),
                          gradient: LinearGradient(
                            begin: Alignment.topLeft,
                            end: Alignment.bottomRight,
                            colors: [
                              Color.lerp(
                                Colors.white.withValues(alpha: 0.24 + lift * 0.08 + _flash.x * 0.10),
                                accent.withValues(alpha: 0.34),
                                0.35,
                              )!,
                              Color.lerp(
                                Colors.white.withValues(alpha: 0.11),
                                accent.withValues(alpha: 0.18),
                                0.30,
                              )!,
                            ],
                          ),
                          border: Border.all(
                            color: Colors.white.withValues(alpha: 0.34 + lift * 0.24),
                            width: 0.9 + lift * 0.3,
                          ),
                          boxShadow: [
                            BoxShadow(
                              color: Colors.black.withValues(alpha: 0.26 + lift * 0.14),
                              blurRadius: 10 + lift * 10,
                              offset: Offset(0, 3 + lift * 3),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),

                  // Option labels
                  Positioned.fill(
                    child: Padding(
                      padding: const EdgeInsets.all(pad),
                      child: Row(
                        children: List.generate(count, (i) {
                          final opt = widget.options[i];
                          final active = (_dragIndex?.round() ?? _selectedIndex) == i;
                          return Expanded(
                            child: GestureDetector(
                              behavior: HitTestBehavior.opaque,
                              onTap: () {
                                if (opt.value != widget.value) {
                                  HapticFeedback.selectionClick();
                                  _flash.x = 0.85;
                                  _wake();
                                  widget.onChanged(opt.value);
                                }
                              },
                              child: Center(
                                child: Padding(
                                  padding: const EdgeInsets.symmetric(horizontal: 6),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      if (opt.icon != null) ...[
                                        Icon(
                                          opt.icon,
                                          size: 14,
                                          color: active ? Colors.white : Colors.white54,
                                        ),
                                        const SizedBox(width: 4),
                                      ],
                                      Flexible(
                                        child: Text(
                                          opt.label,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: TextStyle(
                                            color: active
                                                ? Colors.white
                                                : Colors.white.withValues(alpha: 0.56),
                                            fontSize: 12.3,
                                            fontWeight: active ? FontWeight.w700 : FontWeight.w500,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            ),
                          );
                        }),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          );
        },
      );
    }

    if (widget.expand) return buildTrack(null);

    // Compute natural snug width based on longest label
    final maxChars = widget.options.fold<int>(
      0,
      (m, o) => math.max(m, o.label.length + (o.icon != null ? 2 : 0)),
    );
    final slotEstimate = (maxChars * 11.8 + 24.0).clamp(58.0, 148.0);
    return buildTrack(slotEstimate * count + 6.0);
  }
}

// ============================================================================
// 7. GlassSwitch (Morphing Resting Frosted Pill -> 1.55x Clear Refracting Lens)
// ============================================================================

/// Liquid Glass toggle switch modeled directly after `/docs/switch`:
/// - Track ratio `137:60` with `81:51` frosted white pill thumb at rest
/// - On press, drag, or during travel across the track, the knob swells into a
///   1.55x crystal-clear refracting optical lens magnifying the colored track beneath!
/// - Supports tap, drag scrubbing, and flick velocity!
class GlassSwitch extends StatefulWidget {
  const GlassSwitch({
    super.key,
    required this.value,
    required this.onChanged,
    this.accent,
    this.height = 28.0,
    this.enabled = true,
  });

  final bool value;
  final ValueChanged<bool> onChanged;
  final Color? accent;
  final double height;
  final bool enabled;

  @override
  State<GlassSwitch> createState() => _GlassSwitchState();
}

class _GlassSwitchState extends State<GlassSwitch> with SingleTickerProviderStateMixin {
  late final Ticker _ticker;
  Duration _lastTick = Duration.zero;

  final GlassSpringState _pos = GlassSpringState(0.0);
  final GlassSpringState _press = GlassSpringState(0.0);

  bool _pressed = false;
  double? _dragPos;
  double _dragStartX = 0.0;
  double _dragStartPos = 0.0;
  bool _dragMoved = false;

  // Exact proportions from Switch.tsx (TRACK 137x60, KNOB 81x51)
  double get _unit => widget.height / 60.0;
  double get _trackW => 137.0 * _unit;
  double get _knobW => 81.0 * _unit;
  double get _knobH => 51.0 * _unit;
  double get _pad => (60.0 - 51.0) / 2.0 * _unit;
  double get _travel => _trackW - _knobW - _pad * 2.0;

  @override
  void initState() {
    super.initState();
    _pos.snap(widget.value ? 1.0 : 0.0);
    _ticker = createTicker(_onTick);
  }

  @override
  void didUpdateWidget(covariant GlassSwitch oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.value != widget.value) {
      _wake();
    }
  }

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }

  void _wake() {
    if (!_ticker.isActive) {
      _lastTick = Duration.zero;
      _ticker.start();
    }
  }

  void _onTick(Duration elapsed) {
    final dt = _lastTick == Duration.zero
        ? 1.0 / 60.0
        : (elapsed - _lastTick).inMicroseconds / 1e6;
    _lastTick = elapsed;

    final target = _dragPos ?? (widget.value ? 1.0 : 0.0);
    final travelling = _dragPos == null && (_pos.x - target).abs() > 0.08;
    final posSpec = _dragPos != null
        ? const GlassSpringSpec(omega: 40.0, zeta: 1.0)
        : const GlassSpringSpec(omega: 15.0, zeta: 0.70);

    final m1 = stepGlassSpring(_pos, target, posSpec, dt);
    final m2 = stepGlassSpring(
      _press,
      (_pressed || travelling) ? 1.0 : 0.0,
      LiquidGlassSprings.press,
      dt,
    );

    if (mounted) setState(() {});
    if (!(m1 || m2)) {
      _ticker.stop();
    }
  }

  @override
  Widget build(BuildContext context) {
    final activeTheme = LiquidGlassThemeScope.of(context);
    final accent = widget.accent ?? const Color(0xFF3291FF);
    final pos = _pos.x.clamp(0.0, 1.0);
    final metrics = PressedLensMetrics.compute(
      press: _press.x,
      restW: _knobW,
      restH: _knobH,
      lensW: _knobW * 1.48,
      lensH: _knobH * 1.48,
      frostAtRest: 1.0,
    );

    final centerX = _pad + _knobW / 2.0 + pos * _travel;
    final centerY = widget.height / 2.0;

    return MouseRegion(
      cursor: widget.enabled ? SystemMouseCursors.click : SystemMouseCursors.basic,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: widget.enabled
            ? () {
                HapticFeedback.selectionClick();
                widget.onChanged(!widget.value);
              }
            : null,
        onHorizontalDragDown: widget.enabled
            ? (d) {
                _pressed = true;
                _dragStartX = d.localPosition.dx;
                _dragStartPos = widget.value ? 1.0 : 0.0;
                _dragMoved = false;
                _wake();
              }
            : null,
        onHorizontalDragUpdate: widget.enabled
            ? (d) {
                final dx = d.localPosition.dx - _dragStartX;
                if (dx.abs() > 3.0) _dragMoved = true;
                if (_dragMoved) {
                  _dragPos = (_dragStartPos + dx / math.max(1.0, _travel)).clamp(0.0, 1.0);
                  _wake();
                }
              }
            : null,
        onHorizontalDragEnd: (d) {
          final vx = d.primaryVelocity ?? 0.0;
          final next = !_dragMoved
              ? !widget.value
              : vx.abs() > 140
                  ? vx > 0
                  : (_dragPos ?? pos) > 0.5;
          _pressed = false;
          _dragPos = null;
          _wake();
          if (next != widget.value) {
            HapticFeedback.selectionClick();
            widget.onChanged(next);
          }
        },
        onHorizontalDragCancel: () {
          _pressed = false;
          _dragPos = null;
          _wake();
        },
        child: Opacity(
          opacity: widget.enabled ? 1.0 : 0.45,
          child: SizedBox(
            width: _trackW,
            height: widget.height,
            child: Stack(
              clipBehavior: Clip.none,
              children: [
                // Track pill
                Positioned.fill(
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(widget.height / 2),
                      color: Color.lerp(
                        Colors.white.withValues(alpha: 0.14),
                        accent.withValues(alpha: 0.88),
                        pos,
                      ),
                      border: Border.all(
                        color: Color.lerp(
                          activeTheme.rimTint.withValues(alpha: 0.18),
                          accent.withValues(alpha: 0.92),
                          pos,
                        )!,
                        width: 0.8,
                      ),
                    ),
                  ),
                ),

                // Morphing frosted white pill -> enlarged crystal-clear refracting optical lens!
                Positioned(
                  left: centerX - metrics.width / 2.0,
                  top: centerY - metrics.height / 2.0,
                  width: metrics.width,
                  height: metrics.height,
                  child: IgnorePointer(
                    child: _PressedCrystalLens(
                      metrics: metrics,
                      accent: accent,
                      trackFillRatio: pos,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Paints the morphing frosted-pill ↔ crystal-clear-refracting-lens thumb for Switch & Slider.
class _LensKnobPainter extends CustomPainter {
  _LensKnobPainter({
    required this.metrics,
    required this.accent,
    required this.trackFillRatio,
  });

  final PressedLensMetrics metrics;
  final Color accent;
  final double trackFillRatio;

  @override
  void paint(Canvas canvas, Size size) {
    final rect = Offset.zero & size;
    final rrect = RRect.fromRectAndRadius(rect, Radius.circular(size.height / 2));

    // Elevated soft drop shadow (grows when lens clears & lifts)
    canvas.drawRRect(
      rrect.shift(Offset(0, 2.0 + metrics.clear * 5.0)),
      Paint()
        ..color = Colors.black.withValues(alpha: 0.24 + metrics.clear * 0.20)
        ..maskFilter = MaskFilter.blur(BlurStyle.normal, 4.0 + metrics.clear * 9.0),
    );

    // Base fill: crisp frosted white pill at rest -> crystal clear refracting glass when pressed
    if (metrics.frost > 0.01) {
      canvas.drawRRect(
        rrect,
        Paint()
          ..shader = RadialGradient(
            center: const Alignment(0, -0.3),
            radius: 1.1,
            colors: [
              Colors.white.withValues(alpha: metrics.frost),
              const Color(0xFFE6E9F0).withValues(alpha: metrics.frost),
            ],
          ).createShader(rect),
      );
    }

    if (metrics.clear > 0.01) {
      // Clear optical lens interior: subtle tinted refraction + prismatic chromatic rim
      canvas.save();
      canvas.clipRRect(rrect);

      // Magnified refracted glow of the colored track inside the lens
      canvas.drawRect(
        rect,
        Paint()
          ..shader = LinearGradient(
            begin: Alignment.centerLeft,
            end: Alignment.centerRight,
            colors: [
              accent.withValues(alpha: 0.28 * metrics.clear * (0.3 + 0.7 * trackFillRatio)),
              Colors.white.withValues(alpha: 0.14 * metrics.clear),
              accent.withValues(alpha: 0.10 * metrics.clear),
            ],
          ).createShader(rect),
      );

      // Top curved reflection sheen inside lens
      canvas.drawRect(
        Rect.fromLTWH(0, 0, size.width, size.height * 0.5),
        Paint()
          ..shader = LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [
              Colors.white.withValues(alpha: 0.44 * metrics.clear),
              Colors.transparent,
            ],
          ).createShader(Rect.fromLTWH(0, 0, size.width, size.height * 0.5)),
      );

      // Subtle chromatic edge dispersion tint (cyan left / warm amber bottom-right)
      canvas.drawRRect(
        rrect.deflate(1.4),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2.0
          ..shader = LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [
              const Color(0xFF7DD3FC).withValues(alpha: 0.36 * metrics.clear),
              Colors.transparent,
              const Color(0xFFFFD8B0).withValues(alpha: 0.34 * metrics.clear),
            ],
          ).createShader(rect),
      );

      canvas.restore();
    }

    // Crisp specular Fresnel rim stroke
    canvas.drawRRect(
      rrect.deflate(0.5),
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.0 + metrics.clear * 0.5
        ..shader = LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [
            Colors.white.withValues(alpha: 0.65 + metrics.clear * 0.30),
            Colors.white.withValues(alpha: 0.18 + metrics.clear * 0.12),
            Colors.white.withValues(alpha: 0.48 + metrics.clear * 0.25),
          ],
        ).createShader(rect),
    );
  }

  @override
  bool shouldRepaint(covariant _LensKnobPainter oldDelegate) =>
      oldDelegate.metrics.width != metrics.width ||
      oldDelegate.metrics.clear != metrics.clear ||
      oldDelegate.accent != accent ||
      oldDelegate.trackFillRatio != trackFillRatio;
}

// ============================================================================
// 8. GlassSlider (from controls/RangeSlider.tsx)
// ============================================================================

/// Liquid Glass Range Slider modeled after `/docs/slider`:
/// - Smooth pill track with colored fill
/// - Resting pill thumb swells into a crystal-clear optical refracting lens while dragged,
///   with velocity-driven squash & stretch!
class GlassSlider extends StatefulWidget {
  const GlassSlider({
    super.key,
    required this.value,
    required this.onChanged,
    this.min = 0.0,
    this.max = 1.0,
    this.accent,
    this.trackHeight = 5.0,
    this.height = 28.0,
  });

  final double value;
  final ValueChanged<double> onChanged;
  final double min;
  final double max;
  final Color? accent;
  final double trackHeight;
  final double height;

  @override
  State<GlassSlider> createState() => _GlassSliderState();
}

class _GlassSliderState extends State<GlassSlider> with SingleTickerProviderStateMixin {
  late final Ticker _ticker;
  Duration _lastTick = Duration.zero;

  final GlassSpringState _val = GlassSpringState(0.0);
  final GlassSpringState _press = GlassSpringState(0.0);
  double _stretch = 0.0;
  bool _pressed = false;

  double get _fraction => widget.max > widget.min
      ? ((widget.value - widget.min) / (widget.max - widget.min)).clamp(0.0, 1.0)
      : 0.0;

  @override
  void initState() {
    super.initState();
    _val.snap(_fraction);
    _ticker = createTicker(_onTick);
  }

  @override
  void didUpdateWidget(covariant GlassSlider oldWidget) {
    super.didUpdateWidget(oldWidget);
    if ((oldWidget.value - widget.value).abs() > 1e-4) {
      _wake();
    }
  }

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }

  void _wake() {
    if (!_ticker.isActive) {
      _lastTick = Duration.zero;
      _ticker.start();
    }
  }

  void _onTick(Duration elapsed) {
    final dt = _lastTick == Duration.zero
        ? 1.0 / 60.0
        : (elapsed - _lastTick).inMicroseconds / 1e6;
    _lastTick = elapsed;

    final m1 = stepGlassSpring(_val, _fraction, const GlassSpringSpec(omega: 28.0, zeta: 1.0), dt);
    final m2 = stepGlassSpring(_press, _pressed ? 1.0 : 0.0, LiquidGlassSprings.press, dt);
    final targetStretch = (_val.v * 0.028).clamp(-0.08, 0.08);
    _stretch += (targetStretch - _stretch) * math.min(1.0, dt * 18.0);

    if (mounted) setState(() {});
    if (!(m1 || m2 || _stretch.abs() > 1e-3)) {
      _stretch = 0.0;
      _ticker.stop();
    }
  }

  @override
  Widget build(BuildContext context) {
    final accent = widget.accent ?? Colors.white;
    final restW = widget.trackHeight * 3.2;
    final restH = widget.trackHeight * 2.1;

    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth.isFinite ? constraints.maxWidth : 100.0;
        final f = _val.x.clamp(0.0, 1.0);
        final metrics = PressedLensMetrics.compute(
          press: _press.x,
          restW: restW,
          restH: restH,
          lensW: restW * 1.58,
          lensH: restH * 1.55,
          frostAtRest: 1.0,
        );
        final drawW = metrics.width * (1.0 + _stretch.abs());
        final drawH = metrics.height * (1.0 - _stretch.abs() * 0.45);
        final inset = restW * 0.5 * (1.0 - 0.35 * _press.x.clamp(0.0, 1.0));
        final thumbCx = (f * width).clamp(inset, math.max(inset, width - inset));

        void emitAt(double dx) {
          if (width <= 0) return;
          final nextF = (dx / width).clamp(0.0, 1.0);
          widget.onChanged(widget.min + nextF * (widget.max - widget.min));
        }

        return MouseRegion(
          cursor: SystemMouseCursors.grab,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTapDown: (d) {
              _pressed = true;
              emitAt(d.localPosition.dx);
              _wake();
            },
            onTapUp: (_) {
              _pressed = false;
              _wake();
            },
            onTapCancel: () {
              _pressed = false;
              _wake();
            },
            onHorizontalDragDown: (d) {
              _pressed = true;
              emitAt(d.localPosition.dx);
              _wake();
            },
            onHorizontalDragUpdate: (d) => emitAt(d.localPosition.dx),
            onHorizontalDragEnd: (_) {
              _pressed = false;
              _wake();
            },
            onHorizontalDragCancel: () {
              _pressed = false;
              _wake();
            },
            child: SizedBox(
              width: width,
              height: widget.height,
              child: Stack(
                clipBehavior: Clip.none,
                alignment: Alignment.centerLeft,
                children: [
                  // Track background
                  Container(
                    width: width,
                    height: widget.trackHeight,
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(widget.trackHeight / 2),
                      color: Colors.white.withValues(alpha: 0.16),
                    ),
                  ),
                  // Active progress fill
                  Container(
                    width: math.max(widget.trackHeight, f * width),
                    height: widget.trackHeight,
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(widget.trackHeight / 2),
                      color: accent,
                    ),
                  ),
                  // Morphing liquid glass lens thumb
                  Positioned(
                    left: thumbCx - drawW / 2.0,
                    top: widget.height / 2.0 - drawH / 2.0,
                    width: drawW,
                    height: drawH,
                    child: IgnorePointer(
                      child: _PressedCrystalLens(
                        metrics: metrics,
                        accent: accent,
                        trackFillRatio: f,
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
  }
}

// ============================================================================
// 9. GlassCard, GlassInput, GlassBadge, GlassDialogFrame & showLiquidGlassToast
// ============================================================================

/// Squircle Liquid Glass content card (`/docs/card`).
class GlassCard extends StatelessWidget {
  const GlassCard({
    super.key,
    required this.child,
    this.padding = const EdgeInsets.all(18),
    this.borderRadius = const BorderRadius.all(Radius.circular(24)),
    this.style = GlassSurfaceStyle.hybrid,
    this.tintColor,
    this.opacity = 0.34,
    this.borderOpacity = 0.26,
    this.enableBlur = false,
    this.showShadow = true,
    this.lowPower = false,
    this.interactivePointerLight = false,
  });

  final Widget child;
  final EdgeInsetsGeometry padding;
  final BorderRadius borderRadius;
  final GlassSurfaceStyle style;
  final Color? tintColor;
  final double opacity;
  final double borderOpacity;
  final bool enableBlur;
  final bool showShadow;
  final bool lowPower;
  final bool interactivePointerLight;

  @override
  Widget build(BuildContext context) {
    final activeTheme = LiquidGlassThemeScope.of(context);
    return LiquidGlassSurface(
      borderRadius: borderRadius,
      style: style,
      blur: enableBlur ? 24 : 0,
      enableBlur: enableBlur,
      useShader: enableBlur,
      showShadow: showShadow,
      tint: tintColor ?? activeTheme.glassTint,
      opacity: opacity,
      borderOpacity: borderOpacity,
      padding: padding,
      lowPower: lowPower,
      squircle: true,
      interactivePointerLight: interactivePointerLight,
      child: child,
    );
  }
}

/// Recessed Liquid Glass text input (`/docs/input`) with animated optical focus rim.
class GlassInput extends StatefulWidget {
  const GlassInput({
    super.key,
    required this.controller,
    this.focusNode,
    this.hintText,
    this.labelText,
    this.prefixIcon,
    this.suffix,
    this.obscureText = false,
    this.monospace = false,
    this.maxLines = 1,
    this.autofocus = false,
    this.textInputAction,
    this.onSubmitted,
    this.onChanged,
    this.accent,
    this.borderRadius = 16.0,
  });

  final TextEditingController controller;
  final FocusNode? focusNode;
  final String? hintText;
  final String? labelText;
  final IconData? prefixIcon;
  final Widget? suffix;
  final bool obscureText;
  final bool monospace;
  final int maxLines;
  final bool autofocus;
  final TextInputAction? textInputAction;
  final ValueChanged<String>? onSubmitted;
  final ValueChanged<String>? onChanged;
  final Color? accent;
  final double borderRadius;

  @override
  State<GlassInput> createState() => _GlassInputState();
}

class _GlassInputState extends State<GlassInput> {
  FocusNode? _ownedFocus;
  bool _focused = false;

  FocusNode get _effectiveFocus => widget.focusNode ?? (_ownedFocus ??= FocusNode());

  @override
  void initState() {
    super.initState();
    _effectiveFocus.addListener(_onFocusChange);
    _focused = _effectiveFocus.hasFocus;
  }

  @override
  void dispose() {
    _effectiveFocus.removeListener(_onFocusChange);
    _ownedFocus?.dispose();
    super.dispose();
  }

  void _onFocusChange() {
    if (mounted && _focused != _effectiveFocus.hasFocus) {
      setState(() => _focused = _effectiveFocus.hasFocus);
    }
  }

  @override
  Widget build(BuildContext context) {
    final activeTheme = LiquidGlassThemeScope.of(context);
    final accent = widget.accent ?? const Color(0xFFFA2D48);
    final radius = BorderRadius.circular(widget.borderRadius);

    return AnimatedContainer(
      duration: const Duration(milliseconds: 200),
      decoration: BoxDecoration(
        borderRadius: radius,
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [
            Colors.white.withValues(alpha: _focused ? 0.11 : 0.065),
            Colors.white.withValues(alpha: _focused ? 0.055 : 0.032),
          ],
        ),
        border: Border.all(
          color: _focused
              ? accent.withValues(alpha: 0.78)
              : activeTheme.rimTint.withValues(alpha: 0.16),
          width: _focused ? 1.2 : 0.8,
        ),
        boxShadow: _focused
            ? [
                BoxShadow(
                  color: accent.withValues(alpha: 0.18),
                  blurRadius: 16,
                  offset: const Offset(0, 4),
                ),
              ]
            : null,
      ),
      child: TextField(
        controller: widget.controller,
        focusNode: _effectiveFocus,
        obscureText: widget.obscureText,
        maxLines: widget.maxLines,
        autofocus: widget.autofocus,
        textInputAction: widget.textInputAction,
        onSubmitted: widget.onSubmitted,
        onChanged: widget.onChanged,
        style: TextStyle(
          color: Colors.white,
          fontSize: widget.monospace ? 13.4 : 14.0,
          fontFamily: widget.monospace ? 'monospace' : null,
        ),
        decoration: InputDecoration(
          labelText: widget.labelText,
          labelStyle: TextStyle(color: Colors.white.withValues(alpha: 0.56), fontSize: 12.5),
          hintText: widget.hintText,
          hintStyle: TextStyle(color: Colors.white.withValues(alpha: 0.34), fontSize: 13.5),
          prefixIcon: widget.prefixIcon != null
              ? Icon(
                  widget.prefixIcon,
                  size: 19,
                  color: _focused ? accent : Colors.white.withValues(alpha: 0.58),
                )
              : null,
          suffixIcon: widget.suffix,
          border: InputBorder.none,
          contentPadding: EdgeInsets.symmetric(
            horizontal: widget.prefixIcon != null ? 4 : 14,
            vertical: widget.maxLines > 1 ? 12 : 13,
          ),
        ),
      ),
    );
  }
}

/// Crystal tinted Liquid Glass capsule badge (`/docs/badge`).
class GlassBadge extends StatelessWidget {
  const GlassBadge({
    super.key,
    required this.label,
    this.icon,
    this.color,
    this.textColor,
    this.compact = false,
  });

  final String label;
  final IconData? icon;
  final Color? color;
  final Color? textColor;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final activeTheme = LiquidGlassThemeScope.of(context);
    final base = color ?? activeTheme.rimTint;
    final hasCustomColor = color != null;
    final fg = textColor ??
        (hasCustomColor ? Colors.white : Colors.white.withValues(alpha: 0.88));

    return Container(
      padding: EdgeInsets.symmetric(
        horizontal: compact ? 7 : 10,
        vertical: compact ? 2.5 : 4.5,
      ),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(999),
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: hasCustomColor
              ? [
                  base.withValues(alpha: 0.42),
                  base.withValues(alpha: 0.20),
                ]
              : [
                  Colors.white.withValues(alpha: 0.16),
                  Colors.white.withValues(alpha: 0.07),
                ],
        ),
        border: Border.all(
          color: hasCustomColor
              ? base.withValues(alpha: 0.62)
              : activeTheme.rimTint.withValues(alpha: 0.24),
          width: 0.75,
        ),
        boxShadow: hasCustomColor
            ? [
                BoxShadow(
                  color: base.withValues(alpha: 0.22),
                  blurRadius: 8,
                  offset: const Offset(0, 2),
                ),
              ]
            : null,
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[
            Icon(icon, size: compact ? 11 : 13, color: fg),
            const SizedBox(width: 4.5),
          ],
          Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              color: fg,
              fontSize: compact ? 10.0 : 11.2,
              fontWeight: FontWeight.w700,
              letterSpacing: 0.2,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
        ],
      ),
    );
  }
}

/// Spring-rising Liquid Glass Modal Dialog frame (`/docs/dialog`).
class GlassDialogFrame extends StatefulWidget {
  const GlassDialogFrame({
    super.key,
    required this.child,
    this.maxWidth = 440,
    this.padding = const EdgeInsets.all(22),
    this.lowPower = false,
  });

  final Widget child;
  final double maxWidth;
  final EdgeInsetsGeometry padding;
  final bool lowPower;

  @override
  State<GlassDialogFrame> createState() => _GlassDialogFrameState();
}

class _GlassDialogFrameState extends State<GlassDialogFrame>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 340),
    )..forward();
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final curve = CurvedAnimation(
      parent: _ctrl,
      curve: const Cubic(0.22, 1.15, 0.36, 1.0),
    );
    return Dialog(
      backgroundColor: Colors.transparent,
      elevation: 0,
      insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
      child: AnimatedBuilder(
        animation: curve,
        builder: (_, child) => Opacity(
          opacity: _ctrl.value.clamp(0.0, 1.0),
          child: Transform.scale(
            scale: 0.88 + 0.12 * curve.value,
            child: child,
          ),
        ),
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: widget.maxWidth),
          child: LiquidGlassSurface(
            borderRadius: BorderRadius.circular(28),
            style: GlassSurfaceStyle.hybrid,
            blur: 32,
            opacity: 0.82,
            borderOpacity: 0.34,
            lowPower: widget.lowPower,
            padding: widget.padding,
            child: widget.child,
          ),
        ),
      ),
    );
  }
}

// ============================================================================
// 10. Floating Liquid Glass Toast Overlay (`/docs/toast`)
// ============================================================================

OverlayEntry? _activeGlassToastEntry;
Timer? _activeGlassToastTimer;

/// Displays a floating Liquid Glass toast capsule with spring-pop entrance & blur-fade exit
/// (`/docs/toast`). Automatically supersedes any existing toast so notifications never queue.
void showLiquidGlassToast(
  BuildContext context,
  String message, {
  IconData icon = Icons.check_circle_rounded,
  Color? accent,
  Duration duration = const Duration(milliseconds: 2100),
}) {
  final overlay = Overlay.maybeOf(context, rootOverlay: true);
  if (overlay == null) {
    final messenger = ScaffoldMessenger.maybeOf(context);
    messenger
      ?..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message), duration: duration));
    return;
  }

  _activeGlassToastTimer?.cancel();
  _activeGlassToastEntry?.remove();
  _activeGlassToastEntry = null;

  final isDesktop = !kIsWeb && (Platform.isMacOS || Platform.isWindows || Platform.isLinux);
  final resolvedAccent = accent ?? const Color(0xFF4ADE80);

  late final OverlayEntry entry;
  entry = OverlayEntry(
    builder: (ctx) => _FloatingLiquidToastWidget(
      message: message,
      icon: icon,
      accent: resolvedAccent,
      topAligned: isDesktop,
      duration: duration,
      onDismissed: () {
        if (_activeGlassToastEntry == entry) {
          _activeGlassToastEntry = null;
        }
        if (entry.mounted) entry.remove();
      },
    ),
  );

  _activeGlassToastEntry = entry;
  overlay.insert(entry);
}

class _FloatingLiquidToastWidget extends StatefulWidget {
  const _FloatingLiquidToastWidget({
    required this.message,
    required this.icon,
    required this.accent,
    required this.topAligned,
    required this.duration,
    required this.onDismissed,
  });

  final String message;
  final IconData icon;
  final Color accent;
  final bool topAligned;
  final Duration duration;
  final VoidCallback onDismissed;

  @override
  State<_FloatingLiquidToastWidget> createState() => _FloatingLiquidToastWidgetState();
}

class _FloatingLiquidToastWidgetState extends State<_FloatingLiquidToastWidget>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;
  Timer? _hideTimer;
  bool _leaving = false;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 340),
      reverseDuration: const Duration(milliseconds: 180),
    )..forward();

    _hideTimer = Timer(widget.duration, _dismiss);
  }

  void _dismiss() {
    if (_leaving || !mounted) return;
    _leaving = true;
    _hideTimer?.cancel();
    _ctrl.reverse().whenComplete(() {
      if (mounted) widget.onDismissed();
    });
  }

  @override
  void dispose() {
    _hideTimer?.cancel();
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final pad = MediaQuery.paddingOf(context);
    return Positioned(
      left: 16,
      right: 16,
      top: widget.topAligned ? pad.top + 18 : null,
      bottom: widget.topAligned ? null : pad.bottom + 84,
      child: IgnorePointer(
        ignoring: false,
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: GestureDetector(
              onTap: _dismiss,
              child: AnimatedBuilder(
                animation: _ctrl,
                builder: (_, child) {
                  final t = _ctrl.value.clamp(0.0, 1.0);
                  final scale = _leaving
                      ? 1.0 + (1.0 - t) * 0.04
                      : 0.84 + 0.16 * const Cubic(0.22, 1.15, 0.36, 1.0).transform(t);
                  return Opacity(
                    opacity: t,
                    child: Transform.scale(scale: scale, child: child),
                  );
                },
                child: Material(
                  color: Colors.transparent,
                  child: LiquidGlassSurface(
                    borderRadius: BorderRadius.circular(22),
                    style: GlassSurfaceStyle.hybrid,
                    blur: 24,
                    opacity: 0.78,
                    borderOpacity: 0.34,
                    squircle: false,
                    padding: const EdgeInsets.symmetric(horizontal: 15, vertical: 11),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Container(
                          width: 24,
                          height: 24,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            color: widget.accent.withValues(alpha: 0.22),
                            border: Border.all(
                              color: widget.accent.withValues(alpha: 0.45),
                              width: 0.7,
                            ),
                          ),
                          child: Icon(widget.icon, size: 14, color: widget.accent),
                        ),
                        const SizedBox(width: 10),
                        Flexible(
                          child: Text(
                            widget.message,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 13.0,
                              fontWeight: FontWeight.w600,
                              height: 1.3,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

// ============================================================================
// 11. GlassSearchBar (Unified Liquid Glass Search Pill + Budding Platform Droplets)
// ============================================================================

class GlassSearchPlatformItem {
  const GlassSearchPlatformItem({
    required this.id,
    required this.name,
    required this.shortLabel,
    required this.color,
    required this.audioLabel,
  });

  final String id;
  final String name;
  final String shortLabel;
  final Color color;
  final String audioLabel;
}

/// Liquid Glass Search Field modeled after `/docs/search`:
/// - Unified 46px refracting glass pill with inline platform selector
/// - Optional **budding glass platform droplets** that sprout smoothly off the right end
///   with gooey spring timing (`BUD` physics) when tapped or idle, and melt back in while typing!
class GlassSearchBar extends StatefulWidget {
  const GlassSearchBar({
    super.key,
    required this.controller,
    required this.platforms,
    required this.selectedPlatformId,
    required this.onPlatformChanged,
    required this.onSubmit,
    required this.onClear,
    required this.accent,
    this.focusNode,
    this.wide = false,
    this.lowPower = false,
  });

  final TextEditingController controller;
  final List<GlassSearchPlatformItem> platforms;
  final String selectedPlatformId;
  final ValueChanged<String> onPlatformChanged;
  final VoidCallback onSubmit;
  final VoidCallback onClear;
  final Color accent;
  final FocusNode? focusNode;
  final bool wide;
  final bool lowPower;

  @override
  State<GlassSearchBar> createState() => _GlassSearchBarState();
}

class _GlassSearchBarState extends State<GlassSearchBar> {
  bool _dropletsExpanded = false;
  bool _focused = false;
  FocusNode? _ownedFocus;

  FocusNode get _effectiveFocus => widget.focusNode ?? (_ownedFocus ??= FocusNode());

  @override
  void initState() {
    super.initState();
    _effectiveFocus.addListener(_onFocusChange);
    widget.controller.addListener(_onTextChange);
  }

  @override
  void dispose() {
    _effectiveFocus.removeListener(_onFocusChange);
    widget.controller.removeListener(_onTextChange);
    _ownedFocus?.dispose();
    super.dispose();
  }

  void _onFocusChange() {
    if (!mounted) return;
    setState(() {
      _focused = _effectiveFocus.hasFocus;
      if (!_focused && widget.controller.text.isNotEmpty) {
        _dropletsExpanded = false;
      }
    });
  }

  void _onTextChange() {
    if (!mounted) return;
    if (widget.controller.text.isNotEmpty && _dropletsExpanded) {
      setState(() => _dropletsExpanded = false);
    } else {
      setState(() {});
    }
  }

  @override
  Widget build(BuildContext context) {
    final active = widget.platforms.firstWhere(
      (p) => p.id == widget.selectedPlatformId,
      orElse: () => widget.platforms.first,
    );
    final barHeight = widget.wide ? 48.0 : 44.0;
    final hasText = widget.controller.text.isNotEmpty;
    // Show budding droplets row when wide & user toggles or taps platform pill (up to 4 budding droplets!)
    final quickDroplets = widget.platforms.take(4).toList(growable: false);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Expanded(
              child: LiquidGlassSurface(
                borderRadius: BorderRadius.circular(barHeight / 2),
                style: GlassSurfaceStyle.hybrid,
                blur: 24,
                opacity: _focused ? 0.42 : 0.34,
                borderOpacity: _focused ? 0.42 : 0.26,
                customRimColor: _focused ? widget.accent : null,
                enableBlur: widget.wide,
                showShadow: widget.wide,
                lowPower: widget.lowPower,
                squircle: false,
                child: SizedBox(
                  height: barHeight,
                  child: Row(
                    children: [
                      // Platform selector trigger (opens Liquid Glass menu or buds droplets)
                      PopupMenuButton<String>(
                        tooltip: '切换搜索音乐平台',
                        color: const Color(0xF2151724),
                        elevation: 18,
                        surfaceTintColor: Colors.transparent,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(18),
                          side: BorderSide(color: Colors.white.withValues(alpha: 0.16), width: 0.9),
                        ),
                        offset: Offset(0, barHeight + 4),
                        initialValue: widget.selectedPlatformId,
                        onSelected: (id) {
                          HapticFeedback.selectionClick();
                          widget.onPlatformChanged(id);
                        },
                        itemBuilder: (_) => widget.platforms.map((p) {
                          final selected = p.id == widget.selectedPlatformId;
                          return PopupMenuItem<String>(
                            value: p.id,
                            height: 40,
                            child: Row(
                              children: [
                                Container(
                                  width: 8,
                                  height: 8,
                                  decoration: BoxDecoration(
                                    shape: BoxShape.circle,
                                    color: p.color,
                                    boxShadow: [
                                      BoxShadow(color: p.color.withValues(alpha: 0.6), blurRadius: 6),
                                    ],
                                  ),
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Text(
                                    p.name,
                                    style: TextStyle(
                                      color: selected ? Colors.white : Colors.white70,
                                      fontSize: 13,
                                      fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 10),
                                Text(
                                  p.audioLabel,
                                  style: TextStyle(
                                    color: p.audioLabel == '直连'
                                        ? const Color(0xFF4ADE80).withValues(alpha: 0.88)
                                        : Colors.white38,
                                    fontSize: 10.5,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                                if (selected) ...[
                                  const SizedBox(width: 6),
                                  Icon(Icons.check_rounded, size: 15, color: widget.accent),
                                ],
                              ],
                            ),
                          );
                        }).toList(),
                        child: Padding(
                          padding: const EdgeInsets.only(left: 14, right: 8, top: 6, bottom: 6),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Container(
                                width: 8,
                                height: 8,
                                decoration: BoxDecoration(
                                  shape: BoxShape.circle,
                                  color: active.color,
                                  boxShadow: [
                                    BoxShadow(
                                      color: active.color.withValues(alpha: 0.55),
                                      blurRadius: 6,
                                    ),
                                  ],
                                ),
                              ),
                              const SizedBox(width: 7),
                              Text(
                                widget.wide ? active.name : active.shortLabel,
                                style: const TextStyle(
                                  color: Colors.white,
                                  fontSize: 12.6,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                              Icon(
                                Icons.keyboard_arrow_down_rounded,
                                size: 15,
                                color: Colors.white.withValues(alpha: 0.6),
                              ),
                            ],
                          ),
                        ),
                      ),

                      Container(
                        width: 0.8,
                        height: 18,
                        color: Colors.white.withValues(alpha: 0.14),
                      ),

                      Expanded(
                        child: TextField(
                          controller: widget.controller,
                          focusNode: _effectiveFocus,
                          textInputAction: TextInputAction.search,
                          onSubmitted: (_) => widget.onSubmit(),
                          style: const TextStyle(color: Colors.white, fontSize: 14),
                          decoration: InputDecoration(
                            hintText: '搜索歌曲、歌手或歌单',
                            hintStyle: TextStyle(
                              color: Colors.white.withValues(alpha: 0.38),
                              fontSize: 13.6,
                            ),
                            border: InputBorder.none,
                            isDense: true,
                            contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                          ),
                        ),
                      ),

                      if (hasText)
                        IconButton(
                          visualDensity: VisualDensity.compact,
                          padding: EdgeInsets.zero,
                          constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                          icon: const Icon(Icons.close_rounded, size: 16, color: Colors.white60),
                          onPressed: widget.onClear,
                        ),

                      // Toggle budding platform droplets on desktop/wide viewports
                      if (widget.wide && !hasText && quickDroplets.length > 1)
                        Tooltip(
                          message: _dropletsExpanded ? '收起平台水滴快切' : '展开平台液态水滴快切',
                          child: IconButton(
                            visualDensity: VisualDensity.compact,
                            padding: EdgeInsets.zero,
                            constraints: const BoxConstraints(minWidth: 34, minHeight: 34),
                            icon: AnimatedRotation(
                              turns: _dropletsExpanded ? 0.125 : 0.0,
                              duration: const Duration(milliseconds: 220),
                              child: Icon(
                                Icons.bubble_chart_rounded,
                                size: 18,
                                color: _dropletsExpanded ? widget.accent : Colors.white54,
                              ),
                            ),
                            onPressed: () {
                              HapticFeedback.selectionClick();
                              setState(() => _dropletsExpanded = !_dropletsExpanded);
                            },
                          ),
                        ),

                      if (widget.wide)
                        Padding(
                          padding: const EdgeInsets.only(right: 5),
                          child: GlassButton(
                            label: '搜索',
                            style: GlassSurfaceStyle.tinted,
                            tintColor: Colors.white,
                            foregroundColor: const Color(0xFF0B0C12),
                            size: GlassButtonSize.sm,
                            onTap: widget.onSubmit,
                          ),
                        )
                      else
                        IconButton(
                          visualDensity: VisualDensity.compact,
                          padding: const EdgeInsets.only(right: 6),
                          constraints: const BoxConstraints(minWidth: 36, minHeight: 36),
                          icon: Icon(
                            Icons.search_rounded,
                            size: 19.5,
                            color: Colors.white.withValues(alpha: 0.78),
                          ),
                          onPressed: widget.onSubmit,
                        ),
                    ],
                  ),
                ),
              ),
            ),

            // Budding glass platform droplets sprouting off the right end (`GlassSearch` BUD)
            if (widget.wide)
              AnimatedSize(
                duration: const Duration(milliseconds: 300),
                curve: const Cubic(0.22, 1.15, 0.36, 1.0),
                child: _dropletsExpanded && !hasText
                    ? Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          for (int i = 0; i < quickDroplets.length; i++) ...[
                            const SizedBox(width: 8),
                            _BuddingPlatformDroplet(
                              item: quickDroplets[i],
                              selected: quickDroplets[i].id == widget.selectedPlatformId,
                              diameter: barHeight,
                              delayMs: i * 35,
                              onTap: () {
                                HapticFeedback.selectionClick();
                                widget.onPlatformChanged(quickDroplets[i].id);
                              },
                            ),
                          ],
                        ],
                      )
                    : const SizedBox.shrink(),
              ),
          ],
        ),
      ],
    );
  }
}

class _BuddingPlatformDroplet extends StatefulWidget {
  const _BuddingPlatformDroplet({
    required this.item,
    required this.selected,
    required this.diameter,
    required this.delayMs,
    required this.onTap,
  });

  final GlassSearchPlatformItem item;
  final bool selected;
  final double diameter;
  final int delayMs;
  final VoidCallback onTap;

  @override
  State<_BuddingPlatformDroplet> createState() => _BuddingPlatformDropletState();
}

class _BuddingPlatformDropletState extends State<_BuddingPlatformDroplet>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 360),
    );
    Future<void>.delayed(Duration(milliseconds: widget.delayMs), () {
      if (mounted) _ctrl.forward();
    });
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: '${widget.item.name} (${widget.item.audioLabel})',
      child: AnimatedBuilder(
        animation: _ctrl,
        builder: (_, child) {
          final t = const Cubic(0.22, 1.18, 0.36, 1.0).transform(_ctrl.value);
          return Opacity(
            opacity: _ctrl.value.clamp(0.0, 1.0),
            child: Transform.scale(scale: 0.45 + 0.55 * t, child: child),
          );
        },
        child: GlassButton(
          onTap: widget.onTap,
          style: widget.selected ? GlassSurfaceStyle.tinted : GlassSurfaceStyle.hybrid,
          tintColor: widget.selected ? widget.item.color : null,
          foregroundColor: Colors.white,
          borderRadius: BorderRadius.circular(widget.diameter / 2),
          padding: EdgeInsets.zero,
          child: SizedBox(
            width: widget.diameter,
            height: widget.diameter,
            child: Center(
              child: Text(
                widget.item.shortLabel,
                maxLines: 1,
                style: TextStyle(
                  color: Colors.white,
                  fontSize: widget.item.shortLabel.length > 2 ? 10.5 : 12.0,
                  fontWeight: FontWeight.w800,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

// ============================================================================
// 12. GPU Refraction Helpers for GlassActionButton & Pressed Crystal Lenses
// ============================================================================

/// Combines real Impeller GPU SDF droplet refraction (`shaders/liquid_glass.frag` Mode 1)
/// with the precision optical silhouette/sheen/caustic/Fresnel painter.
class _GlassActionDropletLayer extends StatelessWidget {
  const _GlassActionDropletLayer({
    required this.apart,
    required this.dropletGap,
    required this.tintColor,
    required this.rimColor,
    required this.isTinted,
    required this.isBrightTint,
    required this.glowAmount,
    required this.swell,
    this.glowLocal,
  });

  final double apart;
  final double dropletGap;
  final Color tintColor;
  final Color rimColor;
  final bool isTinted;
  final bool isBrightTint;
  final double glowAmount;
  final double swell;
  final Offset? glowLocal;

  @override
  Widget build(BuildContext context) {
    final useGpu = !isTinted &&
        !LiquidGlassThemeScope.isBlurDisabled(context) &&
        LiquidGlassThemeScope.isShaderEnabled(context) &&
        LiquidGlassShaderEngine.canUseGpuShader;

    final opticalPainter = CustomPaint(
      painter: _GlassActionDropletPainter(
        apart: apart,
        dropletGap: dropletGap,
        tintColor: tintColor,
        rimColor: rimColor,
        isTinted: isTinted,
        isBrightTint: isBrightTint,
        glowLocal: glowLocal,
        glowAmount: glowAmount,
        swell: swell,
      ),
    );

    if (!useGpu) return opticalPainter;

    return LayoutBuilder(
      builder: (ctx, constraints) {
        final dpr = MediaQuery.devicePixelRatioOf(ctx);
        final w = constraints.maxWidth.isFinite ? constraints.maxWidth : 160.0;
        final h = constraints.maxHeight.isFinite ? constraints.maxHeight : 42.0;
        final sep = apart.clamp(0.0, 1.0);
        final r = h / 2.0;

        Rect physRect = Rect.zero;
        final ro = ctx.findRenderObject();
        if (ro is RenderBox && ro.hasSize && ro.attached) {
          try {
            final tl = ro.localToGlobal(Offset.zero);
            physRect = Rect.fromLTWH(tl.dx * dpr, tl.dy * dpr, ro.size.width * dpr, ro.size.height * dpr);
          } catch (_) {
            physRect = Rect.zero;
          }
        }

        // Body shifts slightly left as droplet pulls out; meltK softens bridge when close
        final bodyShiftX = -((h + dropletGap) * 0.5) * sep * dpr;
        final dropCenterX = (w / 2.0 - r) * dpr;
        final dropRadius = (sep > 0.02 ? r : 0.0) * dpr;
        final meltK = (h * 0.34 * (1.0 - sep * 0.72)).clamp(2.0, h * 0.4) * dpr;

        final shader = LiquidGlassShaderEngine.buildShader(
          physicalRect: physRect,
          radiusPx: r * dpr,
          bevelPx: (h * 0.30) * dpr,
          squircle: 0.0,
          mode: sep > 0.02 ? 1.0 : 0.0,
          bodyShiftX: bodyShiftX,
          dropCenterX: dropCenterX,
          dropRadius: dropRadius,
          meltK: meltK,
          refractPx: 14.0 * dpr,
          magnify: 0.08,
          dispersion: 0.26,
          saturation: 1.38,
          tintColor: tintColor,
          tintAlpha: 0.32,
          rimColor: rimColor,
          rimIntensity: 0.78,
          lightDir: const Offset(-0.62, -0.78),
          caustic: 0.12 + swell * 0.08,
          innerShading: 0.12,
          glowPos: glowLocal != null
              ? Offset((glowLocal!.dx - w / 2) * dpr, (glowLocal!.dy - h / 2) * dpr)
              : Offset.zero,
          glowRadiusPx: (math.max(w, h) * 0.9) * dpr,
          glowAmount: glowAmount,
          faceMix: 0.35,
        );

        if (shader == null) return opticalPainter;
        return ClipRect(
          child: BackdropFilter(
            filter: ui.ImageFilter.shader(shader),
            child: opticalPainter,
          ),
        );
      },
    );
  }
}

/// Renders the morphing Switch/Slider thumb with live Impeller magnification & chromatic
/// refraction while pressed (`metrics.clear > 0.08`).
class _PressedCrystalLens extends StatelessWidget {
  const _PressedCrystalLens({
    required this.metrics,
    required this.accent,
    required this.trackFillRatio,
  });

  final PressedLensMetrics metrics;
  final Color accent;
  final double trackFillRatio;

  @override
  Widget build(BuildContext context) {
    final painted = CustomPaint(
      painter: _LensKnobPainter(
        metrics: metrics,
        accent: accent,
        trackFillRatio: trackFillRatio,
      ),
    );

    final useGpu = metrics.clear > 0.12 &&
        !LiquidGlassThemeScope.isBlurDisabled(context) &&
        LiquidGlassThemeScope.isShaderEnabled(context) &&
        LiquidGlassShaderEngine.canUseGpuShader;

    if (!useGpu) return painted;

    return LayoutBuilder(
      builder: (ctx, constraints) {
        final dpr = MediaQuery.devicePixelRatioOf(ctx);
        final h = constraints.maxHeight.isFinite ? constraints.maxHeight : metrics.height;

        Rect physRect = Rect.zero;
        final ro = ctx.findRenderObject();
        if (ro is RenderBox && ro.hasSize && ro.attached) {
          try {
            final tl = ro.localToGlobal(Offset.zero);
            physRect = Rect.fromLTWH(tl.dx * dpr, tl.dy * dpr, ro.size.width * dpr, ro.size.height * dpr);
          } catch (_) {
            physRect = Rect.zero;
          }
        }

        final shader = LiquidGlassShaderEngine.buildShader(
          physicalRect: physRect,
          radiusPx: (h / 2.0) * dpr,
          bevelPx: (h * 0.42) * dpr,
          squircle: 0.0,
          mode: 0.0,
          refractPx: metrics.refraction * dpr,
          magnify: metrics.magnification,
          dispersion: metrics.dispersion,
          saturation: 1.50,
          tintColor: Colors.white,
          tintAlpha: 0.08 * metrics.clear,
          rimColor: Colors.white,
          rimIntensity: 0.85 * metrics.clear,
          lightDir: const Offset(-0.62, -0.78),
          caustic: 0.14 * metrics.clear,
          innerShading: 0.14 * metrics.clear,
          glowAmount: 0.25 * metrics.clear,
          faceMix: 0.0,
        );

        if (shader == null) return painted;
        return ClipRRect(
          borderRadius: BorderRadius.circular(h / 2.0),
          child: BackdropFilter(
            filter: ui.ImageFilter.shader(shader),
            child: painted,
          ),
        );
      },
    );
  }
}

// ============================================================================
// 13. GlassPlayOrb & GlassOptionChip (Hero Transport & Selectable Glass Pills)
// ============================================================================

/// Luminous Liquid Glass crystal Play/Pause orb with hover wobble, curved specular
/// meniscus, Fresnel rim, subtle accent halo, and press luminance glow.
class GlassPlayOrb extends StatefulWidget {
  const GlassPlayOrb({
    super.key,
    required this.isPlaying,
    required this.isLoading,
    required this.onTap,
    this.size = 44.0,
    this.iconSize,
    this.accent,
  });

  final bool isPlaying;
  final bool isLoading;
  final VoidCallback onTap;
  final double size;
  final double? iconSize;
  final Color? accent;

  @override
  State<GlassPlayOrb> createState() => _GlassPlayOrbState();
}

class _GlassPlayOrbState extends State<GlassPlayOrb> with SingleTickerProviderStateMixin {
  late final Ticker _ticker;
  Duration _lastTick = Duration.zero;
  final GlassSpringState _press = GlassSpringState(0.0);
  final GlassSpringState _hoverX = GlassSpringState(1.0);
  final GlassSpringState _hoverY = GlassSpringState(1.0);
  final GlassSpringState _glow = GlassSpringState(0.0);
  bool _pressed = false;
  bool _hovered = false;

  @override
  void initState() {
    super.initState();
    _ticker = createTicker(_onTick);
  }

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }

  void _wake() {
    if (!_ticker.isActive) {
      _lastTick = Duration.zero;
      _ticker.start();
    }
  }

  void _onTick(Duration elapsed) {
    final dt = _lastTick == Duration.zero
        ? 1.0 / 60.0
        : (elapsed - _lastTick).inMicroseconds / 1e6;
    _lastTick = elapsed;

    final m1 = stepGlassSpring(_press, _pressed ? 1.0 : 0.0, LiquidGlassSprings.press, dt);
    final m2 = stepGlassSpring(_hoverX, _hovered && !_pressed ? 1.05 : 1.0, LiquidGlassSprings.hoverX, dt);
    final m3 = stepGlassSpring(_hoverY, _hovered && !_pressed ? 1.06 : 1.0, LiquidGlassSprings.hoverY, dt);
    final m4 = stepGlassSpring(
      _glow,
      _pressed ? 1.0 : 0.0,
      _pressed ? LiquidGlassSprings.glowRise : LiquidGlassSprings.glowFade,
      dt,
    );
    if (mounted) setState(() {});
    if (!(m1 || m2 || m3 || m4)) _ticker.stop();
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.size;
    final iSize = widget.iconSize ?? (s * 0.54);
    final accent = widget.accent ?? Colors.white;
    final pressScale = 1.0 - _press.x * 0.07;

    return MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) {
        _hovered = true;
        _wake();
      },
      onExit: (_) {
        _hovered = false;
        _wake();
      },
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: (_) {
          _pressed = true;
          _wake();
        },
        onTapUp: (_) {
          _pressed = false;
          _wake();
        },
        onTapCancel: () {
          _pressed = false;
          _wake();
        },
        onTap: () {
          HapticFeedback.lightImpact();
          widget.onTap();
        },
        child: Transform(
          alignment: Alignment.center,
          transform: Matrix4.diagonal3Values(pressScale * _hoverX.x, pressScale * _hoverY.x, 1.0),
          child: Container(
            width: s,
            height: s,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [
                  Colors.white,
                  Color.lerp(Colors.white, accent, 0.14)!,
                  const Color(0xFFE2E6F2),
                ],
                stops: const [0.0, 0.55, 1.0],
              ),
              border: Border.all(
                color: Colors.white.withValues(alpha: 0.92),
                width: 1.2,
              ),
              boxShadow: [
                BoxShadow(
                  color: accent.withValues(alpha: 0.30 + _glow.x * 0.25),
                  blurRadius: s * 0.42,
                  offset: Offset(0, s * 0.09),
                ),
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.28),
                  blurRadius: s * 0.24,
                  offset: Offset(0, s * 0.08),
                ),
              ],
            ),
            child: Stack(
              alignment: Alignment.center,
              children: [
                // Curved glass specular highlight crescent at upper lip
                Positioned(
                  top: 2,
                  left: s * 0.16,
                  right: s * 0.16,
                  height: s * 0.34,
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(s),
                      gradient: LinearGradient(
                        begin: Alignment.topCenter,
                        end: Alignment.bottomCenter,
                        colors: [
                          Colors.white.withValues(alpha: 0.78),
                          Colors.white.withValues(alpha: 0.0),
                        ],
                      ),
                    ),
                  ),
                ),
                if (widget.isLoading)
                  SizedBox(
                    width: iSize * 0.86,
                    height: iSize * 0.86,
                    child: const CircularProgressIndicator(
                      strokeWidth: 2.3,
                      color: Color(0xFF0A0B12),
                    ),
                  )
                else
                  AnimatedPlayPauseIcon(
                    isPlaying: widget.isPlaying,
                    color: const Color(0xFF0A0B12),
                    size: iSize,
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Selectable Liquid Glass optical pill chip (for Settings options & Discover categories).
class GlassOptionChip extends StatelessWidget {
  const GlassOptionChip({
    super.key,
    required this.label,
    required this.active,
    required this.accent,
    required this.onTap,
    this.icon,
    this.compact = false,
  });

  final String label;
  final bool active;
  final Color accent;
  final VoidCallback onTap;
  final IconData? icon;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final activeTheme = LiquidGlassThemeScope.of(context);
    return GlassButton(
      onTap: () {
        HapticFeedback.selectionClick();
        onTap();
      },
      size: GlassButtonSize.sm,
      style: active ? GlassSurfaceStyle.tinted : GlassSurfaceStyle.hybrid,
      tintColor: active ? accent : activeTheme.glassTint,
      surfaceOpacity: active ? 0.26 : null,
      foregroundColor: active ? Colors.white : Colors.white.withValues(alpha: 0.78),
      borderRadius: BorderRadius.circular(compact ? 16 : 15),
      padding: EdgeInsets.symmetric(horizontal: compact ? 11 : 13),
      pull: false,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[
            Icon(icon, size: 14.5, color: active ? Colors.white : Colors.white60),
            const SizedBox(width: 6),
          ],
          Text(
            label,
            style: TextStyle(
              color: active ? Colors.white : Colors.white.withValues(alpha: 0.78),
              fontSize: compact ? 12.2 : 12.5,
              fontWeight: active ? FontWeight.w700 : FontWeight.w500,
            ),
          ),
        ],
      ),
    );
  }
}
