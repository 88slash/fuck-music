import 'dart:io';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';

import '../../domain/models/app_theme_mode.dart';

/// Liquid Glass surface variants modeled directly after liquidglass.onemorethink.dev:
/// - [hybrid]: Frosted backdrop + bright pointer-leaning optical rim (kit default).
/// - [liquid]: Clear optical glass with deep rim refraction, RGB dispersion & bright Fresnel specular.
/// - [frosted]: Soft milky frosted glass with subtle specular rim (ideal for large cards & sheets).
/// - [clear]: Zero-blur crystal refracting lens with prismatic edge split (ideal for lifted tab/switch lenses).
/// - [tinted]: Colored translucent glass whose color thins gently at the beveled rim.
enum GlassSurfaceStyle {
  hybrid,
  liquid,
  frosted,
  clear,
  tinted,
}

/// Global Liquid Glass theme & performance scope.
class LiquidGlassThemeScope extends InheritedWidget {
  const LiquidGlassThemeScope({
    super.key,
    required this.theme,
    this.disableBlur = false,
    this.enableShaderRefraction = true,
    required super.child,
  });

  final PlayerVisualTheme theme;
  final bool disableBlur;
  final bool enableShaderRefraction;

  static PlayerVisualTheme of(BuildContext context) {
    return context.dependOnInheritedWidgetOfExactType<LiquidGlassThemeScope>()?.theme ??
        PlayerVisualTheme.auroraAdaptive;
  }

  static bool isBlurDisabled(BuildContext context) {
    return context.dependOnInheritedWidgetOfExactType<LiquidGlassThemeScope>()?.disableBlur ??
        false;
  }

  static bool isShaderEnabled(BuildContext context) {
    return context.dependOnInheritedWidgetOfExactType<LiquidGlassThemeScope>()?.enableShaderRefraction ??
        true;
  }

  @override
  bool updateShouldNotify(covariant LiquidGlassThemeScope oldWidget) =>
      oldWidget.theme != theme ||
      oldWidget.disableBlur != disableBlur ||
      oldWidget.enableShaderRefraction != enableShaderRefraction;
}

/// Shared lazy loader & factory for the GPU `shaders/liquid_glass.frag` optical refraction shader.
class LiquidGlassShaderEngine {
  LiquidGlassShaderEngine._();

  static ui.FragmentProgram? _program;
  static bool _loading = false;
  static bool _failed = false;

  /// Notifies mounted glass surfaces once the compiled GLSL program finishes loading.
  static final ValueNotifier<bool> ready = ValueNotifier<bool>(false);

  static bool get canUseGpuShader =>
      !_failed && ui.ImageFilter.isShaderFilterSupported && _program != null;

  static void ensureLoaded() {
    if (_program != null || _loading || _failed) return;
    if (!ui.ImageFilter.isShaderFilterSupported) return;
    _loading = true;
    ui.FragmentProgram.fromAsset('shaders/liquid_glass.frag').then((prog) {
      _program = prog;
      _loading = false;
      ready.value = true;
    }).catchError((_) {
      _failed = true;
      _loading = false;
    });
  }

