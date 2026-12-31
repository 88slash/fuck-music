import 'package:flutter/material.dart';

/// 性能与画质档位（针对低端安卓设备深度优化）
enum PerformanceTier {
  auto('auto', '智能自适应', '自动识别手机内存与核心，低端机自动降载保满帧'),
  ultraFast('ultra_fast', '极速流畅', '零实时模糊/零着色器/极速首帧，千元机也能丝滑不发热'),
  flagship('flagship', '旗舰全效', '开启全屏流光着色器、实时液态模糊与歌词景深特效');

  const PerformanceTier(this.id, this.label, this.description);
  final String id;
  final String label;
  final String description;

  static PerformanceTier fromId(String? id) {
    return PerformanceTier.values.firstWhere(
      (t) => t.id == id,
      orElse: () => PerformanceTier.auto,
    );
  }
}

/// 6 套旗舰级全局播放器视觉主题（在设置页可视化实时热切，联动背景氛围、玻璃材质、折射描边与强调色）
enum PlayerVisualTheme {
  auroraAdaptive(
    id: 'aurora_adaptive',
    label: '极光流光',
    subtitle: '封面取色 · 液态玻璃',
    badge: '自适应',
    icon: Icons.auto_awesome_rounded,
    scaffoldColor: Color(0xFF090A10),
    glassTint: Color(0xFF141624),
    rimTint: Color(0xFFFFFFFF),
    previewColors: [Color(0xFFFA2D48), Color(0xFF4F46E5), Color(0xFF141624)],
    usesCoverAccent: true,
    darkenOverlay: 0.34,
  ),
  obsidianGold(
    id: 'obsidian_gold',
    label: '黑曜鎏金',
    subtitle: '殿堂音响 · 香槟金边',
    badge: 'Hi-Fi',
    icon: Icons.workspace_premium_rounded,
    scaffoldColor: Color(0xFF070709),
    glassTint: Color(0xFF15120D),
    rimTint: Color(0xFFF3D289),
    previewColors: [Color(0xFFE8C06A), Color(0xFF6B4C1E), Color(0xFF0B0A08)],
    usesCoverAccent: false,
    darkenOverlay: 0.30,
  ),
  cyberNeon(
    id: 'cyber_neon',
    label: '赛博脉冲',
    subtitle: '电光青粉 · 午夜霓虹',
    badge: '电音',
    icon: Icons.bolt_rounded,
    scaffoldColor: Color(0xFF070514),
    glassTint: Color(0xFF130E29),
    rimTint: Color(0xFF38F9E4),
    previewColors: [Color(0xFF00F5D4), Color(0xFFFF2A85), Color(0xFF12082A)],
    usesCoverAccent: false,
    darkenOverlay: 0.28,
  ),
  nordicGlacier(
    id: 'nordic_glacier',
    label: '冰川极夜',
    subtitle: '极地青绿 · 冰晶磨砂',
    badge: '清透',
    icon: Icons.ac_unit_rounded,
    scaffoldColor: Color(0xFF050C14),
    glassTint: Color(0xFF0D1D2C),
    rimTint: Color(0xFF8BE9FD),
    previewColors: [Color(0xFF38BDF8), Color(0xFF2DD4BF), Color(0xFF0A1929)],
    usesCoverAccent: false,
    darkenOverlay: 0.30,
  ),
  warmVinylCafe(
    id: 'warm_vinyl_cafe',
    label: '焦糖唱片',
    subtitle: '模拟暖棕 · 护眼黑胶',
    badge: '暖调',
    icon: Icons.local_cafe_rounded,
    scaffoldColor: Color(0xFF0F0907),
    glassTint: Color(0xFF1F140E),
    rimTint: Color(0xFFF6C28B),
    previewColors: [Color(0xFFF59E0B), Color(0xFFC25934), Color(0xFF1A0F0A)],
    usesCoverAccent: false,
    darkenOverlay: 0.32,
  ),
  oledPureInk(
    id: 'oled_pure_ink',
    label: '纯粹 OLED',
    subtitle: '零灰纯黑 · 极致省电',
    badge: '纯黑',
    icon: Icons.dark_mode_rounded,
    scaffoldColor: Color(0xFF000000),
    glassTint: Color(0xFF0A0A0D),
    rimTint: Color(0xFFD4D8E8),
    previewColors: [Color(0xFFFA2D48), Color(0xFF1F222C), Color(0xFF000000)],
    usesCoverAccent: true,
    darkenOverlay: 0.0,
  );

