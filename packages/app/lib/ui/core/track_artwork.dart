import 'package:flutter/material.dart';

/// 规范化封面 URL（优先 HTTPS，支持网易云 / QQ 音乐 / B站图床按需缩略，千首歌单瞬间秒出图且不 OOM）
String? normalizeArtworkUrl(String? rawUrl, {int? targetPx}) {
  final trimmed = rawUrl?.trim();
  if (trimmed == null || trimmed.isEmpty) return null;
  var url = trimmed.startsWith('http://') ? 'https://${trimmed.substring(7)}' : trimmed;
  if (targetPx != null) {
    // 网易云音乐图床 ?param=WxH
    if (url.contains('music.126.net') && !url.contains('param=')) {
      final sep = url.contains('?') ? '&' : '?';
      url = '$url${sep}param=${targetPx}y$targetPx';
    } else if (targetPx <= 320 && url.contains('y.gtimg.cn/music/photo_new/T002R800x800')) {
      // QQ 音乐列表缩略图直降 300x300，流量与解码耗时直降 7 倍
      url = url.replaceFirst('T002R800x800', 'T002R300x300');
    } else if (url.contains('hdslb.com') && !url.contains('@')) {
      url = '$url@${targetPx}w_${targetPx}h_1c.webp';
    }
  }
  return url;
}

Map<String, String>? _refererHeadersFor(String url) {
  if (url.contains('hdslb.com') || url.contains('bilibili.com')) {
    return const {'Referer': 'https://www.bilibili.com/'};
  }
  if (url.contains('qq.com') || url.contains('gtimg.cn')) {
    return const {'Referer': 'https://y.qq.com/'};
  }
  return null;
}

/// 高质感专辑封面组件（低端机极致零卡顿图像管线）：
/// - 精准按设备 DPR 约束 cacheWidth / cacheHeight，杜绝解码超大纹理引发 GC 与显存暴涨；
/// - 列表小图（<=64px）免 BoxShadow 模糊、免 Stack/AnimatedOpacity 离屏层，120Hz 滑千首歌单丝滑如飞；
/// - 播放页大封面保留呼吸缩放、主色光晕与平滑淡入。
class TrackArtwork extends StatelessWidget {
  const TrackArtwork({
    super.key,
    required this.url,
    required this.size,
    this.borderRadius = 10,
    this.glowColor,
    this.breathing = false,
    this.isPlaying = false,
    this.highRes = false,
  });

  final String? url;
  final double size;
  final double borderRadius;
  final Color? glowColor;
  final bool breathing;
  final bool isPlaying;
  final bool highRes;

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(borderRadius);
    final dpr = MediaQuery.devicePixelRatioOf(context).clamp(1.0, 2.5);
    final isListThumb = !breathing && glowColor == null && size <= 64;
    final reqPx = highRes
        ? (size * dpr).round().clamp(360, 640)
        : (size * dpr).round().clamp(88, isListThumb ? 160 : 320);
    final resolvedUrl = normalizeArtworkUrl(url, targetPx: reqPx);

    final imageWidget = ClipRRect(
      borderRadius: radius,
      clipBehavior: isListThumb ? Clip.hardEdge : Clip.antiAlias,
      child: SizedBox(
        width: size,
        height: size,
        child: resolvedUrl != null
            ? Image.network(
                resolvedUrl,
                fit: BoxFit.cover,
                width: size,
                height: size,
                cacheWidth: reqPx,
                cacheHeight: reqPx,
                gaplessPlayback: true,
                filterQuality: isListThumb ? FilterQuality.low : FilterQuality.medium,
                headers: _refererHeadersFor(resolvedUrl),
                frameBuilder: isListThumb
                    ? (context, child, frame, wasSynchronouslyLoaded) {
                        if (wasSynchronouslyLoaded || frame != null) return child;
                        return _ArtworkPlaceholder(size: size);
                      }
                    : (context, child, frame, wasSynchronouslyLoaded) {
                        if (wasSynchronouslyLoaded) return child;
                        return Stack(
                          fit: StackFit.expand,
                          children: [
                            if (frame == null) _ArtworkPlaceholder(size: size),
                            AnimatedOpacity(
                              opacity: frame == null ? 0.0 : 1.0,
                              duration: const Duration(milliseconds: 220),
                              curve: Curves.easeOut,
                              child: child,
                            ),
                          ],
                        );
                      },
                errorBuilder: (_, _, _) => _ArtworkPlaceholder(size: size),
              )
            : _ArtworkPlaceholder(size: size),
      ),
    );

    if (isListThumb) {
      return DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: radius,
          border: Border.all(color: Colors.white.withValues(alpha: 0.08), width: 0.6),
        ),
        child: imageWidget,
      );
    }

    if (!breathing) {
      return DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: radius,
          border: Border.all(color: Colors.white.withValues(alpha: 0.08), width: 0.7),
          boxShadow: glowColor != null
              ? [
                  BoxShadow(
                    color: glowColor!.withValues(alpha: 0.28),
                    blurRadius: 24,
                    offset: const Offset(0, 10),
                  ),
                ]
              : [
                  BoxShadow(
                    color: Colors.black.withValues(alpha: 0.26),
                    blurRadius: 10,
                    offset: const Offset(0, 4),
                  ),
                ],
        ),
        child: imageWidget,
      );
    }

    final shadowColor = glowColor ?? const Color(0xFFFA2D48);

    return AnimatedScale(
      scale: isPlaying ? 1.0 : 0.88,
      duration: const Duration(milliseconds: 480),
      curve: const Cubic(0.22, 1.15, 0.36, 1.0),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 520),
        curve: Curves.easeOutCubic,
        decoration: BoxDecoration(
          borderRadius: radius,
          border: Border.all(color: Colors.white.withValues(alpha: 0.12), width: 0.8),
          boxShadow: [
            BoxShadow(
              color: shadowColor.withValues(alpha: isPlaying ? 0.44 : 0.16),
              blurRadius: isPlaying ? 44 : 18,
              spreadRadius: isPlaying ? 1 : -4,
              offset: Offset(0, isPlaying ? 20 : 8),
            ),
            BoxShadow(
              color: Colors.black.withValues(alpha: isPlaying ? 0.46 : 0.28),
              blurRadius: isPlaying ? 24 : 12,
              offset: Offset(0, isPlaying ? 14 : 6),
            ),
          ],
        ),
        child: imageWidget,
      ),
    );
  }
}

class _ArtworkPlaceholder extends StatelessWidget {
  const _ArtworkPlaceholder({required this.size});

  final double size;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: const BoxDecoration(
        color: Color(0xFF1A1C26),
      ),
      child: Center(
        child: Icon(
          Icons.music_note_rounded,
          size: (size * 0.38).clamp(14, 72),
          color: Colors.white.withValues(alpha: 0.22),
        ),
      ),
    );
  }
}