  /// Creates a configured [ui.FragmentShader] instance for [ui.ImageFilter.shader].
  static ui.FragmentShader? buildShader({
    required Rect physicalRect,
    required double radiusPx,
    required double bevelPx,
    required double squircle,
    required double mode,
    double bodyShiftX = 0.0,
    double dropCenterX = 0.0,
    double dropRadius = 0.0,
    double meltK = 0.0,
    required double refractPx,
    required double magnify,
    required double dispersion,
    required double saturation,
    required Color tintColor,
    required double tintAlpha,
    required Color rimColor,
    required double rimIntensity,
    required Offset lightDir,
    required double caustic,
    required double innerShading,
    Offset glowPos = Offset.zero,
    double glowRadiusPx = 80.0,
    double glowAmount = 0.0,
    double faceLift = 30 / 255,
    double faceGain = 0.62,
    double faceCurve = 0.34,
    double faceMix = 0.0,
  }) {
    final prog = _program;
    if (prog == null || !ui.ImageFilter.isShaderFilterSupported) return null;
    final s = prog.fragmentShader();
    // Uniform 0..1: uSize (vec2) — automatically injected by Impeller, leave initialized at 0.
    // Uniform 2..5: uRect
    s.setFloat(2, physicalRect.left);
    s.setFloat(3, physicalRect.top);
    s.setFloat(4, physicalRect.width);
    s.setFloat(5, physicalRect.height);
    // Uniform 6..9: uShape
    s.setFloat(6, radiusPx);
    s.setFloat(7, bevelPx);
    s.setFloat(8, squircle);
    s.setFloat(9, mode);
    // Uniform 10..13: uDrop
    s.setFloat(10, bodyShiftX);
    s.setFloat(11, dropCenterX);
    s.setFloat(12, dropRadius);
    s.setFloat(13, meltK);
    // Uniform 14..17: uOptics
    s.setFloat(14, refractPx);
    s.setFloat(15, magnify);
    s.setFloat(16, dispersion);
    s.setFloat(17, saturation);
    // Uniform 18..21: uTint
    s.setFloat(18, tintColor.r);
    s.setFloat(19, tintColor.g);
    s.setFloat(20, tintColor.b);
    s.setFloat(21, tintAlpha);
    // Uniform 22..25: uRim
    s.setFloat(22, rimColor.r);
    s.setFloat(23, rimColor.g);
    s.setFloat(24, rimColor.b);
    s.setFloat(25, rimIntensity);
    // Uniform 26..29: uLight
    s.setFloat(26, lightDir.dx);
    s.setFloat(27, lightDir.dy);
    s.setFloat(28, caustic);
    s.setFloat(29, innerShading);
    // Uniform 30..33: uGlow
    s.setFloat(30, glowPos.dx);
    s.setFloat(31, glowPos.dy);
    s.setFloat(32, glowRadiusPx);
    s.setFloat(33, glowAmount);
    // Uniform 34..37: uFace
    s.setFloat(34, faceLift);
    s.setFloat(35, faceGain);
    s.setFloat(36, faceCurve);
    s.setFloat(37, faceMix);
    return s;
  }
}

/// Flagship Liquid Glass Optical Surface (modeled on liquidglass.onemorethink.dev):
/// - On Impeller (macOS/iOS/Android) when [enableBlur] & shader are active: runs real GPU
///   bevel refraction, RGB chromatic dispersion, dark hybrid tone mapping, Fresnel rim light,
///   inner shading ring, warm bottom caustic & press luminance glow via `ImageFilter.shader`.
/// - On Skia / Windows / Widget Tests / low-power tier: degrades seamlessly to hardware blur
///   + multi-layer optical `CustomPainter` with identical specular geometry and zero crashes.
class LiquidGlassSurface extends StatefulWidget {
  const LiquidGlassSurface({
    super.key,
    required this.child,
    this.borderRadius = const BorderRadius.all(Radius.circular(24)),
    this.style = GlassSurfaceStyle.hybrid,
    this.blur = 22,
    this.tint = const Color(0xFF141622),
    this.opacity = 0.34,
    this.borderOpacity = 0.28,
    this.padding,
    this.lowPower = false,
    this.enableBlur = true,
    this.showShadow = true,
    this.useShader = true,
    this.squircle = true,
    this.refraction = 14.0,
    this.dispersion = 0.22,
    this.magnify = 0.05,
    this.caustic = 0.09,
    this.lightDir = const Offset(-0.62, -0.78),
    this.pressGlowLocal,
    this.pressGlowAmount = 0.0,
    this.interactivePointerLight = false,
    this.customRimColor,
  });

  final Widget child;
  final BorderRadius borderRadius;
  final GlassSurfaceStyle style;
  final double blur;
  final Color tint;
  final double opacity;
  final double borderOpacity;
  final EdgeInsetsGeometry? padding;
  final bool lowPower;
  final bool enableBlur;
  final bool showShadow;
  final bool useShader;
  final bool squircle;
  final double refraction;
  final double dispersion;
  final double magnify;
  final double caustic;
  final Offset lightDir;
  final Offset? pressGlowLocal;
  final double pressGlowAmount;
  final bool interactivePointerLight;
  final Color? customRimColor;

  static bool get isMobilePlatform => !kIsWeb && (Platform.isAndroid || Platform.isIOS);

  @override
  State<LiquidGlassSurface> createState() => _LiquidGlassSurfaceState();
}

class _LiquidGlassSurfaceState extends State<LiquidGlassSurface> {
  Offset? _hoverNormalized;
  Size _layoutSize = Size.zero;

  @override
  void initState() {
    super.initState();
    LiquidGlassShaderEngine.ensureLoaded();
    LiquidGlassShaderEngine.ready.addListener(_onShaderReady);
  }