  const PlayerVisualTheme({
    required this.id,
    required this.label,
    required this.subtitle,
    required this.badge,
    required this.icon,
    required this.scaffoldColor,
    required this.glassTint,
    required this.rimTint,
    required this.previewColors,
    required this.usesCoverAccent,
    required this.darkenOverlay,
  });

  final String id;
  final String label;
  final String subtitle;
  final String badge;
  final IconData icon;
  final Color scaffoldColor;
  final Color glassTint;
  final Color rimTint;
  final List<Color> previewColors;
  final bool usesCoverAccent;
  final double darkenOverlay;

  static PlayerVisualTheme fromId(String? id) {
    return PlayerVisualTheme.values.firstWhere(
      (t) => t.id == id,
      orElse: () => PlayerVisualTheme.auroraAdaptive,
    );
  }

  /// 将动态封面色板与当前主题视觉签名融合，既保持鲜明主题质感又随曲目微微呼吸
  DynamicPalette resolvePalette(DynamicPalette cover) {
    switch (this) {
      case PlayerVisualTheme.auroraAdaptive:
        return cover;
      case PlayerVisualTheme.oledPureInk:
        return DynamicPalette(
          primary: const Color(0xFF000000),
          secondary: Color.lerp(const Color(0xFF000000), cover.secondary, 0.16)!,
          tertiary: const Color(0xFF000000),
          quaternary: const Color(0xFF000000),
          accent: cover.accent,
        );
      case PlayerVisualTheme.obsidianGold:
        const base = DynamicPalette(
          primary: Color(0xFF1E170C),
          secondary: Color(0xFF473315),
          tertiary: Color(0xFF12100E),
          quaternary: Color(0xFF060608),
          accent: Color(0xFFE8C06A),
        );
        return DynamicPalette(
          primary: Color.lerp(base.primary, cover.primary, 0.16)!,
          secondary: Color.lerp(base.secondary, cover.secondary, 0.14)!,
          tertiary: base.tertiary,
          quaternary: base.quaternary,
          accent: base.accent,
        );
      case PlayerVisualTheme.cyberNeon:
        const base = DynamicPalette(
          primary: Color(0xFF280D3C),
          secondary: Color(0xFF0C3B4E),
          tertiary: Color(0xFF3E0F3A),
          quaternary: Color(0xFF070514),
          accent: Color(0xFF00F5D4),
        );
        return DynamicPalette(
          primary: Color.lerp(base.primary, cover.primary, 0.14)!,
          secondary: Color.lerp(base.secondary, cover.secondary, 0.14)!,
          tertiary: base.tertiary,
          quaternary: base.quaternary,
          accent: base.accent,
        );
      case PlayerVisualTheme.nordicGlacier:
        const base = DynamicPalette(
          primary: Color(0xFF0B253A),
          secondary: Color(0xFF10495E),
          tertiary: Color(0xFF0B2F34),
          quaternary: Color(0xFF050C14),
          accent: Color(0xFF38BDF8),
        );
        return DynamicPalette(
          primary: Color.lerp(base.primary, cover.primary, 0.14)!,
          secondary: Color.lerp(base.secondary, cover.secondary, 0.14)!,
          tertiary: base.tertiary,
          quaternary: base.quaternary,
          accent: base.accent,
        );
      case PlayerVisualTheme.warmVinylCafe:
        const base = DynamicPalette(
          primary: Color(0xFF2D1910),
          secondary: Color(0xFF562B16),
          tertiary: Color(0xFF1C120E),
          quaternary: Color(0xFF0F0907),
          accent: Color(0xFFF59E0B),
        );
        return DynamicPalette(
          primary: Color.lerp(base.primary, cover.primary, 0.15)!,
          secondary: Color.lerp(base.secondary, cover.secondary, 0.15)!,
          tertiary: base.tertiary,
          quaternary: base.quaternary,
          accent: base.accent,
        );
    }
  }
}

