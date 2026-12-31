import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../../data/repositories/app_config_repository.dart';
import '../../../data/repositories/download_repository.dart';
import '../../../data/repositories/history_repository.dart';
import '../../../data/repositories/library_repository.dart';
import '../../../data/repositories/player_controller.dart';
import '../../../data/services/app_update_service.dart';
import '../../core/aurora_shader_background.dart';
import '../../core/depth_lyrics_view.dart';
import '../../core/history_sheet.dart';
import '../../core/liquid_glass.dart';
import '../../core/liquid_glass_kit.dart';
import '../../core/lyric_style_sheet.dart';
import '../../core/motion_physics.dart';
import '../../core/track_artwork.dart';
import '../../core/update_dialog.dart';
import 'library_page.dart';
import 'morphing_player_sheet.dart';
import 'offline_page.dart';
import 'search_page.dart';
import 'settings_page.dart';

/// Aurora Studio 旗舰级双端自适应主壳：
/// - 桌面端（≥ 860px）：macOS 26 级悬浮液态玻璃侧边栏 + 宽广沉浸主舞台 + 可滑出实时景深歌词抽屉
///   + 底部三段式磨砂悬浮控制岛，支持 ⌘K 搜索、空格播放/暂停、⌘L 歌词抽屉、Esc 收起；
/// - 移动端（< 860px）：按标签自适应的极简单一顶栏（进入歌单详情自动隐藏以呈现通透全幅 Hero）
///   + 等宽四项 Apple Liquid Glass 悬浮导航岛 + 跟手物理形变迷你播条。
class AuroraShell extends StatefulWidget {
  const AuroraShell({
    super.key,
    required this.config,
    required this.player,
    required this.library,
    required this.downloads,
    this.history,
    this.updater,
  });

  final AppConfigRepository config;
  final PlayerController player;
  final LibraryRepository library;
  final DownloadRepository downloads;
  final HistoryRepository? history;
  final AppUpdateService? updater;

  @override
  State<AuroraShell> createState() => _AuroraShellState();
}

class _AuroraShellState extends State<AuroraShell> {
  int _tabIndex = 1; // 有歌单时默认直达歌单，无歌单时进入发现页
  late final Set<int> _mountedTabs;
  String? _selectedPlaylistKey;
  bool _rightLyricsDrawerOpen = false;

  final FocusNode _searchFocus = FocusNode();
  final GlobalKey<MorphingPlayerSheetState> _sheetKey = GlobalKey();
  final GlobalKey<SearchPageState> _searchKey = GlobalKey();

  static const _mobileTabs = [
    (Icons.explore_rounded, '发现'),
    (Icons.library_music_rounded, '歌单'),
    (Icons.offline_pin_rounded, '离线'),
    (Icons.tune_rounded, '设置'),
  ];

  @override
  void initState() {
    super.initState();
    if (widget.library.playlists.isEmpty) {
      _tabIndex = 0;
    }
    _mountedTabs = {_tabIndex};
    // 保持 _selectedPlaylistKey 为 null：
    // - 移动端切到「歌单」默认进入 2 列封面网格；
    // - 桌面端 LibraryPage 会自动兜底展示第一张歌单。
    HardwareKeyboard.instance.addHandler(_handleGlobalKeyEvent);
    _scheduleStartupUpdateCheck();
  }

  void _scheduleStartupUpdateCheck() {
    final updater = widget.updater;
    if (updater == null || !widget.config.autoCheckUpdates) return;
    Future<void>.delayed(const Duration(seconds: 3), () async {
      if (!mounted) return;
      final shouldPrompt = await updater.checkForUpdate(silent: true);
      if (!mounted || !shouldPrompt) return;
      final accent = widget.config.resolvePalette(widget.player.palette).accent;
      await showAppUpdateDialog(
        context,
        updater: updater,
        config: widget.config,
        accent: accent,
      );
    });
  }

  @override
  void dispose() {
    HardwareKeyboard.instance.removeHandler(_handleGlobalKeyEvent);
    _searchFocus.dispose();
    super.dispose();
  }

  bool _isTypingInEditableText() {
    final focus = FocusManager.instance.primaryFocus;
    final ctx = focus?.context;
    if (ctx == null) return false;
    if (ctx.widget is EditableText) return true;
    return ctx.findAncestorWidgetOfExactType<EditableText>() != null;
  }