  void _onShaderReady() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    LiquidGlassShaderEngine.ready.removeListener(_onShaderReady);
    super.dispose();
  }

  Offset _effectiveLightDir() {
    if (_hoverNormalized == null) return widget.lightDir;
    final dx = (_hoverNormalized!.dx * 2.0 - 1.0).clamp(-1.0, 1.0);
    final dy = (_hoverNormalized!.dy * 2.0 - 1.0).clamp(-1.0, 1.0);
    final len = math.sqrt(dx * dx + dy * dy);
    if (len < 0.05) return widget.lightDir;
    return Offset(
      widget.lightDir.dx * 0.45 + (dx / len) * 0.55,
      widget.lightDir.dy * 0.45 + (dy / len) * 0.55,
    );
  }

  @override
  Widget build(BuildContext context) {
    final activeTheme = LiquidGlassThemeScope.of(context);
    final scopeNoBlur = LiquidGlassThemeScope.isBlurDisabled(context);
    final scopeShader = LiquidGlassThemeScope.isShaderEnabled(context);

    final isOled = activeTheme == PlayerVisualTheme.oledPureInk;
    final useBlur = widget.enableBlur &&
        !widget.lowPower &&
        !scopeNoBlur &&
        !isOled &&
        (widget.blur > 0 || widget.style == GlassSurfaceStyle.clear || widget.style == GlassSurfaceStyle.liquid);

    final rawBlur = switch (widget.style) {
      GlassSurfaceStyle.clear => 0.0,
      GlassSurfaceStyle.liquid => (widget.blur * 0.22).clamp(0.0, 6.0),
      GlassSurfaceStyle.hybrid => widget.blur,
      GlassSurfaceStyle.frosted => math.max(widget.blur, 16.0),
      GlassSurfaceStyle.tinted => (widget.blur * 0.45).clamp(0.0, 12.0),
    };
    final effectiveBlur = LiquidGlassSurface.isMobilePlatform
        ? rawBlur.clamp(0.0, 13.0)
        : rawBlur.clamp(0.0, 28.0);

    final canRunShader = useBlur &&
        widget.useShader &&
        scopeShader &&
        LiquidGlassShaderEngine.canUseGpuShader;

    final resolvedTint = widget.style == GlassSurfaceStyle.tinted
        ? widget.tint
        : (Color.lerp(widget.tint, activeTheme.glassTint, 0.68) ?? widget.tint);
    final rimColor = widget.customRimColor ?? activeTheme.rimTint;

    final effectiveOpacity = isOled
        ? 0.94
        : widget.style == GlassSurfaceStyle.clear
            ? 0.08
            : widget.style == GlassSurfaceStyle.liquid
                ? (widget.opacity * 0.52).clamp(0.10, 0.30)
                : widget.style == GlassSurfaceStyle.tinted
                    ? widget.opacity.clamp(0.14, 0.92)
                    : useBlur
                        ? widget.opacity.clamp(0.18, 0.78)
                        : widget.opacity >= 0.55
                            ? (widget.opacity + 0.18).clamp(0.84, 0.95)
                            : (widget.opacity + 0.30).clamp(0.58, 0.84);

    final lightDir = _effectiveLightDir();

    // Multi-stop optical base fill (top specular sheen -> crystal middle -> subtle rim bounce)
    final baseFill = resolvedTint.withValues(alpha: canRunShader ? effectiveOpacity * 0.25 : effectiveOpacity);
    final gradTop = Color.alphaBlend(
      rimColor.withValues(alpha: widget.style == GlassSurfaceStyle.clear ? 0.16 : (useBlur ? 0.11 : 0.085)),
      baseFill,
    );
    final gradMid = Color.alphaBlend(
      Colors.white.withValues(alpha: widget.style == GlassSurfaceStyle.clear ? 0.03 : 0.025),
      baseFill,
    );
    final gradBot = Color.alphaBlend(
      rimColor.withValues(alpha: useBlur ? 0.06 : 0.045),
      baseFill,
    );

    final shapeBorder = widget.squircle
        ? RoundedSuperellipseBorder(borderRadius: widget.borderRadius)
        : RoundedRectangleBorder(borderRadius: widget.borderRadius);

    Widget innerContent = CustomPaint(
      foregroundPainter: _LiquidGlassOpticalPainter(
        borderRadius: widget.borderRadius,
        squircle: widget.squircle,
        rimColor: rimColor,
        rimOpacity: widget.borderOpacity,
        style: widget.style,
        lightDir: lightDir,
        caustic: isOled ? 0.0 : widget.caustic,
        pressGlowLocal: widget.pressGlowLocal,
        pressGlowAmount: widget.pressGlowAmount,
        hoverNormalized: _hoverNormalized,
      ),
      child: Container(
        padding: widget.padding,
        decoration: ShapeDecoration(
          shape: shapeBorder,
          gradient: canRunShader
              ? null
              : LinearGradient(
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                  colors: [gradTop, gradMid, gradBot],
                  stops: const [0.0, 0.48, 1.0],
                ),
        ),
        child: widget.child,
      ),
    );

    if (useBlur) {
      if (canRunShader) {
        innerContent = LayoutBuilder(
          builder: (ctx, constraints) {
            final dpr = MediaQuery.devicePixelRatioOf(ctx);
            final w = constraints.hasBoundedWidth && constraints.maxWidth.isFinite
                ? constraints.maxWidth
                : _layoutSize.width;
            final h = constraints.hasBoundedHeight && constraints.maxHeight.isFinite
                ? constraints.maxHeight
                : _layoutSize.height;
            final minSide = math.max(16.0, math.min(w > 0 ? w : 120.0, h > 0 ? h : 48.0));
            final radiusLogical = widget.borderRadius.topLeft.x.clamp(0.0, minSide * 0.5);

            Rect physRect = Rect.zero;
            final ro = ctx.findRenderObject();
            if (ro is RenderBox && ro.hasSize && ro.attached) {
              try {
                final topLeft = ro.localToGlobal(Offset.zero);
                physRect = Rect.fromLTWH(
                  topLeft.dx * dpr,
                  topLeft.dy * dpr,
                  ro.size.width * dpr,
                  ro.size.height * dpr,
                );
              } catch (_) {
                physRect = Rect.zero;
              }
            }

            final shader = LiquidGlassShaderEngine.buildShader(
              physicalRect: physRect,
              radiusPx: radiusLogical * dpr,
              bevelPx: (minSide * (widget.style == GlassSurfaceStyle.clear ? 0.36 : 0.26)).clamp(8.0, 26.0) * dpr,
              squircle: widget.squircle ? 1.0 : 0.0,
              mode: 0.0,
              refractPx: widget.refraction * dpr,
              magnify: widget.style == GlassSurfaceStyle.clear ? math.max(widget.magnify, 0.12) : widget.magnify,
              dispersion: widget.style == GlassSurfaceStyle.frosted ? 0.06 : widget.dispersion,
              saturation: widget.style == GlassSurfaceStyle.clear ? 1.45 : 1.32,
              tintColor: resolvedTint,
              tintAlpha: effectiveOpacity * (widget.style == GlassSurfaceStyle.clear ? 0.35 : 0.72),
              rimColor: rimColor,
              rimIntensity: (widget.borderOpacity * 2.1).clamp(0.25, 0.92),
              lightDir: lightDir,
              caustic: widget.caustic,
              innerShading: widget.style == GlassSurfaceStyle.clear ? 0.14 : 0.10,
              glowPos: widget.pressGlowLocal != null
                  ? Offset(
                      (widget.pressGlowLocal!.dx - (w > 0 ? w / 2 : 0)) * dpr,
                      (widget.pressGlowLocal!.dy - (h > 0 ? h / 2 : 0)) * dpr,
                    )
                  : Offset.zero,
              glowRadiusPx: (minSide * 1.45) * dpr,
              glowAmount: widget.pressGlowAmount,
              faceMix: widget.style == GlassSurfaceStyle.hybrid ? 0.45 : 0.0,
            );

            ui.ImageFilter filter;
            if (shader != null) {
              final shaderFilter = ui.ImageFilter.shader(shader);
              filter = effectiveBlur > 0.5
                  ? ui.ImageFilter.compose(
                      outer: shaderFilter,
                      inner: ui.ImageFilter.blur(
                        sigmaX: effectiveBlur,
                        sigmaY: effectiveBlur,
                        tileMode: TileMode.clamp,
                      ),
                    )
                  : shaderFilter;
            } else {
              filter = ui.ImageFilter.blur(
                sigmaX: effectiveBlur,
                sigmaY: effectiveBlur,
                tileMode: TileMode.clamp,
              );
            }

            return ClipPath(
              clipper: ShapeBorderClipper(shape: shapeBorder),
              child: BackdropFilter(
                filter: filter,
                child: innerContent,
              ),
            );
          },
        );
      } else {
        innerContent = ClipPath(
          clipper: ShapeBorderClipper(shape: shapeBorder),
          child: BackdropFilter(
            filter: ui.ImageFilter.blur(
              sigmaX: math.max(effectiveBlur, 4.0),
              sigmaY: math.max(effectiveBlur, 4.0),
              tileMode: TileMode.clamp,
            ),
            child: innerContent,
          ),
        );
      }
    } else {
      innerContent = ClipPath(
        clipper: ShapeBorderClipper(shape: shapeBorder),
        clipBehavior: Clip.antiAlias,
        child: innerContent,
      );
    }

    if (widget.interactivePointerLight && !LiquidGlassSurface.isMobilePlatform) {
      innerContent = MouseRegion(
        onHover: (e) {
          final box = context.findRenderObject() as RenderBox?;
          if (box != null && box.hasSize && box.size.width > 0 && box.size.height > 0) {
            _layoutSize = box.size;
            setState(() {
              _hoverNormalized = Offset(
                (e.localPosition.dx / box.size.width).clamp(0.0, 1.0),
                (e.localPosition.dy / box.size.height).clamp(0.0, 1.0),
              );
            });
          }
        },
        onExit: (_) {
          if (_hoverNormalized != null) {
            setState(() => _hoverNormalized = null);
          }
        },
        child: innerContent,
      );
    }

    if (!widget.showShadow) return innerContent;

    final lightShadow = !useBlur && LiquidGlassSurface.isMobilePlatform;
    return DecoratedBox(
      decoration: ShapeDecoration(
        shape: shapeBorder,
        shadows: lightShadow
            ? [
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.30),
                  blurRadius: 14,
                  offset: const Offset(0, 5),
                ),
              ]
            : [
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.42),
                  blurRadius: 34,
                  spreadRadius: -5,
                  offset: const Offset(0, 14),
                ),
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.18),
                  blurRadius: 10,
                  offset: const Offset(0, 3),
                ),
              ],
      ),
      child: innerContent,
    );
  }
}

