import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:just_audio_media_kit/just_audio_media_kit.dart';

import 'data/repositories/app_config_repository.dart';
import 'data/repositories/download_repository.dart';
import 'data/repositories/history_repository.dart';
import 'data/repositories/library_repository.dart';
import 'data/repositories/player_controller.dart';
import 'data/services/app_update_service.dart';
import 'data/services/native_bridge.dart';
import 'ui/app_root.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();

  // Android 低内存手机精准限流解码图缓存（42MB / 160 张），彻底杜绝滑屏 GC 停顿与 OOM 杀后台
  if (!kIsWeb && Platform.isAndroid) {
    PaintingBinding.instance.imageCache
      ..maximumSize = 160
      ..maximumSizeBytes = 42 * 1024 * 1024;
  }

  // 全局优化 HTTP 连接池（长连接复用 + 自动解压 + 兼容网易云/B站/QQ 图床 UA）
  HttpOverrides.global = _MusicHttpOverrides();

  // Windows 与 Linux 使用 libmpv 音频后端；Android / iOS / macOS 保持零额外依赖的原生 ExoPlayer / AVPlayer
  if (!kIsWeb && (Platform.isWindows || Platform.isLinux)) {
    JustAudioMediaKit.ensureInitialized(
      windows: true,
      linux: true,
      android: false,
      iOS: false,
      macOS: false,
    );
  }

  // 沉浸式全屏无遮挡状态栏与手势指示条（异步非阻塞设置，不拖慢首帧）
  if (!kIsWeb && (Platform.isAndroid || Platform.isIOS)) {
    unawaited(SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge));
    SystemChrome.setSystemUIOverlayStyle(
      const SystemUiOverlayStyle(
        statusBarColor: Colors.transparent,
        statusBarIconBrightness: Brightness.light,
        systemNavigationBarColor: Colors.transparent,
        systemNavigationBarIconBrightness: Brightness.light,
      ),
    );
  }

  final config = AppConfigRepository();
  final downloads = DownloadRepository(config: config);
  final library = LibraryRepository(config: config);
  final history = HistoryRepository();
  final player = PlayerController(config: config, downloads: downloads, history: history);
  final updater = AppUpdateService(config: config);

  // 仅等待轻量 SharedPreferences 配置（~15ms），立刻渲染首帧！
  await config.init();

  // 磁盘歌单库、离线索引、播放历史、版本信息、音频会话与 Android 硬件性能自检全部并行异步热启动，首帧零卡顿
  final nativeBridge = NativePlatformBridge(config: config, player: player);
  unawaited(
    Future.wait([
      downloads.init(),
      library.init(),
      history.init(),
      player.init(),
      updater.init(),
      nativeBridge.detectAndroidHardware(),
    ]).then((_) => nativeBridge.attach()),
  );

  runApp(
    AppRoot(
      config: config,
      library: library,
      downloads: downloads,
      player: player,
      history: history,
      updater: updater,
    ),
  );
}

class _MusicHttpOverrides extends HttpOverrides {
  @override
  HttpClient createHttpClient(SecurityContext? context) {
    final client = super.createHttpClient(context);
    client.userAgent =
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
    client.maxConnectionsPerHost = 8;
    client.idleTimeout = const Duration(seconds: 30);
    client.autoUncompress = true;
    return client;
  }
}
