import 'dart:math' as math;

/// Exact damped harmonic spring solver & motion constants ported from
/// liquidglass.onemorethink.dev (`engine.ts`, `controls/glass/physics.ts`,
/// `glass-tab-bar-motion.ts`).
class GlassSpringState {
  GlassSpringState([this.x = 0.0, this.v = 0.0]);

  double x;
  double v;

  void snap(double target) {
    x = target;
    v = 0.0;
  }
}

class GlassSpringSpec {
  const GlassSpringSpec({required this.omega, required this.zeta});

  /// Natural angular frequency (rad/s).
  final double omega;

  /// Damping ratio (< 1 bounces, 1 = critically damped).
  final double zeta;

  factory GlassSpringSpec.fromPeriod({required double response, required double damping}) {
    return GlassSpringSpec(
      omega: (2.0 * math.pi) / math.max(0.01, response),
      zeta: damping,
    );
  }
}

/// Exact spring presets from liquidglass.onemorethink.dev.
class LiquidGlassSprings {
  LiquidGlassSprings._();

  static const press = GlassSpringSpec(omega: 16.0, zeta: 0.6);
  // Out-of-phase hover wobble: width & height bounce slightly out of phase like a liquid drop.
  static const hoverX = GlassSpringSpec(omega: 17.0, zeta: 0.42);
  static const hoverY = GlassSpringSpec(omega: 12.0, zeta: 0.34);

  // ActionButton droplet separation & melting.
  static const dropletOut = GlassSpringSpec(omega: 5.4, zeta: 0.72);
  static const dropletIn = GlassSpringSpec(omega: 13.0, zeta: 0.70);

  // GlassSearch multi-droplet budding chain.
  static const budBody = GlassSpringSpec(omega: 9.0, zeta: 0.60);
  static const budOut = GlassSpringSpec(omega: 10.8, zeta: 0.75);
  static const budIn = GlassSpringSpec(omega: 26.0, zeta: 0.96);

  // Segmented control / lens travel.
  static const slide = GlassSpringSpec(omega: 14.0, zeta: 0.75);
  static const drag = GlassSpringSpec(omega: 40.0, zeta: 0.999);

  // Press glow rise / fade / spread.
  static const glowRise = GlassSpringSpec(omega: 48.0, zeta: 0.95);
  static const glowFade = GlassSpringSpec(omega: 5.8, zeta: 1.0);

  // Rubber-band pull follow & gel release.
  static final pullFollow = GlassSpringSpec.fromPeriod(response: 0.18, damping: 1.0);
  static final pullRelease = GlassSpringSpec.fromPeriod(response: 0.48, damping: 0.58);

  // Tab bar motion periods (`TAB_BAR` in glass-tab-bar-motion.ts).
  static final tabSettle = GlassSpringSpec.fromPeriod(response: 0.40, damping: 0.85);
  static final tabFollow = GlassSpringSpec.fromPeriod(response: 0.20, damping: 0.85);
  static final tabSize = GlassSpringSpec.fromPeriod(response: 0.25, damping: 1.0);
  static final tabRise = GlassSpringSpec.fromPeriod(response: 0.25, damping: 1.0);
  static final tabFade = GlassSpringSpec.fromPeriod(response: 0.40, damping: 1.0);
}

/// Steps [s] toward [target] over [dt] seconds. Returns true while still moving.
bool stepGlassSpring(
  GlassSpringState s,
  double target,
  GlassSpringSpec spec,
  double dt, {
  double unit = 1.0,
}) {
  final clampedDt = dt.clamp(0.0001, 1.0 / 24.0);
  final omega = spec.omega;
  final zeta = spec.zeta;
  final d = s.x - target;

  if (zeta > 0.9995) {
    final b = s.v + omega * d;
    final e = math.exp(-omega * clampedDt);
    s.x = target + (d + b * clampedDt) * e;
    s.v = (s.v - omega * b * clampedDt) * e;
  } else {
    final wd = omega * math.sqrt(math.max(1e-6, 1.0 - zeta * zeta));
    final b = (s.v + zeta * omega * d) / wd;
    final e = math.exp(-zeta * omega * clampedDt);
    final c = math.cos(wd * clampedDt);
    final sn = math.sin(wd * clampedDt);
    final x = (d * c + b * sn) * e;
    s.x = target + x;
    s.v = e * wd * (b * c - d * sn) - zeta * omega * x;
  }

  final scale = math.max(1.0, target.abs());
  final settled = (s.x - target).abs() * unit < 5e-4 * scale && s.v.abs() * unit < 0.01 * scale;
  if (settled) {
    s.x = target;
    s.v = 0.0;
  }
  return !settled;
}

