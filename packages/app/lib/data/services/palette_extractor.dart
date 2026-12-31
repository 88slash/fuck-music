import 'dart:async';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';

import '../../domain/models/app_theme_mode.dart';
import '../../ui/core/track_artwork.dart';

/// 零依赖极速专辑封面取色器（直接通过原生 NetworkImage 缩放解码 24x24）：
/// 实时为 GPU 流体背景和当前歌单 Hero 头图提供电影级克制协调色板。
class PaletteExtractor {
  static final Map<String, DynamicPalette> _cache = {};

  static Future<DynamicPalette> extractFromUrl(String? coverUrl) async {
    final normalized = normalizeArtworkUrl(coverUrl, targetPx: 120);
    if (normalized == null) return DynamicPalette.defaultAurora;

    final cached = _cache[normalized];
    if (cached != null) return cached;

    try {
      final provider = ResizeImage(
        NetworkImage(normalized),
        width: 24,
        height: 24,
      );
      final image = await _resolveImage(provider);
      final byteData = await image.toByteData(format: ui.ImageByteFormat.rawRgba);
      image.dispose();
      if (byteData == null) return DynamicPalette.defaultAurora;

      final palette = _computePalette(byteData.buffer.asUint8List());
      if (_cache.length > 160) {
        _cache.remove(_cache.keys.first);
      }
      _cache[normalized] = palette;
      return palette;
    } catch (_) {
      return DynamicPalette.defaultAurora;
    }
  }

  static Future<ui.Image> _resolveImage(ImageProvider provider) {
    final completer = Completer<ui.Image>();
    final stream = provider.resolve(const ImageConfiguration());
    late final ImageStreamListener listener;
    listener = ImageStreamListener(
      (info, _) {
        if (!completer.isCompleted) {
          completer.complete(info.image.clone());
        }
        stream.removeListener(listener);
      },
      onError: (err, _) {
        if (!completer.isCompleted) completer.completeError(err);
        stream.removeListener(listener);
      },
    );
    stream.addListener(listener);
    return completer.future.timeout(const Duration(seconds: 5));
  }

  static DynamicPalette _computePalette(List<int> rgba) {
    final bucketR = List<double>.filled(12, 0);
    final bucketG = List<double>.filled(12, 0);
    final bucketB = List<double>.filled(12, 0);
    final bucketW = List<double>.filled(12, 0);

    double avgR = 0, avgG = 0, avgB = 0;
    int count = 0;

    for (int i = 0; i + 3 < rgba.length; i += 4) {
      final a = rgba[i + 3];
      if (a < 128) continue;
      final r = rgba[i];
      final g = rgba[i + 1];
      final b = rgba[i + 2];
      avgR += r;
      avgG += g;
      avgB += b;
      count++;

      final hsl = HSLColor.fromColor(Color.fromARGB(255, r, g, b));
      if (hsl.lightness < 0.08 || hsl.lightness > 0.92) continue;

      final bucket = ((hsl.hue / 30.0).floor()) % 12;
      final weight = 0.25 + hsl.saturation * 2.5;
      bucketR[bucket] += r * weight;
      bucketG[bucket] += g * weight;
      bucketB[bucket] += b * weight;
      bucketW[bucket] += weight;
    }

    if (count == 0) return DynamicPalette.defaultAurora;

    final ranked = List<int>.generate(12, (i) => i)
      ..sort((a, b) => bucketW[b].compareTo(bucketW[a]));

    final picked = <Color>[];
    for (final idx in ranked) {
      if (bucketW[idx] <= 0.1) break;
      final w = bucketW[idx];
      final color = Color.fromARGB(
        255,
        (bucketR[idx] / w).round().clamp(0, 255),
        (bucketG[idx] / w).round().clamp(0, 255),
        (bucketB[idx] / w).round().clamp(0, 255),
      );
      final hsl = HSLColor.fromColor(color);
      final tooClose = picked.any((c) {
        final existing = HSLColor.fromColor(c);
        final diff = (existing.hue - hsl.hue).abs();
        return diff < 28 || diff > 332;
      });
      if (!tooClose || picked.isEmpty) picked.add(color);
      if (picked.length >= 4) break;
    }

    if (picked.isEmpty) {
      picked.add(Color.fromARGB(
        255,
        (avgR / count).round().clamp(0, 255),
        (avgG / count).round().clamp(0, 255),
        (avgB / count).round().clamp(0, 255),
      ));
    }

    Color tuneBg(Color c, {required double targetL, required double minS}) {
      final hsl = HSLColor.fromColor(c);
      return hsl
          .withSaturation(hsl.saturation.clamp(minS, 0.78))
          .withLightness(targetL)
          .toColor();
    }

    Color tuneAccent(Color c) {
      final hsl = HSLColor.fromColor(c);
      return hsl
          .withSaturation(hsl.saturation.clamp(0.55, 0.88))
          .withLightness(hsl.lightness.clamp(0.56, 0.72))
          .toColor();
    }

    final c0 = picked[0];
    final c1 = picked.length > 1 ? picked[1] : _shiftHue(c0, 36);
    final c2 = picked.length > 2 ? picked[2] : _shiftHue(c0, -44);
    final c3 = picked.length > 3 ? picked[3] : _shiftHue(c1, 72);

    return DynamicPalette(
      primary: tuneBg(c0, targetL: 0.25, minS: 0.40),
      secondary: tuneBg(c1, targetL: 0.34, minS: 0.45),
      tertiary: tuneBg(c2, targetL: 0.18, minS: 0.32),
      quaternary: tuneBg(c3, targetL: 0.10, minS: 0.24),
      accent: tuneAccent(c0),
    );
  }

  static Color _shiftHue(Color c, double delta) {
    final hsl = HSLColor.fromColor(c);
    return hsl.withHue((hsl.hue + delta) % 360).toColor();
  }
}