  bool _handleGlobalKeyEvent(KeyEvent event) {
    if (!mounted || event is! KeyDownEvent) return false;
    if (ModalRoute.of(context)?.isCurrent != true) return false;

    final key = event.logicalKey;
    final primaryModifier = HardwareKeyboard.instance.isMetaPressed ||
        HardwareKeyboard.instance.isControlPressed;

    // ⌘K / Ctrl+K：聚焦全网搜索
    if (primaryModifier && key == LogicalKeyboardKey.keyK) {
      _openSearch();
      return true;
    }

    // ⌘L / Ctrl+L：桌面端切换右侧实时歌词抽屉
    if (primaryModifier && key == LogicalKeyboardKey.keyL && widget.player.currentTrack != null) {
      setState(() => _rightLyricsDrawerOpen = !_rightLyricsDrawerOpen);
      return true;
    }

    // Esc：优先收起全屏播放页，其次关闭侧边歌词抽屉
    if (key == LogicalKeyboardKey.escape) {
      if (_sheetKey.currentState?.isExpanded == true) {
        _sheetKey.currentState?.collapse();
        return true;
      }
      if (_rightLyricsDrawerOpen) {
        setState(() => _rightLyricsDrawerOpen = false);
        return true;
      }
      return false;
    }

    // Space：不在输入框打字时直接播放 / 暂停
    if (key == LogicalKeyboardKey.space &&
        !primaryModifier &&
        !HardwareKeyboard.instance.isAltPressed &&
        !_isTypingInEditableText() &&
        widget.player.currentTrack != null) {
      widget.player.togglePlayPause();
      return true;
    }

    return false;
  }

  void _switchTab(int idx) {
    if (_tabIndex == idx && _mountedTabs.contains(idx)) return;
    setState(() {
      _tabIndex = idx;
      _mountedTabs.add(idx);
    });
  }

