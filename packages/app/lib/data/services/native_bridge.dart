import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import '../../ui/core/track_artwork.dart';
import '../repositories/app_config_repository.dart';
import '../repositories/player_controller.dart';

/// 原生桌面/系统扩展桥接层：
/// - macOS：实时驱动顶部菜单栏状态栏歌词（NSStatusItem + 快捷播控下拉菜单）；
/// - Android：实时同步 4 款桌面小组件（极简条形 / 唱片歌词 / 黑胶方卡 / 杂志海报大卡）并响应桌面按钮播控。
class NativePlatformBridge {
  NativePlatformBridge({
    required this.config,
    required this.player,
  });

  static const MethodChannel _channel = MethodChannel('xyz.fuckmusic.fuck_music/native_bridge');

  final AppConfigRepository config;
  final PlayerController player;

  bool _attached = false;
  String? _lastMacSignature;
  String? _lastAndroidSignature;

  void attach() {
    if (_attached || kIsWeb) return;
    if (!Platform.isMacOS && !Platform.isAndroid) return;
    _attached = true;

    _channel.setMethodCallHandler(_handleNativeCall);
    player.addListener(_syncNow);
    player.positionNotifier.addListener(_onPositionTick);
    config.addListener(_syncNow);

    // 首次启动即推送当前状态（例如 macOS 初始化状态栏或 Android 刷新持久化桌面组件）
    _syncNow();
  }

  /// 探测 Android 设备真实内存/核心数/低内存标志，自动为低端机启用零卡顿性能策略
  Future<void> detectAndroidHardware() async {
    if (kIsWeb || !Platform.isAndroid) return;
    try {
      final info = await _channel.invokeMapMethod<String, dynamic>('getDevicePerformanceInfo');
      if (info == null) return;
      config.applyDeviceHardwareProfile(
        totalRamMb: (info['totalRamMb'] as num?)?.toInt() ?? 0,
        cpuCores: (info['cpuCores'] as num?)?.toInt() ?? 0,
        isLowRamDevice: info['isLowRamDevice'] == true,
        sdkInt: (info['sdkInt'] as num?)?.toInt() ?? 0,
      );
    } catch (_) {
      // 探测失败静默保持默认策略
    }
  }

  void dispose() {
    if (!_attached) return;
    _attached = false;
    player.removeListener(_syncNow);
    player.positionNotifier.removeListener(_onPositionTick);
    config.removeListener(_syncNow);
    _channel.setMethodCallHandler(null);
  }

  Future<dynamic> _handleNativeCall(MethodCall call) async {
    if (call.method == 'nativeControl') {
      final args = call.arguments is Map ? Map<String, dynamic>.from(call.arguments as Map) : const <String, dynamic>{};
      final action = (args['action'] ?? '').toString();
      switch (action) {
        case 'togglePlayPause':
          await player.togglePlayPause();
          return true;
        case 'next':
          await player.next();
          return true;
        case 'previous':
          await player.previous();
          return true;
        case 'disableStatusBarLyrics':
          await config.setMacStatusBarLyricsEnabled(false);
          return true;
        case 'toggleStatusBarTranslation':
          await config.setMacStatusBarShowTranslation(!config.macStatusBarShowTranslation);
          return true;
      }
    }
    return null;
  }

  void _onPositionTick() {
    // 仅在活动歌词行变化（或 Android 进度条跨越 4% 刻度）时触发 IPC，避免高频唤醒耗电
    _syncNow();
  }

  void _syncNow() {
    if (!_attached) return;
    if (Platform.isMacOS) {
      _syncMacStatusBar();
    } else if (Platform.isAndroid) {
      _syncAndroidWidgets();
    }
  }

  ({String current, String translation, String next}) _currentLyricTriple() {
    final lyrics = player.lyrics;
    if (lyrics.isEmpty) {
      return (current: '', translation: '', next: '');
    }
    final idx = player.activeLyricIndex;
    if (idx < 0 || idx >= lyrics.length) {
      // 歌曲前奏阶段：提前展示第一句歌词作为预览，但仅在曲目开播后
      return (current: '', translation: '', next: lyrics.first.text.trim());
    }
    final line = lyrics[idx];
    final nextText = (idx + 1 < lyrics.length) ? lyrics[idx + 1].text.trim() : '';
    return (
      current: line.text.trim(),
      translation: (line.translation ?? '').trim(),
      next: nextText,
    );
  }