/// High-precision optical Liquid Glass rim, inner depth ring, specular top sheen,
/// warm bottom caustic, and press luminance glow painter.
class _LiquidGlassOpticalPainter extends CustomPainter {
  _LiquidGlassOpticalPainter({
    required this.borderRadius,
    this.squircle = false,
    required this.rimColor,
    required this.rimOpacity,
    required this.style,
    required this.lightDir,
    required this.caustic,
    this.pressGlowLocal,
    this.pressGlowAmount = 0.0,
    this.hoverNormalized,
  });

  final BorderRadius borderRadius;
  final bool squircle;
  final Color rimColor;
  final double rimOpacity;
  final GlassSurfaceStyle style;
  final Offset lightDir;
  final double caustic;
  final Offset? pressGlowLocal;
  final double pressGlowAmount;
  final Offset? hoverNormalized;

  Path _pathFor(Rect rect) {
    if (squircle) {
      return RoundedSuperellipseBorder(borderRadius: borderRadius).getOuterPath(rect);
    }
    return Path()..addRRect(borderRadius.toRRect(rect));
  }

  @override
  void paint(Canvas canvas, Size size) {
    if (size.width < 2 || size.height < 2) return;
    final rect = Offset.zero & size;
    final clipPath = _pathFor(rect);
    final outerPath = _pathFor(rect.deflate(0.55));
    final innerPath = _pathFor(rect.deflate(2.0));
    final hairlinePath = _pathFor(rect.deflate(0.15));

    canvas.save();
    canvas.clipPath(clipPath);

    // 1. Curved top optical meniscus sheen (convex studio reflection across upper lip)
    final sheenAlpha = switch (style) {
      GlassSurfaceStyle.clear => 0.30,
      GlassSurfaceStyle.liquid => 0.24,
      GlassSurfaceStyle.hybrid => 0.17,
      GlassSurfaceStyle.frosted => 0.12,
      GlassSurfaceStyle.tinted => 0.22,
    };
    final topSheenRect = Rect.fromLTWH(0, 0, size.width, math.min(size.height * 0.52, 42.0));
    canvas.drawRect(
      topSheenRect,
      Paint()
        ..shader = LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [
            rimColor.withValues(alpha: sheenAlpha),
            Colors.white.withValues(alpha: sheenAlpha * 0.28),
            Colors.transparent,
          ],
          stops: const [0.0, 0.38, 1.0],
        ).createShader(topSheenRect),
    );