/// Smooth soft clamp (used by GlassTabBar velocity-driven flex deformation).
double softClamp(double x, double low, double high) {
  final edge = x.clamp(low, high);
  final tail = (high - low) / 3.0;
  if (tail <= 0) return edge;
  final z = (0.55 * (x - edge)) / tail;
  final exp2z = math.exp(2.0 * z.clamp(-10.0, 10.0));
  final tanhZ = (exp2z - 1.0) / (exp2z + 1.0);
  return edge + tail * tanhZ;
}

/// Rubber-band drag resistance (from `PULL` in engine.ts).
double rubberBandPull(double delta, double maxReach, {double resistance = 0.55}) {
  if (maxReach <= 0) return 0.0;
  final absD = delta.abs();
  final scaled = (1.0 - (1.0 / ((absD * resistance / maxReach) + 1.0))) * maxReach;
  return delta >= 0 ? scaled : -scaled;
}

/// Snapshot of a resting-pill → pressed-crystal-lens morph (Switch & Slider).
class PressedLensMetrics {
  const PressedLensMetrics({
    required this.width,
    required this.height,
    required this.frost,
    required this.clear,
    required this.refraction,
    required this.dispersion,
    required this.rimIntensity,
    required this.shadowOpacity,
    required this.magnification,
  });

  final double width;
  final double height;
  final double frost;
  final double clear;
  final double refraction;
  final double dispersion;
  final double rimIntensity;
  final double shadowOpacity;
  final double magnification;

  static PressedLensMetrics compute({
    required double press,
    required double restW,
    required double restH,
    required double lensW,
    required double lensH,
    double frostAtRest = 1.0,
    double maxRefraction = 16.0,
    double maxDispersion = 0.22,
  }) {
    final p = press.clamp(-0.12, 1.15);
    final pc = press.clamp(0.0, 1.0);
    final w = restW + (lensW - restW) * p;
    final h = restH + (lensH - restH) * p;
    final frost = (frostAtRest * (1.0 - pc)).clamp(0.0, 1.0);
    final clear = 1.0 - frost;
    return PressedLensMetrics(
      width: w,
      height: h,
      frost: frost,
      clear: clear,
      refraction: (2.5 + (maxRefraction - 2.5) * pc) * (0.08 + 0.92 * clear),
      dispersion: maxDispersion * clear,
      rimIntensity: 0.55 * (0.08 + 0.92 * clear),
      shadowOpacity: 0.24 * (0.55 + 0.45 * pc) * clear,
      magnification: 0.14 * pc * clear,
    );
  }
}

/// Tab bar slot geometry.
class GlassTabSlot {
  const GlassTabSlot({required this.centerX, required this.width});

  final double centerX;
  final double width;
}

/// Velocity-driven flex deformation for lifted Tab Bar lens (`createFlex` in glass-tab-bar-motion.ts).
class GlassLensFlex {
  final GlassSpringState widthScale = GlassSpringState(1.0);
  final GlassSpringState heightScale = GlassSpringState(1.0);
  final GlassSpringState drift = GlassSpringState(0.0);

  double? _lastX;
  double _speed = 0.0;
  double _accel = 0.0;
  bool _sampled = false;
  double _since = 0.0;

  double _targetW = 1.0;
  double _targetH = 1.0;
  double _targetDrift = 0.0;
  GlassSpringSpec _spec = GlassSpringSpec.fromPeriod(response: 0.444, damping: 0.56);

