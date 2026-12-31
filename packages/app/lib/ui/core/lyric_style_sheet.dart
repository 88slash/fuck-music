import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../data/repositories/app_config_repository.dart';
import '../../domain/models/app_theme_mode.dart';
import 'liquid_glass.dart';
import 'liquid_glass_kit.dart';
import 'motion_physics.dart';

/// 弹出液态玻璃「歌词样式工坊」面板：
/// 支持 10 套风格实时点击热切（带微缩视觉预览图）、字号/模糊/对齐/双语译文/时间轴微调。
Future<void> showLyricStyleStudio(
  BuildContext context, {
  required AppConfigRepository config,
  required Color accentColor,
}) {
  return showModalBottomSheet<void>(
    context: context,
    backgroundColor: Colors.transparent,
    isScrollControlled: true,
    barrierColor: Colors.black.withValues(alpha: 0.45),
    builder: (_) => _LyricStyleStudioSheet(
      config: config,
      accentColor: accentColor,
    ),
  );
}

class _LyricStyleStudioSheet extends StatelessWidget {
  const _LyricStyleStudioSheet({
    required this.config,
    required this.accentColor,
  });

  final AppConfigRepository config;
  final Color accentColor;

  static const _fontPresets = [
    (0.86, '小'),
    (1.0, '标准'),
    (1.16, '大'),
    (1.30, '特大'),
  ];

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: config,
      builder: (context, _) {
        final screenSize = MediaQuery.sizeOf(context);
        final isWide = screenSize.width >= 720;

        return SafeArea(
          top: false,
          child: Center(
            heightFactor: 1.0,
            child: ConstrainedBox(
              constraints: BoxConstraints(
                maxWidth: 720,
                maxHeight: screenSize.height * 0.84,
              ),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
                child: LiquidGlassSurface(
                  borderRadius: BorderRadius.circular(26),
                  blur: 38,
                  tint: const Color(0xFF121420),
                  opacity: 0.62,
                  borderOpacity: 0.24,
                  lowPower: config.effectiveLowPower,
                  padding: const EdgeInsets.fromLTRB(20, 14, 20, 18),
                  child: SingleChildScrollView(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Center(
                          child: Container(
                            width: 38,
                            height: 4,
                            decoration: BoxDecoration(
                              borderRadius: BorderRadius.circular(2),
                              color: Colors.white.withValues(alpha: 0.24),
                            ),
                          ),
                        ),
                        const SizedBox(height: 14),
                        Row(
                          children: [
                            Icon(Icons.auto_awesome_rounded, color: accentColor, size: 19),
                            const SizedBox(width: 8),
                            const Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    '歌词舞台工坊',
                                    style: TextStyle(
                                      color: Colors.white,
                                      fontSize: 16.5,
                                      fontWeight: FontWeight.w800,
                                      letterSpacing: -0.3,
                                    ),
                                  ),
                                  Text(
                                    '10 套可实时切换的视觉引擎 · 点选即刻生效',
                                    style: TextStyle(color: Colors.white54, fontSize: 11.5),
                                  ),
                                ],
                              ),
                            ),
                            IconButton(
                              visualDensity: VisualDensity.compact,
                              icon: const Icon(Icons.close_rounded, color: Colors.white60, size: 20),
                              onPressed: () => Navigator.of(context).pop(),
                            ),
                          ],
                        ),
                        const SizedBox(height: 14),

                        // 10 套歌词视觉风格卡片网格（带微缩示意预览）
                        GridView.builder(
                          padding: EdgeInsets.zero,
                          shrinkWrap: true,
                          physics: const NeverScrollableScrollPhysics(),
                          itemCount: LyricVisualStyle.values.length,
                          gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                            crossAxisCount: isWide ? 3 : 2,
                            mainAxisSpacing: 10,
                            crossAxisSpacing: 10,
                            childAspectRatio: isWide ? 1.48 : 1.38,
                          ),
                          itemBuilder: (_, idx) {
                            final style = LyricVisualStyle.values[idx];
                            final selected = config.lyricStyle == style;
                            return _StylePreviewCard(
                              style: style,
                              selected: selected,
                              accentColor: accentColor,
                              onTap: () {
                                HapticFeedback.selectionClick();
                                config.setLyricStyle(style);
                              },
                            );
                          },
                        ),

                        const SizedBox(height: 16),
                        Divider(height: 1, color: Colors.white.withValues(alpha: 0.08)),
                        const SizedBox(height: 14),

                        // 精细排版控制：液态玻璃滑动透镜字号切换 + 快捷开关 + 组合时间微调
                        Row(
                          children: [
                            const Text(
                              '字号大小',
                              style: TextStyle(
                                color: Colors.white70,
                                fontSize: 12.5,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                            const Spacer(),
                            GlassTabs<double>(
                              value: _fontPresets.reduce(
                                (a, b) => (config.lyricFontScale - a.$1).abs() <=
                                        (config.lyricFontScale - b.$1).abs()
                                    ? a
                                    : b,
                              ).$1,
                              accent: accentColor,
                              height: 32,
                              onChanged: config.setLyricFontScale,
                              options: [
                                for (final preset in _fontPresets)
                                  GlassTabOption(value: preset.$1, label: preset.$2),
                              ],
                            ),
                          ],
                        ),

                        const SizedBox(height: 12),

                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: [
                            GlassButton(
                              icon: Icons.translate_rounded,
                              label: '双语译文',
                              size: GlassButtonSize.sm,
                              style: config.lyricShowTranslation
                                  ? GlassSurfaceStyle.tinted
                                  : GlassSurfaceStyle.hybrid,
                              tintColor: config.lyricShowTranslation ? accentColor : null,
                              onTap: () => config.setLyricShowTranslation(!config.lyricShowTranslation),
                            ),
                            GlassButton(
                              icon: Icons.blur_on_rounded,
                              label: '景深模糊',
                              size: GlassButtonSize.sm,
                              style: config.lyricBlurEnabled
                                  ? GlassSurfaceStyle.tinted
                                  : GlassSurfaceStyle.hybrid,
                              tintColor: config.lyricBlurEnabled ? accentColor : null,
                              onTap: () => config.setLyricBlurEnabled(!config.lyricBlurEnabled),
                            ),
                            GlassButton(
                              icon: config.lyricAlignCenter
                                  ? Icons.format_align_center_rounded
                                  : Icons.format_align_left_rounded,
                              label: config.lyricAlignCenter ? '居中排版' : '左对齐',
                              size: GlassButtonSize.sm,
                              style: config.lyricAlignCenter
                                  ? GlassSurfaceStyle.tinted
                                  : GlassSurfaceStyle.hybrid,
                              tintColor: config.lyricAlignCenter ? accentColor : null,
                              onTap: () => config.setLyricAlignCenter(!config.lyricAlignCenter),
                            ),
                          ],
                        ),

                        const SizedBox(height: 12),

                        // 歌词时间轴微调（统一液态玻璃按钮组 GlassButtonGroup）
                        Row(
                          children: [
                            const Text(
                              '歌词时间微调',
                              style: TextStyle(
                                color: Colors.white70,
                                fontSize: 12.5,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                            const Spacer(),
                            GlassButtonGroup(
                              height: 32,
                              children: [
                                GlassButtonGroupItem(
                                  label: '-0.25s',
                                  onTap: () => config.setLyricOffsetMs(config.lyricOffsetMs - 250),
                                ),
                                const GlassButtonGroupSeparator(height: 13),
                                GlassButtonGroupItem(
                                  label: config.lyricOffsetMs == 0
                                      ? '0.00s'
                                      : '${config.lyricOffsetMs > 0 ? '+' : ''}${(config.lyricOffsetMs / 1000).toStringAsFixed(2)}s',
                                  active: config.lyricOffsetMs != 0,
                                  activeColor: accentColor,
                                  onTap: () => config.setLyricOffsetMs(0),
                                ),
                                const GlassButtonGroupSeparator(height: 13),
                                GlassButtonGroupItem(
                                  label: '+0.25s',
                                  onTap: () => config.setLyricOffsetMs(config.lyricOffsetMs + 250),
                                ),
                              ],
                            ),
                          ],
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
    );
  }
}

class _StylePreviewCard extends StatelessWidget {
  const _StylePreviewCard({
    required this.style,
    required this.selected,
    required this.accentColor,
    required this.onTap,
  });

  final LyricVisualStyle style;
  final bool selected;
  final Color accentColor;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return TactilePress(
      onTap: onTap,
      pressedScale: 0.96,
      child: LiquidGlassSurface(
        borderRadius: BorderRadius.circular(17),
        style: selected ? GlassSurfaceStyle.tinted : GlassSurfaceStyle.hybrid,
        tint: selected ? accentColor : const Color(0xFF141828),
        customRimColor: selected ? accentColor : Colors.white,
        opacity: selected ? 0.22 : 0.20,
        borderOpacity: selected ? 0.68 : 0.24,
        blur: 0,
        showShadow: selected,
        padding: const EdgeInsets.all(11),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            // 微缩视觉构图示意
            Expanded(
              child: Container(
                width: double.infinity,
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(10),
                  color: Colors.black.withValues(alpha: 0.34),
                ),
                child: _buildMiniSchematic(),
              ),
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Icon(
                  style.icon,
                  size: 14,
                  color: selected ? accentColor : Colors.white60,
                ),
                const SizedBox(width: 5),
                Expanded(
                  child: Text(
                    style.label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      color: Colors.white,
                      fontSize: 12.2,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                if (selected)
                  Icon(Icons.check_circle_rounded, size: 14, color: accentColor),
              ],
            ),
            const SizedBox(height: 2),
            Text(
              style.description,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: Colors.white.withValues(alpha: 0.48),
                fontSize: 10,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildMiniSchematic() {
    Widget bar(double widthFactor, {double h = 4, Color? color}) => FractionallySizedBox(
          widthFactor: widthFactor,
          child: Container(
            height: h,
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(3),
              color: color ?? Colors.white.withValues(alpha: 0.24),
            ),
          ),
        );

    return switch (style) {
      LyricVisualStyle.amllFluid => Column(
          mainAxisAlignment: MainAxisAlignment.center,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            bar(0.55, h: 3.2, color: Colors.white.withValues(alpha: 0.16)),
            const SizedBox(height: 5),
            bar(0.92, h: 5.5, color: Colors.white),
            const SizedBox(height: 3.5),
            bar(0.62, h: 3, color: accentColor.withValues(alpha: 0.65)),
            const SizedBox(height: 5),
            bar(0.70, h: 3.2, color: Colors.white.withValues(alpha: 0.18)),
          ],
        ),
      LyricVisualStyle.vinylRecord => Row(
          children: [
            Container(
              width: 30,
              height: 30,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: const Color(0xFF14151B),
                border: Border.all(color: Colors.white24, width: 1),
              ),
              child: Center(
                child: Container(
                  width: 11,
                  height: 11,
                  decoration: BoxDecoration(shape: BoxShape.circle, color: accentColor),
                ),
              ),
            ),
            const SizedBox(width: 9),
            Expanded(
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  bar(0.75, h: 3, color: Colors.white24),
                  const SizedBox(height: 5),
                  bar(0.95, h: 5, color: Colors.white),
                  const SizedBox(height: 5),
                  bar(0.65, h: 3, color: Colors.white24),
                ],
              ),
            ),
          ],
        ),
      LyricVisualStyle.kineticStage => Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            bar(0.45, h: 2.5, color: Colors.white12),
            const SizedBox(height: 6),
            bar(0.88, h: 8, color: Colors.white),
            const SizedBox(height: 4),
            bar(0.36, h: 2.5, color: accentColor),
            const SizedBox(height: 6),
            bar(0.48, h: 2.5, color: Colors.white24),
          ],
        ),
      LyricVisualStyle.karaokeCenter => Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            bar(0.55, h: 3, color: Colors.white24),
            const SizedBox(height: 5),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(6),
                color: accentColor.withValues(alpha: 0.24),
              ),
              child: bar(0.86, h: 4.5, color: Colors.white),
            ),
            const SizedBox(height: 5),
            bar(0.52, h: 3, color: Colors.white24),
          ],
        ),
      LyricVisualStyle.editorialPoster => Stack(
          children: [
            Positioned(
              right: 2,
              bottom: -2,
              child: Text(
                '04',
                style: TextStyle(
                  color: Colors.white.withValues(alpha: 0.14),
                  fontSize: 24,
                  fontWeight: FontWeight.w900,
                  height: 1,
                ),
              ),
            ),
            Row(
              children: [
                Container(width: 2, height: 22, color: accentColor),
                const SizedBox(width: 7),
                Expanded(
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      bar(0.38, h: 2.4, color: accentColor.withValues(alpha: 0.75)),
                      const SizedBox(height: 4),
                      bar(0.85, h: 5.5, color: Colors.white),
                      const SizedBox(height: 4),
                      bar(0.58, h: 2.6, color: Colors.white38),
                    ],
                  ),
                ),
              ],
            ),
          ],
        ),
      LyricVisualStyle.studioTimecode => Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Row(
              children: [
                Text('[01:12]', style: TextStyle(fontFamily: 'monospace', fontSize: 7.5, color: accentColor)),
                const SizedBox(width: 6),
                Expanded(child: bar(0.9, h: 4.5, color: Colors.white)),
              ],
            ),
            const SizedBox(height: 5),
            Row(
              children: [
                const Text('[01:16]', style: TextStyle(fontFamily: 'monospace', fontSize: 7.5, color: Colors.white30)),
                const SizedBox(width: 6),
                Expanded(child: bar(0.68, h: 3.2, color: Colors.white24)),
              ],
            ),
          ],
        ),
      LyricVisualStyle.cinemaSubtitle => Column(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Container(height: 5, width: double.infinity, color: Colors.black),
            Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                bar(0.84, h: 4.2, color: const Color(0xFFFAF6EC)),
                const SizedBox(height: 3),
                bar(0.54, h: 2.6, color: const Color(0xFFF0E4C8).withValues(alpha: 0.65)),
              ],
            ),
            Container(
              height: 5,
              width: double.infinity,
              color: Colors.black,
              alignment: Alignment.centerLeft,
              child: FractionallySizedBox(
                widthFactor: 0.62,
                child: Container(height: 1.5, color: accentColor),
              ),
            ),
          ],
        ),
      LyricVisualStyle.neonGlow => Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            bar(0.48, h: 2.6, color: accentColor.withValues(alpha: 0.25)),
            const SizedBox(height: 5),
            Container(
              height: 5.2,
              width: 72,
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(3),
                color: Colors.white,
                boxShadow: [
                  BoxShadow(color: accentColor.withValues(alpha: 0.9), blurRadius: 8),
                ],
              ),
            ),
            const SizedBox(height: 4),
            Container(
              height: 2,
              width: 52,
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(2),
                gradient: LinearGradient(colors: [accentColor, const Color(0xFFFF2A85)]),
              ),
            ),
            const SizedBox(height: 5),
            bar(0.46, h: 2.6, color: accentColor.withValues(alpha: 0.25)),
          ],
        ),
      LyricVisualStyle.glassCardFlow => Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            bar(0.45, h: 2.4, color: Colors.white12),
            const SizedBox(height: 4),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 5),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(7),
                gradient: LinearGradient(
                  colors: [
                    Colors.white.withValues(alpha: 0.16),
                    accentColor.withValues(alpha: 0.22),
                  ],
                ),
                border: Border.all(color: Colors.white.withValues(alpha: 0.34), width: 0.6),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  bar(0.88, h: 4, color: Colors.white),
                  const SizedBox(height: 3),
                  bar(0.55, h: 2, color: accentColor),
                ],
              ),
            ),
            const SizedBox(height: 4),
            bar(0.5, h: 2.4, color: Colors.white12),
          ],
        ),
      LyricVisualStyle.zenVertical => Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Container(width: 2.5, height: 22, color: Colors.white12),
            const SizedBox(width: 7),
            Container(width: 2.5, height: 26, color: Colors.white24),
            const SizedBox(width: 7),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 3),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(4),
                color: Colors.white.withValues(alpha: 0.10),
                border: Border.all(color: accentColor.withValues(alpha: 0.65), width: 0.6),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(width: 3, height: 26, color: Colors.white),
                  const SizedBox(width: 3),
                  Container(width: 1.8, height: 18, color: accentColor),
                ],
              ),
            ),
            const SizedBox(width: 7),
            Container(width: 2.5, height: 22, color: Colors.white24),
          ],
        ),
    };
  }
}
