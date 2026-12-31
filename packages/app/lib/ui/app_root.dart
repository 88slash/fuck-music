import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../data/repositories/app_config_repository.dart';
import '../data/repositories/download_repository.dart';
import '../data/repositories/history_repository.dart';
import '../data/repositories/library_repository.dart';
import '../data/repositories/player_controller.dart';
import '../data/services/app_update_service.dart';
import 'core/liquid_glass.dart';
import 'features/aurora/aurora_shell.dart';
import 'features/auth/auth_gate_screen.dart';

/// 应用根外壳：
/// - 统一调度门禁页与 Aurora Studio 液态玻璃主壳；
/// - 监听前后台切换自动静默同步云端歌单；
/// - 提供桌面端全局播放快捷键（Cmd/Ctrl + ←/→ 切歌，空格播放/暂停）。
class AppRoot extends StatefulWidget {
  const AppRoot({
    super.key,
    required this.config,
    required this.library,
    required this.downloads,
    required this.player,
    this.history,
    this.updater,
  });

  final AppConfigRepository config;
  final LibraryRepository library;
  final DownloadRepository downloads;
  final PlayerController player;
  final HistoryRepository? history;
  final AppUpdateService? updater;

  @override
  State<AppRoot> createState() => _AppRootState();
}

class _AppRootState extends State<AppRoot> with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    LiquidGlassShaderEngine.ensureLoaded();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed &&
        widget.config.authenticated &&
        widget.config.syncKey.trim().length >= 4) {
      unawaited(widget.library.syncNow(silent: true));
    }
  }

  @override
  Widget build(BuildContext context) {
    // 仅监听配置与封面调色板，彻底杜绝播放/暂停/歌词/加载/队列变动触发整个 MaterialApp 根部重建
    return ListenableBuilder(
      listenable: Listenable.merge([widget.config, widget.player.paletteNotifier]),
      builder: (context, _) {
        final visualTheme = widget.config.visualTheme;
        final activePalette = widget.config.resolvePalette(widget.player.palette);
        final accent = activePalette.accent;

        return LiquidGlassThemeScope(
          theme: visualTheme,
          disableBlur: !widget.config.allowLiveBackdropBlur,
          enableShaderRefraction: !widget.config.effectiveLowPower,
          child: MaterialApp(
            title: 'Fuck Music',
            debugShowCheckedModeBanner: false,
            theme: ThemeData(
              useMaterial3: true,
              brightness: Brightness.dark,
              scaffoldBackgroundColor: visualTheme.scaffoldColor,
              colorScheme: ColorScheme.dark(
                primary: accent,
                secondary: accent,
                surface: visualTheme.glassTint,
              ),
              snackBarTheme: SnackBarThemeData(
                backgroundColor: Color.lerp(const Color(0xF01B1E2E), visualTheme.glassTint, 0.65),
                contentTextStyle: const TextStyle(color: Colors.white, fontSize: 13),
                behavior: SnackBarBehavior.floating,
                insetPadding: const EdgeInsets.fromLTRB(16, 0, 16, 86),
                dismissDirection: DismissDirection.horizontal,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(14),
                  side: BorderSide(color: visualTheme.rimTint.withValues(alpha: 0.16), width: 0.7),
                ),
              ),
            ),
            home: CallbackShortcuts(
              bindings: {
                const SingleActivator(LogicalKeyboardKey.arrowRight, meta: true): widget.player.next,
                const SingleActivator(LogicalKeyboardKey.arrowLeft, meta: true): widget.player.previous,
                const SingleActivator(LogicalKeyboardKey.arrowRight, control: true): widget.player.next,
                const SingleActivator(LogicalKeyboardKey.arrowLeft, control: true): widget.player.previous,
              },
              child: _buildRootScreen(),
            ),
          ),
        );
      },
    );
  }

  Widget _buildRootScreen() {
    if (!widget.config.initialized) {
      return const Scaffold(
        backgroundColor: Color(0xFF090A10),
        body: Center(
          child: SizedBox(
            width: 28,
            height: 28,
            child: CircularProgressIndicator(strokeWidth: 2.4, color: Color(0xFFFA2D48)),
          ),
        ),
      );
    }

    if (!widget.config.authenticated) {
      return AuthGateScreen(config: widget.config);
    }

    return AuroraShell(
      config: widget.config,
      player: widget.player,
      library: widget.library,
      downloads: widget.downloads,
      history: widget.history,
      updater: widget.updater,
    );
  }
}