  void reset() {
    _lastX = null;
    _speed = 0.0;
    _accel = 0.0;
    _sampled = false;
    _since = 0.0;
    widthScale.snap(1.0);
    heightScale.snap(1.0);
    drift.snap(0.0);
    _targetW = 1.0;
    _targetH = 1.0;
    _targetDrift = 0.0;
  }

  bool step(double dt, double x, double w, double h) {
    _since += dt;
    final drawn = x + drift.x * widthScale.x;
    if (_lastX == null || _since > 0.06) {
      _sampled = false;
      _lastX = drawn;
      _speed = 0.0;
      _accel = 0.0;
      _since = 0.0;
    } else if (_since >= 0.004) {
      final next = _lastX! + 0.3 * (drawn - _lastX!);
      final weight = _sampled ? 0.3 : 1.0;
      final nowSpeed = _speed + weight * ((next - _lastX!) / _since - _speed);
      _accel += weight * ((nowSpeed.abs() - _speed.abs()) / _since - _accel);
      _speed = nowSpeed;
      _lastX = next;
      _sampled = true;
      _since = 0.0;
    }

    final a = stepGlassSpring(widthScale, _targetW, _spec, dt, unit: w);
    final b = stepGlassSpring(heightScale, _targetH, _spec, dt, unit: h);
    final c = stepGlassSpring(drift, _targetDrift, _spec, dt);

    final t = ((math.min(w, h) - 37.0) / 33.0).clamp(0.0, 1.0);
    final room = 10.0 + 60.0 * t;
    final low = 0.90 - 0.12 * t;
    final high = 1.12 + 0.05 * t;
    final push = _accel.abs() < 0.001 ? 0.0 : (_accel / (2200.0 + 500.0 * t)).clamp(-1.4, 1.4);
    final widest = math.min(high, 1.0 + room / math.max(1.0, w));
    final thinnest = math.max(low, 1.0 - room / math.max(1.0, h));

    final sx = softClamp(1.0 + push * (widest - 1.0), math.max(low, 1.0 - room / math.max(1.0, w)), widest);
    final sy = softClamp(1.0 + push * (thinnest - 1.0), thinnest, math.min(high, 1.0 + room / math.max(1.0, h)));

    _targetW = sx;
    _targetH = sy;
    _targetDrift = (((1.0 - sx) * w) / 2.0) * (_speed < -0.001 ? -1.0 : 1.0);
    _spec = GlassSpringSpec.fromPeriod(response: 0.444 + 0.056 * t, damping: 0.56 + 0.34 * t);

    return a || b || c || (sx - widthScale.x).abs() > 1e-4 || (sy - heightScale.x).abs() > 1e-4;
  }
}

/// Complete GlassTabBar spring motion controller (ported from `createTabBarMotion`).
class GlassTabBarMotion {
  GlassTabBarMotion({
    required double barWidth,
    required double barHeight,
    required List<GlassTabSlot> slots,
    required int selectedIndex,
  })  : _slots = slots,
        _selected = selectedIndex.clamp(0, math.max(0, slots.length - 1)).toInt() {
    _barWidth = barWidth;
    _barHeight = barHeight;
    _x.snap(_centerOf(_selected));
    _w.snap(_widthOf(_selected));
    _goalX = _x.x;
    _goalW = _w.x;
  }

  static const double liftExtra = 14.0;
  static const double hangSeconds = 0.20;
  static const double nearThreshold = 8.0;
  static const double maxPullPx = 18.0;

  late double _barWidth;
  late double _barHeight;
  List<GlassTabSlot> _slots;
  int _selected;

  final GlassSpringState _x = GlassSpringState();
  final GlassSpringState _w = GlassSpringState();
  double _goalX = 0.0;
  double _goalW = 60.0;
  GlassSpringSpec _moveSpec = LiquidGlassSprings.tabSettle;

  final GlassSpringState _lift = GlassSpringState(0.0);
  final GlassSpringState _clear = GlassSpringState(0.0);
  bool _raised = false;
  double _raisedFor = 0.0;
  bool _lowering = false;
  bool _arriving = false;