    // 1b. Subtle prismatic chromatic bevel dispersion (ice-cyan lit corner + warm amber bounce)
    if (style != GlassSurfaceStyle.frosted && caustic > 0.0) {
      final dispRect = rect.deflate(1.4);
      final dispPath = _pathFor(dispRect);
      canvas.drawPath(
        dispPath,
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = style == GlassSurfaceStyle.clear ? 2.4 : 1.7
          ..shader = LinearGradient(
            begin: Alignment(lightDir.dx.clamp(-1.0, 1.0), lightDir.dy.clamp(-1.0, 1.0)),
            end: Alignment(-lightDir.dx.clamp(-1.0, 1.0), -lightDir.dy.clamp(-1.0, 1.0)),
            colors: [
              const Color(0xFF93E5FF).withValues(alpha: style == GlassSurfaceStyle.clear ? 0.34 : 0.16),
              Colors.transparent,
              Colors.transparent,
              const Color(0xFFFFCBA4).withValues(alpha: style == GlassSurfaceStyle.clear ? 0.30 : 0.14),
            ],
            stops: const [0.0, 0.26, 0.74, 1.0],
          ).createShader(rect),
      );
    }

    // 2. Warm bottom caustic (signature liquidglass.onemorethink.dev bottom light gathering)
    if (caustic > 0.005) {
      final causticRect = Rect.fromLTWH(
        size.width * 0.10,
        size.height * 0.52,
        size.width * 0.80,
        size.height * 0.52,
      );
      canvas.drawRect(
        causticRect,
        Paint()
          ..shader = RadialGradient(
            center: const Alignment(0, 1.0),
            radius: 1.08,
            colors: [
              const Color(0xFFFFEFE0).withValues(alpha: (caustic * 1.45).clamp(0.0, 0.28)),
              Colors.transparent,
            ],
          ).createShader(causticRect),
      );
    }