  void _syncMacStatusBar() {
    final track = player.currentTrack;
    final lrc = _currentLyricTriple();
    final enabled = config.macStatusBarLyricsEnabled;
    final showTrans = config.macStatusBarShowTranslation;

    final sig = '$enabled|$showTrans|${player.isPlaying}|${track?.key ?? ''}|${lrc.current}|${lrc.translation}';
    if (sig == _lastMacSignature) return;
    _lastMacSignature = sig;

    unawaited(
      _channel.invokeMethod<void>('updateStatusBarLyrics', {
        'enabled': enabled,
        'hasTrack': track != null,
        'isPlaying': player.isPlaying,
        'title': track?.title ?? '',
        'artist': track?.artistText ?? '',
        'lyric': lrc.current,
        'translation': lrc.translation,
        'showTranslation': showTrans,
      }).catchError((_) {}),
    );
  }

  void _syncAndroidWidgets() {
    final track = player.currentTrack;
    final lrc = _currentLyricTriple();
    final totalMs = player.duration.inMilliseconds;
    final posMs = player.position.inMilliseconds;
    final progressPct = totalMs > 0 ? ((posMs * 100) ~/ totalMs).clamp(0, 100) : 0;
    // 进度按 4% 桶化，避免每 200ms 刷新 RemoteViews 导致耗电发热
    final progressBucket = (progressPct ~/ 4) * 4;
    final accentInt = config.resolvePalette(player.palette).accent.toARGB32();
    final coverUrl = normalizeArtworkUrl(track?.cover, targetPx: 260) ?? '';

    final sig = '${track?.key ?? ''}|${player.isPlaying}|${lrc.current}|${lrc.next}|'
        '${lrc.translation}|$accentInt|$progressBucket|$coverUrl';
    if (sig == _lastAndroidSignature) return;
    _lastAndroidSignature = sig;

    unawaited(
      _channel.invokeMethod<void>('updateAndroidWidgets', {
        'hasTrack': track != null,
        'isPlaying': player.isPlaying,
        'title': track?.title ?? 'Fuck Music',
        'artist': track?.artistText ?? '点按打开音乐工作室',
        'coverUrl': coverUrl,
        'lyric': lrc.current,
        'nextLyric': lrc.next,
        'translation': lrc.translation,
        'accentColor': accentInt,
        'progress': progressPct,
      }).catchError((_) {}),
    );
  }

  /// Android 8+ 支持在应用内一键弹出系统对话框，直接将指定风格的小组件固定到手机桌面
  static Future<bool> requestPinAndroidWidget(String widgetType) async {
    if (kIsWeb || !Platform.isAndroid) return false;
    try {
      final ok = await _channel.invokeMethod<bool>('pinAndroidWidget', {
        'widgetType': widgetType,
      });
      return ok == true;
    } catch (_) {
      return false;
    }
  }

  /// 读取当前安装包原生版本号与递增 Build 号（Android PackageManager / macOS & iOS Info.plist）
  static Future<({String version, int buildNumber})?> getAppVersion() async {
    if (kIsWeb) return null;
    if (!Platform.isAndroid && !Platform.isMacOS && !Platform.isIOS) return null;
    try {
      final info = await _channel.invokeMapMethod<String, dynamic>('getAppVersion');
      if (info == null) return null;
      final version = (info['version'] ?? '').toString().trim();
      final buildNumber = (info['buildNumber'] as num?)?.toInt() ?? 0;
      if (version.isEmpty) return null;
      return (version: version, buildNumber: buildNumber > 0 ? buildNumber : 1);
    } catch (_) {
      return null;
    }
  }

  /// Android 应用内拉起系统 APK 安装器（自动处理未知来源安装权限跳转）
  static Future<String> installAndroidApk(String filePath) async {
    final res = await _channel.invokeMapMethod<String, dynamic>('installAndroidApk', {
      'filePath': filePath,
    });
    return (res?['status'] ?? 'launched').toString();
  }

  /// macOS 免沙盒一键解压、原子替换当前 .app 并自动重启新版
  static Future<Map<String, dynamic>> installMacUpdate(String archivePath) async {
    final res = await _channel.invokeMapMethod<String, dynamic>('installMacUpdate', {
      'archivePath': archivePath,
    });
    return res ?? const <String, dynamic>{};
  }
}