  final GlassLensFlex _flex = GlassLensFlex();
  bool _bending = false;

  final GlassSpringState _barGrow = GlassSpringState(1.0);
  final GlassSpringState _barPullX = GlassSpringState(0.0);
  final GlassSpringState _barPullY = GlassSpringState(0.0);
  final GlassSpringState _barStrain = GlassSpringState(0.0);
  double _targetGrow = 1.0;
  double _targetPullX = 0.0;
  double _targetPullY = 0.0;
  double _targetStrain = 0.0;

  bool _held = false;
  int _holdIndex = 0;
  int _overIndex = 0;
  double _startX = 0.0;
  double _startY = 0.0;
  bool _dragged = false;

  int get selectedIndex => _selected;
  int get hoveredIndex => _held ? _overIndex : _selected;
  bool get isHeld => _held;

  double get lensCenterX => _x.x + _flex.drift.x * _flex.widthScale.x;
  double get lensWidth => (_w.x + liftExtra * _lift.x) * _flex.widthScale.x;
  double get lensHeightScale => _flex.heightScale.x;
  double get lensGrowPx => liftExtra * _lift.x;
  double get lensUp => _clear.x.clamp(0.0, 1.0);
  double get lensSize => _lift.x.clamp(0.0, 1.15);

  double get barScaleX => math.max(0.85, _barGrow.x + _barStrain.x);
  double get barScaleY => math.max(0.85, _barGrow.x - _barStrain.x);
  double get barOffsetX => _barPullX.x * barScaleX;
  double get barOffsetY => _barPullY.x * barScaleY;

  double _centerOf(int i) =>
      (i >= 0 && i < _slots.length) ? _slots[i].centerX : _barWidth / 2.0;
  double _widthOf(int i) =>
      (i >= 0 && i < _slots.length) ? _slots[i].width : _barHeight;

  int _tabAt(double px) {
    for (int i = 0; i < _slots.length; i++) {
      final s = _slots[i];
      if (px >= s.centerX - s.width / 2 && px <= s.centerX + s.width / 2) {
        return i;
      }
    }
    return _nearest(px);
  }