    // 3. Pointer hover specular spotlight (desktop interactive glass)
    if (hoverNormalized != null) {
      final pos = Offset(hoverNormalized!.dx * size.width, hoverNormalized!.dy * size.height);
      final rad = math.max(size.width, size.height) * 0.65;
      canvas.drawCircle(
        pos,
        rad,
        Paint()
          ..shader = RadialGradient(
            colors: [
              rimColor.withValues(alpha: 0.14),
              Colors.transparent,
            ],
          ).createShader(Rect.fromCircle(center: pos, radius: rad)),
      );
    }

    // 4. Press internal luminance glow (`GLOW` + `LIGHT` from engine.ts)
    if (pressGlowAmount > 0.005) {
      final center = pressGlowLocal ?? Offset(size.width / 2, size.height / 2);
      final rad = math.max(size.width, size.height) * 0.85;
      final a = (pressGlowAmount * 0.26).clamp(0.0, 0.42);
      canvas.drawCircle(
        center,
        rad,
        Paint()
          ..blendMode = BlendMode.plus
          ..shader = RadialGradient(
            colors: [
              Colors.white.withValues(alpha: a),
              rimColor.withValues(alpha: a * 0.45),
              Colors.transparent,
            ],
            stops: const [0.0, 0.45, 1.0],
          ).createShader(Rect.fromCircle(center: center, radius: rad)),
      );
    }

    // 5. Inner optical refraction depth ring (1.5px inside the bezel)
    final innerRingPaint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.2
      ..shader = LinearGradient(
        begin: Alignment(lightDir.dx.clamp(-1.0, 1.0), lightDir.dy.clamp(-1.0, 1.0)),
        end: Alignment(-lightDir.dx.clamp(-1.0, 1.0), -lightDir.dy.clamp(-1.0, 1.0)),
        colors: [
          Colors.white.withValues(alpha: (rimOpacity * 0.55).clamp(0.0, 0.22)),
          Colors.black.withValues(alpha: 0.14),
          Colors.white.withValues(alpha: (rimOpacity * 0.30).clamp(0.0, 0.14)),
        ],
        stops: const [0.0, 0.52, 1.0],
      ).createShader(rect);
    canvas.drawPath(innerPath, innerRingPaint);

    canvas.restore();

    // 6. Primary dual-pole Fresnel specular rim line (hugs exact squircle/pill silhouette!)
    final litBoost = style == GlassSurfaceStyle.clear || style == GlassSurfaceStyle.liquid ? 2.4 : 1.9;
    final begin = Alignment(lightDir.dx.clamp(-1.0, 1.0), lightDir.dy.clamp(-1.0, 1.0));
    final end = Alignment(-lightDir.dx.clamp(-1.0, 1.0), -lightDir.dy.clamp(-1.0, 1.0));