/// 10 套可实时切换的旗舰级歌词视觉风格
enum LyricVisualStyle {
  amllFluid('AMLL 流体', 'AMLL 流体弹簧', '弹簧波浪 · 景深扫光', Icons.waves_rounded),
  vinylRecord('黑胶唱机', '黑胶唱片同步', '旋转黑胶 · 唱臂起落', Icons.album_rounded),
  kineticStage('巨幕舞台', '巨幕动态排版', 'MV 巨幕 · 节拍缩放', Icons.auto_awesome_motion_rounded),
  karaokeCenter('卡拉OK', '卡拉OK 居中', '零模糊锐利 · 双色跟唱', Icons.mic_external_on_rounded),
  editorialPoster('杂志海报', '杂志海报排版', '内页质感 · 序号水印', Icons.article_outlined),
  studioTimecode('母带时间轴', '母带时间轴', '等宽时间码 · LED 游标', Icons.graphic_eq_rounded),
  cinemaSubtitle('电影银幕', '宽银幕电影字幕', '2.39:1 遮幅 · 影院双语', Icons.movie_filter_rounded),
  neonGlow('赛博霓虹', '赛博霓虹光晕', '双层霓虹 · 脉冲光轨', Icons.flare_rounded),
  glassCardFlow('液态浮卡', '液态玻璃浮卡', '空间棱镜卡 · 聚焦扫光', Icons.view_agenda_rounded),
  zenVertical('诗笺竖排', '东方诗笺竖排', '横向卷轴 · 竖行朱印', Icons.menu_book_rounded);

  const LyricVisualStyle(this.shortLabel, this.label, this.description, this.icon);
  final String shortLabel;
  final String label;
  final String description;
  final IconData icon;
}

/// 播放循环模式
enum PlayLoopMode {
  listLoop('列表循环'),
  singleLoop('单曲循环'),
  shuffle('随机播放');

  const PlayLoopMode(this.label);
  final String label;
}

/// 音质档位（与后端 QUALITY_ORDER 一致）
enum AudioQuality {
  q128('128k', '标准 128k'),
  q192('192k', '较高 192k'),
  q320('320k', '极高 320k'),
  flac('flac', '无损 FLAC'),
  hires('hires', 'Hi-Res');

  const AudioQuality(this.code, this.label);
  final String code;
  final String label;

  static AudioQuality fromCode(String? code) {
    return AudioQuality.values.firstWhere(
      (q) => q.code == code,
      orElse: () => AudioQuality.q320,
    );
  }
}

/// 动态封面取色 4 主色调色板，驱动全屏流光背景与点缀色
@immutable
class DynamicPalette {
  const DynamicPalette({
    required this.primary,
    required this.secondary,
    required this.tertiary,
    required this.quaternary,
    required this.accent,
  });

  final Color primary;
  final Color secondary;
  final Color tertiary;
  final Color quaternary;
  final Color accent;

  static const DynamicPalette defaultAurora = DynamicPalette(
    primary: Color(0xFF1F1218),
    secondary: Color(0xFF3A1624),
    tertiary: Color(0xFF161826),
    quaternary: Color(0xFF0A0B0F),
    accent: Color(0xFFFA2D48),
  );

  static DynamicPalette lerp(DynamicPalette a, DynamicPalette b, double t) {
    return DynamicPalette(
      primary: Color.lerp(a.primary, b.primary, t) ?? b.primary,
      secondary: Color.lerp(a.secondary, b.secondary, t) ?? b.secondary,
      tertiary: Color.lerp(a.tertiary, b.tertiary, t) ?? b.tertiary,
      quaternary: Color.lerp(a.quaternary, b.quaternary, t) ?? b.quaternary,
      accent: Color.lerp(a.accent, b.accent, t) ?? b.accent,
    );
  }
}