  int _nearest(double px) {
    if (_slots.isEmpty) return 0;
    int best = 0;
    double bestDist = (_slots[0].centerX - px).abs();
    for (int i = 1; i < _slots.length; i++) {
      final d = (_slots[i].centerX - px).abs();
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  }

  void updateLayout(double width, double height, List<GlassTabSlot> slots) {
    _barWidth = width;
    _barHeight = height;
    _slots = slots;
    if (!_held) {
      _goalX = _centerOf(_selected);
      _goalW = _widthOf(_selected);
      if (!_raised && !_arriving && !_lowering) {
        _x.snap(_goalX);
        _w.snap(_goalW);
      }
    }
  }

  void selectExternal(int index, {bool liftLens = true}) {
    final clamped = index.clamp(0, math.max(0, _slots.length - 1)).toInt();
    if (_held || clamped == _selected) return;
    _selected = clamped;
    _goalX = _centerOf(clamped);
    _goalW = _widthOf(clamped);
    _moveSpec = LiquidGlassSprings.tabSettle;
    if (liftLens) {
      _raised = true;
      _raisedFor = 0.0;
      _arriving = (_x.x - _goalX).abs() >= nearThreshold;
      _lowering = !_arriving;
    }
  }

  void press(double localX, double localY) {
    if (_slots.isEmpty) return;
    final i = _tabAt(localX);
    _arriving = false;
    _lowering = false;
    _held = true;
    _holdIndex = i;
    _overIndex = i;
    _startX = localX;
    _startY = localY;
    _dragged = false;
    _goalX = _centerOf(i);
    _goalW = _widthOf(i);
    _moveSpec = LiquidGlassSprings.tabSettle;
    _raised = true;
    _raisedFor = 0.0;
    _updatePull(localX, localY);
  }

  void move(double localX, double localY) {
    if (!_held || _slots.isEmpty) return;
    final dx = localX - _startX;
    _overIndex = _tabAt(localX);
    _updatePull(localX, localY);
    if (dx.abs() < 2.0 && !_dragged) return;
    _dragged = true;
    final half = _widthOf(_overIndex) / 2.0;
    final target = (_centerOf(_holdIndex) + dx).clamp(half, math.max(half, _barWidth - half)).toDouble();
    _goalX = target;
    _goalW = _widthOf(_overIndex);
    _moveSpec = LiquidGlassSprings.tabFollow;
  }

  int release({bool commit = true}) {
    if (!_held) return _selected;
    final over = _overIndex;
    _held = false;
    _targetGrow = 1.0;
    _targetPullX = 0.0;
    _targetPullY = 0.0;
    _targetStrain = 0.0;
    if (commit && over >= 0 && over < _slots.length) {
      _selected = over;
    }
    _goalX = _centerOf(_selected);
    _goalW = _widthOf(_selected);
    _moveSpec = LiquidGlassSprings.tabSettle;
    _arriving = (_x.x - _goalX).abs() >= nearThreshold;
    _lowering = !_arriving;
    return _selected;
  }

  void _updatePull(double px, double py) {
    final longSide = math.max(_barWidth, _barHeight);
    final growScale = longSide > 0 ? 1.0 + (10.0 / longSide).clamp(0.015, 0.045) : 1.02;

    double along(double now, double start, double length) {
      final way = now - start;
      final inside = now.clamp(0.0, length) - start.clamp(0.0, length);
      final effective = way.abs() - 0.78 * inside.abs();
      final norm = (effective / math.max(300.0, length * 3.2)).clamp(0.0, maxPullPx / math.max(1.0, length));
      return way >= 0 ? norm : -norm;
    }

    final dx = along(px, _startX, _barWidth);
    final dy = along(py, _startY, _barHeight);
    _targetGrow = growScale;
    _targetPullX = dx * _barWidth;
    _targetPullY = dy * _barHeight;
    _targetStrain = (dx.abs() - dy.abs()).clamp(-0.04, 0.04);
  }

  bool step(double dt) {
    final a = stepGlassSpring(_x, _goalX, _moveSpec, dt);
    final b = stepGlassSpring(_w, _goalW, LiquidGlassSprings.tabSize, dt);

    if (_arriving && (_x.x - _goalX).abs() < nearThreshold) {
      _arriving = false;
      _lowering = true;
    }
    _raisedFor += dt;
    if (_lowering && _raisedFor >= hangSeconds) {
      _raised = false;
      _lowering = false;
    }

    final c = stepGlassSpring(_lift, _raised ? 1.0 : 0.0, LiquidGlassSprings.tabRise, dt, unit: liftExtra);
    final d = stepGlassSpring(
      _clear,
      _raised ? 1.0 : 0.0,
      _raised ? LiquidGlassSprings.tabRise : LiquidGlassSprings.tabFade,
      dt,
      unit: 2.0,
    );

    final barSpec = _held
        ? GlassSpringSpec.fromPeriod(response: 0.28, damping: 0.65)
        : GlassSpringSpec.fromPeriod(response: 0.38, damping: 0.48);
    final e = stepGlassSpring(_barGrow, _targetGrow, barSpec, dt, unit: _barWidth);
    final f = stepGlassSpring(_barPullX, _targetPullX, barSpec, dt);
    final g = stepGlassSpring(_barPullY, _targetPullY, barSpec, dt);
    final h = stepGlassSpring(_barStrain, _targetStrain, barSpec, dt, unit: _barWidth);

    if (_raised || c || d || _bending) {
      _bending = _flex.step(
        dt,
        _x.x,
        _goalW + (_raised ? liftExtra : 0.0),
        (_barHeight - 8.0) + (_raised ? liftExtra : 0.0),
      );
    } else {
      _flex.reset();
    }

    return a || b || c || d || e || f || g || h || _bending || _arriving || _lowering || _held;
  }
}