    final rimPaint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = style == GlassSurfaceStyle.clear ? 1.35 : 1.15
      ..shader = LinearGradient(
        begin: begin,
        end: end,
        colors: [
          rimColor.withValues(alpha: (rimOpacity * litBoost).clamp(0.0, 0.84)),
          rimColor.withValues(alpha: (rimOpacity * 0.28).clamp(0.0, 0.20)),
          rimColor.withValues(alpha: (rimOpacity * 0.18).clamp(0.0, 0.14)),
          rimColor.withValues(alpha: (rimOpacity * 1.32).clamp(0.0, 0.54)),
        ],
        stops: const [0.0, 0.32, 0.68, 1.0],
      ).createShader(rect);

    canvas.drawPath(outerPath, rimPaint);

    // 7. Subtle dark outer hairline (separates glass cleanly over bright album art, like Glisse/iOS)
    final hairlinePaint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 0.65
      ..color = Colors.black.withValues(alpha: 0.26);
    canvas.drawPath(hairlinePath, hairlinePaint);
  }

  @override
  bool shouldRepaint(covariant _LiquidGlassOpticalPainter oldDelegate) =>
      oldDelegate.borderRadius != borderRadius ||
      oldDelegate.squircle != squircle ||
      oldDelegate.rimColor != rimColor ||
      oldDelegate.rimOpacity != rimOpacity ||
      oldDelegate.style != style ||
      oldDelegate.lightDir != lightDir ||
      oldDelegate.caustic != caustic ||
      oldDelegate.pressGlowLocal != pressGlowLocal ||
      oldDelegate.pressGlowAmount != pressGlowAmount ||
      oldDelegate.hoverNormalized != hoverNormalized;
}

/// Interactive liquid glass card with desktop cursor specular tracking & warm caustic.
class SpotlightGlassCard extends StatefulWidget {
  const SpotlightGlassCard({
    super.key,
    required this.child,
    this.onTap,
    this.borderRadius = 20,
    this.padding = const EdgeInsets.all(12),
    this.accent = const Color(0xFFFA2D48),
  });

  final Widget child;
  final VoidCallback? onTap;
  final double borderRadius;
  final EdgeInsetsGeometry padding;
  final Color accent;

  @override
  State<SpotlightGlassCard> createState() => _SpotlightGlassCardState();
}

class _SpotlightGlassCardState extends State<SpotlightGlassCard> {
  static bool get _isMobile => !kIsWeb && (Platform.isAndroid || Platform.isIOS);
  Offset? _hoverPos;

  @override
  Widget build(BuildContext context) {
    final activeTheme = LiquidGlassThemeScope.of(context);
    final radius = BorderRadius.circular(widget.borderRadius);
    final rimColor = activeTheme.rimTint;

    if (_isMobile) {
      return GestureDetector(
        onTap: widget.onTap,
        child: CustomPaint(
          foregroundPainter: _LiquidGlassOpticalPainter(
            borderRadius: radius,
            rimColor: rimColor,
            rimOpacity: 0.22,
            style: GlassSurfaceStyle.frosted,
            lightDir: const Offset(-0.6, -0.8),
            caustic: 0.05,
          ),
          child: DecoratedBox(
            decoration: BoxDecoration(
              borderRadius: radius,
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [
                  Color.alphaBlend(
                    rimColor.withValues(alpha: 0.075),
                    activeTheme.glassTint.withValues(alpha: 0.54),
                  ),
                  activeTheme.glassTint.withValues(alpha: 0.44),
                ],
              ),
            ),
            child: Padding(padding: widget.padding, child: widget.child),
          ),
        ),
      );
    }

    final hovered = _hoverPos != null;
    final cardBase = activeTheme.glassTint.withValues(alpha: hovered ? 0.58 : 0.42);
    final cardTop = Color.alphaBlend(rimColor.withValues(alpha: hovered ? 0.13 : 0.075), cardBase);
    final cardBot = Color.alphaBlend(rimColor.withValues(alpha: hovered ? 0.05 : 0.025), cardBase);