  void _openSearch() {
    if (_sheetKey.currentState?.isExpanded == true) {
      _sheetKey.currentState?.collapse();
    }
    _switchTab(0);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _searchFocus.requestFocus();
    });
  }

  void _selectPlaylist(String? key) {
    setState(() {
      _selectedPlaylistKey = key;
      _tabIndex = 1;
      _mountedTabs.add(1);
    });
  }

  void _onMobileTabTap(int idx) {
    HapticFeedback.selectionClick();
    if (_tabIndex == idx) {
      // 再次点击当前标签：歌单页退回网格、发现页退出搜索结果
      if (idx == 1 && _selectedPlaylistKey != null) {
        setState(() => _selectedPlaylistKey = null);
      } else if (idx == 0) {
        _searchKey.currentState?.clearSearchIfActive();
      }
      return;
    }
    FocusManager.instance.primaryFocus?.unfocus();
    _switchTab(idx);
  }

  void _handleSystemBack(bool isWide) {
    // 1. 全屏播放页展开时优先收起
    if (_sheetKey.currentState?.isExpanded == true) {
      _sheetKey.currentState?.collapse();
      return;
    }
    // 2. 移动端处于歌单详情页时退回 2 列歌单网格
    if (!isWide && _tabIndex == 1 && _selectedPlaylistKey != null) {
      setState(() => _selectedPlaylistKey = null);
      return;
    }
    // 3. 发现页处于搜索结果态时退回推荐歌单流
    if (_tabIndex == 0 && (_searchKey.currentState?.clearSearchIfActive() ?? false)) {
      return;
    }
    // 4. 其他标签页先回到首页（发现）
    if (_tabIndex != 0) {
      _switchTab(0);
      return;
    }
    // 5. 根节点按返回键正常退到后台，不再锁死返回键
    SystemNavigator.pop();
  }

  @override
  Widget build(BuildContext context) {
    // 细粒度监听：屏蔽下载进度/加载/歌词/进度 tick，避免触发整个主壳与子页树重建
    return ListenableBuilder(
      listenable: Listenable.merge([
        widget.config,
        widget.player.currentTrackNotifier,
        widget.player.paletteNotifier,
        widget.library,
      ]),
      builder: (context, _) {
        final visualTheme = widget.config.visualTheme;
        final activePalette = widget.config.resolvePalette(widget.player.palette);
        final accent = activePalette.accent;
        final isMac = !kIsWeb && Platform.isMacOS;
        final hasTrack = widget.player.currentTrack != null;
        final lowPower = widget.config.effectiveLowPower;

        return LayoutBuilder(
          builder: (context, constraints) {
            final isWide = constraints.maxWidth >= 860;
            final bottomPad = MediaQuery.paddingOf(context).bottom;
            // 移动端等宽四项玻璃导航栏高度：58px + bottomPad + 10px 悬空边距
            final mobileNavHeight = 68.0 + bottomPad;
            final inMobilePlaylistDetail = !isWide &&
                _tabIndex == 1 &&
                _selectedPlaylistKey != null &&
                widget.library.getByKey(_selectedPlaylistKey!) != null;

            return PopScope(
              canPop: false,
              onPopInvokedWithResult: (didPop, _) {
                if (didPop) return;
                _handleSystemBack(isWide);
              },
              child: Scaffold(
                backgroundColor: visualTheme.scaffoldColor,
                resizeToAvoidBottomInset: false,
                body: Stack(
                  fit: StackFit.expand,
                  children: [
                    // 零发热静态多极光环境画布（随全局主题与封面色平滑过渡，120Hz 滑屏 0% 持续 GPU 发热）
                    AuroraShaderBackground(
                      palette: activePalette,
                      theme: visualTheme,
                      isPlaying: widget.player.isPlaying,
                      animate: false,
                      lowPower: lowPower,
                      darkenOverlay: visualTheme.darkenOverlay,
                    ),

                    if (isWide)
                      Row(
                        children: [
                          _buildDesktopSidebar(accent, isMac, hasTrack),
                          Expanded(child: _buildPageContent()),
                          // 桌面端右侧悬浮液态玻璃实时歌词抽屉
                          AnimatedContainer(
                            duration: const Duration(milliseconds: 300),
                            curve: MotionSprings.smoothOut,
                            width: _rightLyricsDrawerOpen && hasTrack ? 356 : 0,
                            child: ClipRect(
                              child: _rightLyricsDrawerOpen && hasTrack
                                  ? _buildDesktopLyricsDrawer(accent)
                                  : const SizedBox.shrink(),
                            ),
                          ),
                        ],
                      )
                    else
                      Column(
                        children: [
                          if (!inMobilePlaylistDetail)
                            SafeArea(
                              bottom: false,
                              child: _buildMobileHeader(accent),
                            ),
                          Expanded(child: _buildPageContent()),
                        ],
                      ),

                    // 移动端底部悬浮液态玻璃等宽导航岛
                    if (!isWide)
                      Positioned(
                        left: 14,
                        right: 14,
                        bottom: bottomPad + 10,
                        child: _buildMobileFloatingDock(accent),
                      ),

                    // 顶层：物理弹簧跟手变形悬浮控制岛 ↔ 全屏沉浸播放页
                    MorphingPlayerSheet(
                      key: _sheetKey,
                      config: widget.config,
                      player: widget.player,
                      library: widget.library,
                      downloads: widget.downloads,
                      history: widget.history,
                      isWide: isWide,
                      bottomDockClearance: mobileNavHeight,
                      lyricsDrawerOpen: _rightLyricsDrawerOpen,
                      onToggleLyricsDrawer: () =>
                          setState(() => _rightLyricsDrawerOpen = !_rightLyricsDrawerOpen),
                    ),
                  ],
                ),
              ),
            );
          },
        );
      },
    );
  }

  /// 懒加载 + 离屏 Ticker 冻结：冷启动只构建当前首屏，隐藏页 0% 动画/CPU 消耗
  Widget _buildPageContent() {
    Widget slot(int idx, Widget Function() builder) {
      if (!_mountedTabs.contains(idx)) return const SizedBox.shrink();
      return TickerMode(
        enabled: _tabIndex == idx,
        child: builder(),
      );
    }

    return IndexedStack(
      index: _tabIndex,
      children: [
        slot(
          0,
          () => SearchPage(
            key: _searchKey,
            config: widget.config,
            player: widget.player,
            library: widget.library,
            downloads: widget.downloads,
            history: widget.history,
            focusNode: _searchFocus,
          ),
        ),
        slot(
          1,
          () => LibraryPage(
            config: widget.config,
            library: widget.library,
            player: widget.player,
            downloads: widget.downloads,
            externalSelectedKey: _selectedPlaylistKey,
            onSelectKey: _selectPlaylist,
          ),
        ),
        slot(
          2,
          () => OfflinePage(
            config: widget.config,
            downloads: widget.downloads,
            player: widget.player,
            library: widget.library,
          ),
        ),
        slot(
          3,
          () => SettingsPage(
            config: widget.config,
            library: widget.library,
            player: widget.player,
            updater: widget.updater,
          ),
        ),
        slot(
          4,
          () => widget.history != null
              ? PlayHistoryStage(
                  history: widget.history!,
                  config: widget.config,
                  player: widget.player,
                  library: widget.library,
                  downloads: widget.downloads,
                )
              : const SizedBox.shrink(),
        ),
      ],
    );
  }

  /// macOS 26 级悬浮分离式液态玻璃左侧边栏（实时折射流光画布 + 内置高清歌单目录）
  Widget _buildDesktopSidebar(Color accent, bool isMac, bool hasTrack) {
    final playlists = widget.library.playlists;
    final syncEnabled = widget.config.syncKey.trim().length >= 4;

    return Padding(
      padding: EdgeInsets.fromLTRB(12, isMac ? 38 : 12, 0, hasTrack ? 104 : 12),
      child: SizedBox(
        width: 248,
        child: LiquidGlassSurface(
          borderRadius: BorderRadius.circular(26),
          style: GlassSurfaceStyle.hybrid,
          blur: 28,
          tint: const Color(0xFF141624),
          opacity: 0.30,
          borderOpacity: 0.30,
          interactivePointerLight: true,
          lowPower: widget.config.effectiveLowPower,
          padding: const EdgeInsets.fromLTRB(12, 12, 12, 10),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // 顶部极简品牌标识
              Padding(
                padding: const EdgeInsets.fromLTRB(4, 2, 4, 12),
                child: Row(
                  children: [
                    ClipRRect(
                      borderRadius: BorderRadius.circular(7.5),
                      child: Image.asset(
                        'assets/app_icon_master.png',
                        width: 25,
                        height: 25,
                        fit: BoxFit.cover,
                      ),
                    ),
                    const SizedBox(width: 9),
                    const Expanded(
                      child: Text(
                        'Fuck Music',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          color: Colors.white,
                          fontSize: 14.8,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.3,
                        ),
                      ),
                    ),
                  ],
                ),
              ),

              // 顶部液态玻璃搜索触发胶囊（真实绑定 ⌘K / Ctrl+K）
              GlassButton(
                onTap: _openSearch,
                fullWidth: true,
                size: GlassButtonSize.sm,
                style: GlassSurfaceStyle.liquid,
                borderRadius: BorderRadius.circular(14),
                padding: const EdgeInsets.symmetric(horizontal: 11),
                pull: false,
                child: Row(
                  children: [
                    Icon(Icons.search_rounded, size: 15.5, color: Colors.white.withValues(alpha: 0.65)),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        '搜索全网音乐',
                        style: TextStyle(color: Colors.white.withValues(alpha: 0.65), fontSize: 12.4),
                      ),
                    ),
                    GlassBadge(
                      label: isMac ? '⌘K' : 'Ctrl+K',
                      compact: true,
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 14),

              // 主导航项
              _SidebarNavItem(
                icon: Icons.explore_rounded,
                label: '发现音乐',
                active: _tabIndex == 0,
                accent: accent,
                onTap: () => _switchTab(0),
              ),
              if (widget.history != null)
                ListenableBuilder(
                  listenable: widget.history!,
                  builder: (_, _) => _SidebarNavItem(
                    icon: Icons.history_rounded,
                    label: '最近播放',
                    active: _tabIndex == 4,
                    accent: accent,
                    badge: widget.history!.count > 0 ? '${widget.history!.count}' : null,
                    onTap: () => _switchTab(4),
                  ),
                ),
              ListenableBuilder(
                listenable: widget.downloads,
                builder: (_, _) {
                  final activeDownloads = widget.downloads.activeTaskCount;
                  return _SidebarNavItem(
                    icon: Icons.offline_pin_rounded,
                    label: '本机离线库',
                    active: _tabIndex == 2,
                    accent: accent,
                    badge: activeDownloads > 0
                        ? '$activeDownloads'
                        : (widget.downloads.downloadedTracks.isNotEmpty
                            ? '${widget.downloads.downloadedTracks.length}'
                            : null),
                    badgeHighlight: activeDownloads > 0,
                    onTap: () => _switchTab(2),
                  );
                },
              ),
              _SidebarNavItem(
                icon: Icons.tune_rounded,
                label: '设置与同步',
                active: _tabIndex == 3,
                accent: accent,
                onTap: () => _switchTab(3),
              ),

              Padding(
                padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 6),
                child: Divider(height: 1, color: Colors.white.withValues(alpha: 0.06)),
              ),

              // 歌单目录区标题行
              Padding(
                padding: const EdgeInsets.fromLTRB(8, 0, 2, 6),
                child: Row(
                  children: [
                    Text(
                      '我的歌单',
                      style: TextStyle(
                        color: Colors.white.withValues(alpha: 0.44),
                        fontSize: 11.5,
                        fontWeight: FontWeight.w700,
                        letterSpacing: 0.5,
                      ),
                    ),
                    if (syncEnabled) ...[
                      const SizedBox(width: 6),
                      Container(
                        width: 6,
                        height: 6,
                        decoration: const BoxDecoration(
                          shape: BoxShape.circle,
                          color: Color(0xFF4ADE80),
                        ),
                      ),
                    ],
                    const Spacer(),
                    GlassButtonGroup(
                      height: 30,
                      children: [
                        if (syncEnabled) ...[
                          GlassButtonGroupItem(
                            icon: Icons.sync_rounded,
                            tooltip: '立即同步歌单 (rev ${widget.config.syncRev})',
                            spinning: widget.library.syncing,
                            onTap: () => widget.library.syncNow(silent: true),
                          ),
                          const GlassButtonGroupSeparator(height: 12),
                        ],
                        GlassButtonGroupItem(
                          icon: Icons.link_rounded,
                          tooltip: '粘贴链接/文本导入歌单',
                          onTap: () async {
                            final created = await showImportPlaylistDialog(
                              context,
                              config: widget.config,
                              library: widget.library,
                            );
                            if (created != null) _selectPlaylist(created.localKey);
                          },
                        ),
                        const GlassButtonGroupSeparator(height: 12),
                        GlassButtonGroupItem(
                          icon: Icons.add_rounded,
                          tooltip: '新建歌单',
                          onTap: () async {
                            final created = await showCreatePlaylistDialog(context, library: widget.library);
                            if (created != null) _selectPlaylist(created.localKey);
                          },
                        ),
                      ],
                    ),
                  ],
                ),
              ),

              // 侧边栏直接列出全部歌单
              Expanded(
                child: playlists.isEmpty
                    ? Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 16),
                        child: Text(
                          '点击上方链接图标一键导入歌单',
                          style: TextStyle(color: Colors.white.withValues(alpha: 0.32), fontSize: 12),
                        ),
                      )
                    : ListView.builder(
                        physics: const BouncingScrollPhysics(),
                        itemCount: playlists.length,
                        itemBuilder: (_, idx) {
                          final pl = playlists[idx];
                          final active = _tabIndex == 1 &&
                              ((_selectedPlaylistKey ?? playlists.first.localKey) == pl.localKey);
                          return Padding(
                            padding: const EdgeInsets.only(bottom: 2),
                            child: Material(
                              color: active ? Colors.white.withValues(alpha: 0.095) : Colors.transparent,
                              borderRadius: BorderRadius.circular(10),
                              child: InkWell(
                                borderRadius: BorderRadius.circular(10),
                                hoverColor: Colors.white.withValues(alpha: 0.05),
                                onTap: () => _selectPlaylist(pl.localKey),
                                child: Padding(
                                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6.5),
                                  child: Row(
                                    children: [
                                      TrackArtwork(
                                        url: pl.effectiveCover,
                                        size: 32,
                                        borderRadius: 7,
                                      ),
                                      const SizedBox(width: 10),
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Text(
                                              pl.name,
                                              maxLines: 1,
                                              overflow: TextOverflow.ellipsis,
                                              style: TextStyle(
                                                color: active
                                                    ? Colors.white
                                                    : Colors.white.withValues(alpha: 0.78),
                                                fontSize: 12.8,
                                                fontWeight: active ? FontWeight.w700 : FontWeight.w500,
                                              ),
                                            ),
                                            Text(
                                              '${pl.tracks.length} 首',
                                              style: TextStyle(
                                                color: Colors.white.withValues(alpha: 0.36),
                                                fontSize: 10.5,
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            ),
                          );
                        },
                      ),
              ),

              // 底部克制云同步状态条
              const SizedBox(height: 6),
              Divider(height: 1, color: Colors.white.withValues(alpha: 0.06)),
              const SizedBox(height: 6),
              InkWell(
                borderRadius: BorderRadius.circular(10),
                hoverColor: Colors.white.withValues(alpha: 0.05),
                onTap: () => _switchTab(3),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                  child: Row(
                    children: [
                      Icon(
                        syncEnabled ? Icons.cloud_done_rounded : Icons.cloud_off_rounded,
                        size: 14.5,
                        color: syncEnabled
                            ? const Color(0xFF4ADE80).withValues(alpha: 0.85)
                            : Colors.white38,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          syncEnabled
                              ? '云同步已就绪 · rev ${widget.config.syncRev}'
                              : '配置多端歌单同步码',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            color: Colors.white.withValues(alpha: 0.48),
                            fontSize: 11.2,
                            fontWeight: FontWeight.w500,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildDesktopLyricsDrawer(Color accent) {
    final isMac = !kIsWeb && Platform.isMacOS;
    return ListenableBuilder(
      listenable: widget.player,
      builder: (_, _) {
        final p = widget.player;
        final track = p.currentTrack;
        return Padding(
          padding: EdgeInsets.fromLTRB(0, isMac ? 38 : 12, 12, 104),
          child: LiquidGlassSurface(
            borderRadius: BorderRadius.circular(26),
            style: GlassSurfaceStyle.hybrid,
            blur: 28,
            tint: const Color(0xFF141624),
            opacity: 0.34,
            borderOpacity: 0.30,
            interactivePointerLight: true,
            lowPower: widget.config.effectiveLowPower,
            padding: const EdgeInsets.fromLTRB(16, 14, 14, 12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    const Text(
                      '实时歌词',
                      style: TextStyle(color: Colors.white, fontSize: 15, fontWeight: FontWeight.w700),
                    ),
                    const Spacer(),
                    GlassButtonGroup(
                      height: 32,
                      children: [
                        GlassButtonGroupItem(
                          icon: widget.config.lyricStyle.icon,
                          tooltip: '切换歌词样式（${widget.config.lyricStyle.label}）',
                          active: true,
                          activeColor: accent,
                          onTap: () => showLyricStyleStudio(
                            context,
                            config: widget.config,
                            accentColor: accent,
                          ),
                        ),
                        const GlassButtonGroupSeparator(height: 12),
                        GlassButtonGroupItem(
                          icon: Icons.translate_rounded,
                          tooltip: widget.config.lyricShowTranslation ? '隐藏译文' : '显示译文',
                          active: widget.config.lyricShowTranslation,
                          activeColor: Colors.white,
                          onTap: p.toggleTranslation,
                        ),
                        const GlassButtonGroupSeparator(height: 12),
                        GlassButtonGroupItem(
                          icon: Icons.close_rounded,
                          tooltip: '关闭歌词抽屉',
                          onTap: () => setState(() => _rightLyricsDrawerOpen = false),
                        ),
                      ],
                    ),
                  ],
                ),
                Expanded(
                  child: DepthLyricsView(
                    lyrics: p.lyrics,
                    position: p.position,
                    positionListenable: p.positionNotifier,
                    interpolatedPositionGetter: () => p.interpolatedPosition,
                    activeIndex: p.activeLyricIndex,
                    isPlaying: p.isPlaying,
                    isLoading: p.lyricsLoading,
                    style: widget.config.lyricStyle,
                    fontScale: widget.config.lyricFontScale,
                    blurEnabled: widget.config.allowLyricBlur,
                    alignCenter: widget.config.lyricAlignCenter,
                    offsetMs: widget.config.lyricOffsetMs,
                    tickIntervalMs: widget.config.lyricTickIntervalMs,
                    onSeek: p.seek,
                    showTranslation: widget.config.lyricShowTranslation,
                    accentColor: accent,
                    lowPower: widget.config.effectiveLowPower,
                    compact: true,
                    showInlineVinyl: true,
                    trackTitle: track?.title,
                    trackArtist: track?.artistText,
                    trackCover: track?.cover,
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  /// 移动端按标签自适应的极简单行顶栏（彻底消除“顶栏 + 二级标题”双重堆叠）
  Widget _buildMobileHeader(Color accent) {
    final syncEnabled = widget.config.syncKey.trim().length >= 4;

    return SizedBox(
      height: 48,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 14, 4),
        child: Row(
          children: [
            if (_tabIndex == 0) ...[
              Container(
                width: 28,
                height: 28,
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: Colors.white.withValues(alpha: 0.14), width: 0.7),
                ),
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(7.3),
                  child: Image.asset(
                    'assets/app_icon_master.png',
                    width: 28,
                    height: 28,
                    fit: BoxFit.cover,
                  ),
                ),
              ),
              const SizedBox(width: 9),
              const Expanded(
                child: Text(
                  'Fuck Music',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: Colors.white,
                    fontSize: 18,
                    fontWeight: FontWeight.w800,
                    letterSpacing: -0.4,
                  ),
                ),
              ),
              if (widget.history != null) ...[
                _MobileHeaderIcon(
                  icon: Icons.history_rounded,
                  tooltip: '最近播放历史',
                  onTap: () => showPlayHistorySheet(
                    context,
                    history: widget.history!,
                    config: widget.config,
                    player: widget.player,
                    library: widget.library,
                    downloads: widget.downloads,
                  ),
                ),
                const SizedBox(width: 7),
              ],
              _MobileHeaderPill(
                icon: Icons.link_rounded,
                label: '导入歌单',
                onTap: () async {
                  final created = await showImportPlaylistDialog(
                    context,
                    config: widget.config,
                    library: widget.library,
                  );
                  if (created != null) _selectPlaylist(created.localKey);
                },
              ),
            ] else if (_tabIndex == 1) ...[
              const Text(
                '我的歌单',
                style: TextStyle(
                  color: Colors.white,
                  fontSize: 22,
                  fontWeight: FontWeight.w800,
                  letterSpacing: -0.5,
                ),
              ),
              if (syncEnabled) ...[
                const SizedBox(width: 7),
                Container(
                  width: 6.5,
                  height: 6.5,
                  decoration: const BoxDecoration(
                    shape: BoxShape.circle,
                    color: Color(0xFF4ADE80),
                  ),
                ),
              ],
              const Spacer(),
              if (widget.history != null) ...[
                _MobileHeaderIcon(
                  icon: Icons.history_rounded,
                  tooltip: '最近播放历史',
                  onTap: () => showPlayHistorySheet(
                    context,
                    history: widget.history!,
                    config: widget.config,
                    player: widget.player,
                    library: widget.library,
                    downloads: widget.downloads,
                  ),
                ),
                const SizedBox(width: 6),
              ],
              if (syncEnabled)
                _MobileHeaderIcon(
                  icon: Icons.sync_rounded,
                  tooltip: '同步云端歌单',
                  spinning: widget.library.syncing,
                  onTap: () => widget.library.syncNow(silent: false),
                ),
              const SizedBox(width: 6),
              _MobileHeaderIcon(
                icon: Icons.add_rounded,
                tooltip: '新建歌单',
                onTap: () async {
                  final p = await showCreatePlaylistDialog(context, library: widget.library);
                  if (p != null) _selectPlaylist(p.localKey);
                },
              ),
              const SizedBox(width: 8),
              _MobileHeaderPill(
                icon: Icons.link_rounded,
                label: '导入',
                primary: true,
                onTap: () async {
                  final p = await showImportPlaylistDialog(
                    context,
                    config: widget.config,
                    library: widget.library,
                  );
                  if (p != null) _selectPlaylist(p.localKey);
                },
              ),
            ] else if (_tabIndex == 2) ...[
              const Expanded(
                child: Text(
                  '本机离线库',
                  style: TextStyle(
                    color: Colors.white,
                    fontSize: 22,
                    fontWeight: FontWeight.w800,
                    letterSpacing: -0.5,
                  ),
                ),
              ),
              ListenableBuilder(
                listenable: widget.downloads,
                builder: (_, _) {
                  if (widget.downloads.downloadedTracks.isEmpty) {
                    return const SizedBox.shrink();
                  }
                  return _MobileHeaderPill(
                    icon: Icons.play_arrow_rounded,
                    label: '离线播放',
                    primary: true,
                    onTap: () {
                      final tracks = widget.downloads.downloadedTracks.map((e) => e.track).toList();
                      widget.player.playTrack(tracks.first, newQueue: tracks);
                    },
                  );
                },
              ),
            ] else ...[
              const Expanded(
                child: Text(
                  '设置',
                  style: TextStyle(
                    color: Colors.white,
                    fontSize: 22,
                    fontWeight: FontWeight.w800,
                    letterSpacing: -0.5,
                  ),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  /// 移动端旗舰级 Liquid Glass 悬浮导航胶囊（GlassTabBar：可点按也可横向拖动，抬升折射透镜+速度液态形变+边缘弹性拉扯）
  Widget _buildMobileFloatingDock(Color accent) {
    final clampedTab = _tabIndex.clamp(0, _mobileTabs.length - 1);

    return RepaintBoundary(
      child: ListenableBuilder(
        listenable: widget.downloads,
        builder: (_, _) {
          final hasActiveDownloads = widget.downloads.activeTaskCount > 0;
          return GlassTabBar(
            selectedIndex: clampedTab,
            onSelected: _onMobileTabTap,
            accent: accent,
            height: 58,
            lowPower: widget.config.effectiveLowPower,
            items: [
              for (int i = 0; i < _mobileTabs.length; i++)
                GlassTabBarItemData(
                  icon: _mobileTabs[i].$1,
                  label: _mobileTabs[i].$2,
                  showDot: i == 2 && hasActiveDownloads,
                ),
            ],
          );
        },
      ),
    );
  }
}

class _MobileHeaderPill extends StatelessWidget {
  const _MobileHeaderPill({
    required this.icon,
    required this.label,
    required this.onTap,
    this.primary = false,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool primary;

  @override
  Widget build(BuildContext context) {
    return GlassButton(
      icon: icon,
      label: label,
      size: GlassButtonSize.sm,
      style: primary ? GlassSurfaceStyle.tinted : GlassSurfaceStyle.hybrid,
      tintColor: primary ? Colors.white : null,
      foregroundColor: primary ? const Color(0xFF0A0B12) : Colors.white,
      onTap: onTap,
    );
  }
}

class _MobileHeaderIcon extends StatelessWidget {
  const _MobileHeaderIcon({
    required this.icon,
    required this.tooltip,
    required this.onTap,
    this.spinning = false,
  });

  final IconData icon;
  final String tooltip;
  final VoidCallback onTap;
  final bool spinning;

  @override
  Widget build(BuildContext context) {
    return GlassButton(
      tooltip: tooltip,
      size: GlassButtonSize.sm,
      style: GlassSurfaceStyle.hybrid,
      onTap: spinning ? null : onTap,
      padding: EdgeInsets.zero,
      child: SizedBox(
        width: 32,
        height: 32,
        child: Center(
          child: spinning
              ? const SizedBox(
                  width: 14,
                  height: 14,
                  child: CircularProgressIndicator(strokeWidth: 1.8, color: Colors.white),
                )
              : Icon(icon, size: 17, color: Colors.white.withValues(alpha: 0.88)),
        ),
      ),
    );
  }
}

class _SidebarNavItem extends StatelessWidget {
  const _SidebarNavItem({
    required this.icon,
    required this.label,
    required this.active,
    required this.accent,
    required this.onTap,
    this.badge,
    this.badgeHighlight = false,
  });

  final IconData icon;
  final String label;
  final bool active;
  final Color accent;
  final VoidCallback onTap;
  final String? badge;
  final bool badgeHighlight;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 3),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 200),
        curve: MotionSprings.smoothOut,
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(13),
          gradient: active
              ? LinearGradient(
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                  colors: [
                    accent.withValues(alpha: 0.22),
                    Colors.white.withValues(alpha: 0.08),
                  ],
                )
              : null,
          border: active
              ? Border.all(color: accent.withValues(alpha: 0.36), width: 0.8)
              : null,
        ),
        child: Material(
          color: Colors.transparent,
          borderRadius: BorderRadius.circular(13),
          child: InkWell(
            borderRadius: BorderRadius.circular(13),
            hoverColor: Colors.white.withValues(alpha: 0.055),
            onTap: onTap,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8.5),
              child: Row(
                children: [
                  Icon(icon, size: 18, color: active ? accent : Colors.white54),
                  const SizedBox(width: 11),
                  Expanded(
                    child: Text(
                      label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        color: active ? Colors.white : Colors.white.withValues(alpha: 0.74),
                        fontSize: 13.2,
                        fontWeight: active ? FontWeight.w700 : FontWeight.w500,
                      ),
                    ),
                  ),
                  if (badge != null)
                    GlassBadge(
                      label: badge!,
                      compact: true,
                      color: badgeHighlight ? accent : null,
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