    return MouseRegion(
      cursor: widget.onTap != null ? SystemMouseCursors.click : MouseCursor.defer,
      onHover: (e) => setState(() => _hoverPos = e.localPosition),
      onExit: (_) => setState(() => _hoverPos = null),
      child: GestureDetector(
        onTap: widget.onTap,
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 200),
          decoration: BoxDecoration(
            borderRadius: radius,
            gradient: LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [cardTop, cardBot],
            ),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: hovered ? 0.36 : 0.20),
                blurRadius: hovered ? 26 : 14,
                offset: const Offset(0, 8),
              ),
            ],
          ),
          child: ClipRRect(
            borderRadius: radius,
            child: CustomPaint(
              foregroundPainter: _LiquidGlassOpticalPainter(
                borderRadius: radius,
                rimColor: rimColor,
                rimOpacity: hovered ? 0.36 : 0.22,
                style: GlassSurfaceStyle.hybrid,
                lightDir: const Offset(-0.62, -0.78),
                caustic: hovered ? 0.11 : 0.06,
              ),
              child: Stack(
                children: [
                  if (hovered)
                    Positioned.fill(
                      child: IgnorePointer(
                        child: CustomPaint(
                          painter: _SpotlightPainter(pos: _hoverPos!, color: widget.accent),
                        ),
                      ),
                    ),
                  Padding(padding: widget.padding, child: widget.child),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _SpotlightPainter extends CustomPainter {
  _SpotlightPainter({required this.pos, required this.color});

  final Offset pos;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..shader = RadialGradient(
        colors: [
          color.withValues(alpha: 0.18),
          Colors.white.withValues(alpha: 0.06),
          Colors.transparent,
        ],
        stops: const [0.0, 0.45, 1.0],
      ).createShader(Rect.fromCircle(center: pos, radius: 175));
    canvas.drawRect(Offset.zero & size, paint);
  }

  @override
  bool shouldRepaint(covariant _SpotlightPainter oldDelegate) => oldDelegate.pos != pos;
}

/// 精致 3 柱动态律动条（CustomPaint + 18fps 节流绘制，0 次 Widget 重建，极低 CPU 消耗）
class MiniEqualizerBars extends StatefulWidget {
  const MiniEqualizerBars({
    super.key,
    required this.isPlaying,
    required this.color,
    this.size = 15,
  });

  final bool isPlaying;
  final Color color;
  final double size;

  @override
  State<MiniEqualizerBars> createState() => _MiniEqualizerBarsState();
}

class _MiniEqualizerBarsState extends State<MiniEqualizerBars> with SingleTickerProviderStateMixin {
  late final Ticker _ticker;
  final ValueNotifier<double> _phase = ValueNotifier<double>(0);
  int _lastTickMs = -100;

  @override
  void initState() {
    super.initState();
    _ticker = createTicker((elapsed) {
      final ms = elapsed.inMilliseconds;
      if (ms - _lastTickMs < 55) return;
      _lastTickMs = ms;
      _phase.value = ms / 1000.0;
    });
    if (widget.isPlaying) _ticker.start();
  }

  @override
  void didUpdateWidget(covariant MiniEqualizerBars oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.isPlaying && !_ticker.isActive) {
      _ticker.start();
    } else if (!widget.isPlaying && _ticker.isActive) {
      _ticker.stop();
      _phase.value = -1.0;
    }
  }

  @override
  void dispose() {
    _ticker.dispose();
    _phase.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return RepaintBoundary(
      child: SizedBox(
        width: widget.size,
        height: widget.size,
        child: CustomPaint(
          painter: _MiniEqualizerPainter(
            phase: _phase,
            isPlaying: widget.isPlaying,
            color: widget.color,
          ),
        ),
      ),
    );
  }
}

class _MiniEqualizerPainter extends CustomPainter {
  _MiniEqualizerPainter({
    required this.phase,
    required this.isPlaying,
    required this.color,
  }) : super(repaint: phase);

  final ValueNotifier<double> phase;
  final bool isPlaying;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final t = phase.value < 0 ? 0.0 : phase.value;
    final f1 = isPlaying ? (0.35 + 0.65 * math.sin(t * 6.4).abs()) : 0.28;
    final f2 = isPlaying ? (0.35 + 0.65 * math.sin(t * 7.8 + 1.4).abs()) : 0.55;
    final f3 = isPlaying ? (0.35 + 0.65 * math.sin(t * 5.6 + 2.7).abs()) : 0.35;

    final paint = Paint()..color = color;
    const barW = 2.6;
    final gap = (size.width - barW * 3) / 2;
    final factors = [f1, f2, f3];
    for (int i = 0; i < 3; i++) {
      final h = (size.height * factors[i]).clamp(3.0, size.height);
      final left = i * (barW + gap);
      canvas.drawRRect(
        RRect.fromRectAndRadius(
          Rect.fromLTWH(left, size.height - h, barW, h),
          const Radius.circular(1.5),
        ),
        paint,
      );
    }
  }

  @override
  bool shouldRepaint(covariant _MiniEqualizerPainter oldDelegate) =>
      oldDelegate.isPlaying != isPlaying || oldDelegate.color != color;
}
