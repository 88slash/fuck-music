import 'dart:io';
import 'dart:math' as math;

import 'package:file_picker/file_picker.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../../data/repositories/app_config_repository.dart';
import '../../../data/repositories/library_repository.dart';
import '../../../data/repositories/player_controller.dart';
import '../../../data/services/app_update_service.dart';
import '../../../data/services/native_bridge.dart';
import '../../../domain/models/app_theme_mode.dart';
import '../../core/liquid_glass.dart';
import '../../core/liquid_glass_kit.dart';
import '../../core/motion_physics.dart';
import '../../core/update_dialog.dart';

/// 全局液态玻璃控制中心（Apple Liquid Glass 质感）：
/// 精简为 4 组高密度玻璃卡片：歌词舞台、多端歌单同步、音质与离线下载、性能与服务器安全。
class SettingsPage extends StatefulWidget {
  const SettingsPage({
    super.key,
    required this.config,
    required this.library,
    required this.player,
    this.updater,
  });

  final AppConfigRepository config;
  final LibraryRepository library;
  final PlayerController player;
  final AppUpdateService? updater;

  @override
  State<SettingsPage> createState() => _SettingsPageState();
}

class _SettingsPageState extends State<SettingsPage> {
  late final TextEditingController _serverCtrl;
  late final TextEditingController _syncCtrl;
  bool _testingServer = false;
  String? _serverStatus;

  @override
  void initState() {
    super.initState();
    _serverCtrl = TextEditingController(text: widget.config.serverUrl);
    _syncCtrl = TextEditingController(text: widget.config.syncKey);
  }

  @override
  void dispose() {
    _serverCtrl.dispose();
    _syncCtrl.dispose();
    super.dispose();
  }

  Future<void> _testServer() async {
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      _testingServer = true;
      _serverStatus = null;
    });
    await widget.config.setServerUrl(_serverCtrl.text.trim());
    final res = await widget.config.api.probeServer();
    if (!mounted) return;
    setState(() {
      _testingServer = false;
      if (!res.reachable) {
        _serverStatus = '无法连通服务器，请检查地址与网络';
      } else if (res.supportsModernApi) {
        _serverStatus = '已连通（新版服务端：支持真鉴权、断点下载与云同步）';
      } else {
        _serverStatus = '已连通（兼容模式：建议升级服务端以解锁云同步）';
      }
    });
  }

  String _generateRandomSyncCode() {
    const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
    final rand = math.Random.secure();
    final seg1 = List.generate(4, (_) => chars[rand.nextInt(chars.length)]).join();
    final seg2 = List.generate(4, (_) => chars[rand.nextInt(chars.length)]).join();
    return 'fm-$seg1-$seg2';
  }

  @override
  Widget build(BuildContext context) {
    final isDesktop = !kIsWeb && (Platform.isMacOS || Platform.isWindows || Platform.isLinux);
    final isMac = !kIsWeb && Platform.isMacOS;
    final isAndroid = !kIsWeb && Platform.isAndroid;
    final isIOS = !kIsWeb && Platform.isIOS;

    return ListenableBuilder(
      listenable: Listenable.merge([
        widget.config,
        widget.library,
        widget.player,
        if (widget.updater != null) widget.updater!,
      ]),
      builder: (context, _) {
        final cfg = widget.config;
        final accent = cfg.resolvePalette(widget.player.palette).accent;
        final bottomPad = MediaQuery.paddingOf(context).bottom;
        final hasTrack = widget.player.currentTrack != null;

        return LayoutBuilder(
          builder: (context, constraints) {
            final wide = constraints.maxWidth >= 680;
            final hPad = wide ? 30.0 : 16.0;
            final listBottom = wide ? 124.0 : (bottomPad + (hasTrack ? 156.0 : 96.0));

            return Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 860),
                child: ListView(
                  physics: const BouncingScrollPhysics(),
                  padding: EdgeInsets.fromLTRB(hPad, wide ? 26 : 8, hPad, listBottom),
                  children: [
                    if (wide) ...[
                      const Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '设置与同步',
                            style: TextStyle(
                              color: Colors.white,
                              fontSize: 28,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -0.7,
                            ),
                          ),
                          SizedBox(height: 4),
                          Text(
                            '全局视觉主题 · 10 套歌词舞台 · 多端同步与无损下载',
                            style: TextStyle(color: Colors.white54, fontSize: 12.5),
                          ),
                        ],
                      ),
                      const SizedBox(height: 20),
                    ],

                    // 0. 播放器全局视觉主题工坊（6 套旗舰视觉皮肤实时热切）
                    _GlassSectionPanel(
                      icon: Icons.palette_rounded,
                      title: '播放器视觉主题工坊',
                      subtitle: '6 套全局氛围皮肤，实时联动背景流光、液态玻璃材质、折射描边与强调色',
                      accent: accent,
                      lowPower: cfg.lowPowerMode,
                      child: GridView.builder(
                        padding: EdgeInsets.zero,
                        shrinkWrap: true,
                        physics: const NeverScrollableScrollPhysics(),
                        itemCount: PlayerVisualTheme.values.length,
                        gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                          crossAxisCount: wide ? 3 : 2,
                          mainAxisSpacing: 10,
                          crossAxisSpacing: 10,
                          childAspectRatio: wide ? 1.44 : 1.24,
                        ),
                        itemBuilder: (_, idx) {
                          final theme = PlayerVisualTheme.values[idx];
                          final active = cfg.visualTheme == theme;
                          return _ThemePreviewCard(
                            theme: theme,
                            active: active,
                            onTap: () {
                              HapticFeedback.selectionClick();
                              cfg.setVisualTheme(theme);
                            },
                          );
                        },
                      ),
                    ),

                    const SizedBox(height: 14),

                    // 1. 歌词舞台引擎默认样式
                    _GlassSectionPanel(
                      icon: Icons.lyrics_rounded,
                      title: '歌词舞台与排版引擎',
                      subtitle: '10 套高帧率视觉风格，全屏播放页右上角也可随时热切',
                      accent: accent,
                      lowPower: cfg.lowPowerMode,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Wrap(
                            spacing: 8,
                            runSpacing: 8,
                            children: LyricVisualStyle.values.map((s) {
                              return _GlassOptionPill(
                                icon: s.icon,
                                label: s.label,
                                active: cfg.lyricStyle == s,
                                accent: accent,
                                onTap: () => cfg.setLyricStyle(s),
                              );
                            }).toList(),
                          ),
                          const SizedBox(height: 14),
                          _GlassToggleRow(
                            title: '默认显示双语译文',
                            value: cfg.lyricShowTranslation,
                            accent: accent,
                            onChanged: cfg.setLyricShowTranslation,
                          ),
                          _GlassToggleRow(
                            title: '非焦点歌词光学景深模糊',
                            value: cfg.lyricBlurEnabled,
                            accent: accent,
                            onChanged: cfg.setLyricBlurEnabled,
                          ),
                          _GlassToggleRow(
                            title: '列表歌词居中对齐',
                            value: cfg.lyricAlignCenter,
                            accent: accent,
                            showDivider: isMac,
                            onChanged: cfg.setLyricAlignCenter,
                          ),
                          if (isMac) ...[
                            _GlassToggleRow(
                              title: 'macOS 顶部状态栏实时歌词',
                              subtitle: '在系统菜单栏实时显示当前歌词，点击可快捷切歌或唤起窗口',
                              value: cfg.macStatusBarLyricsEnabled,
                              accent: accent,
                              onChanged: cfg.setMacStatusBarLyricsEnabled,
                            ),
                            _GlassToggleRow(
                              title: '状态栏同时附带双语译文',
                              subtitle: '在菜单栏原句右侧拼接中文译文（超宽时自动优雅截断）',
                              value: cfg.macStatusBarShowTranslation,
                              accent: accent,
                              showDivider: false,
                              onChanged: cfg.setMacStatusBarShowTranslation,
                            ),
                          ],
                        ],
                      ),
                    ),

                    if (isAndroid) ...[
                      const SizedBox(height: 14),
                      _GlassSectionPanel(
                        icon: Icons.widgets_rounded,
                        title: 'Android 桌面小组件工坊',
                        subtitle: '4 款液态玻璃风格桌面插件，支持封面取色、黑胶唱片、实时同步歌词与一键切歌',
                        accent: accent,
                        lowPower: cfg.lowPowerMode,
                        child: Column(
                          children: [
                            for (final item in const [
                              (
                                id: 'compact_bar',
                                size: '4×1',
                                name: '极简播控条',
                                desc: '单行悬浮玻璃胶囊 · 封面、歌名/歌词与切歌',
                                icon: Icons.view_stream_rounded,
                              ),
                              (
                                id: 'lyric_card',
                                size: '4×2',
                                name: '唱片歌词卡',
                                desc: '专辑氛围底图 · 实时双行同步歌词胶囊 + 播控',
                                icon: Icons.subtitles_rounded,
                              ),
                              (
                                id: 'vinyl_square',
                                size: '2×2',
                                name: '黑胶小方卡',
                                desc: '拟物黑胶唱片纹理封面 · 紧凑方卡随手播控',
                                icon: Icons.album_rounded,
                              ),
                              (
                                id: 'poster_stage',
                                size: '4×3',
                                name: '沉浸海报大卡',
                                desc: '大图封面 + 双行同步歌词 + 进度条 + 全尺寸播控',
                                icon: Icons.dashboard_customize_rounded,
                              ),
                            ])
                              _AndroidWidgetTile(
                                sizeBadge: item.size,
                                name: item.name,
                                desc: item.desc,
                                icon: item.icon,
                                accent: accent,
                                onPin: () async {
                                  HapticFeedback.lightImpact();
                                  final ok = await NativePlatformBridge.requestPinAndroidWidget(item.id);
                                  if (!context.mounted) return;
                                  showGlassToast(
                                    context,
                                    ok
                                        ? '已弹出系统添加确认框，确认即可放置「${item.name}」到桌面'
                                        : '当前桌面不支持应用内直加，请在手机桌面长按空白处 → 小组件 → 找到 Fuck Music 添加',
                                    icon: ok ? Icons.widgets_rounded : Icons.info_outline_rounded,
                                    accent: accent,
                                    duration: const Duration(seconds: 3),
                                  );
                                },
                              ),
                          ],
                        ),
                      ),
                    ],

                    const SizedBox(height: 14),

                    // 2. 多端歌单同步码
                    _GlassSectionPanel(
                      icon: Icons.cloud_sync_rounded,
                      title: '多端歌单同步码',
                      subtitle: '与门禁密码解耦。多端与网页版填同一个同步码即自动双向合并',
                      accent: accent,
                      lowPower: cfg.lowPowerMode,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          _GlassInputWell(
                            controller: _syncCtrl,
                            hintText: '至少 4 位，如 fm-my-playlists',
                            monospace: true,
                            suffix: IconButton(
                              tooltip: '随机生成同步码',
                              icon: const Icon(Icons.casino_outlined, color: Colors.white60, size: 19),
                              onPressed: () => setState(() => _syncCtrl.text = _generateRandomSyncCode()),
                            ),
                          ),
                          const SizedBox(height: 12),
                          Wrap(
                            spacing: 10,
                            runSpacing: 8,
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: [
                              GlassActionButton(
                                label: '保存并立即同步',
                                pendingLabel: '同步中…',
                                successLabel: '同步完成',
                                errorLabel: '重试同步',
                                icon: Icons.sync_rounded,
                                size: GlassActionSize.md,
                                style: GlassSurfaceStyle.tinted,
                                tintColor: Colors.white,
                                foregroundColor: const Color(0xFF0A0B12),
                                enabled: !widget.library.syncing,
                                onAction: () async {
                                  FocusManager.instance.primaryFocus?.unfocus();
                                  final key = _syncCtrl.text.trim();
                                  if (key.length < 4) {
                                    if (context.mounted) {
                                      showGlassToast(
                                        context,
                                        '同步码至少需要 4 位字符',
                                        icon: Icons.warning_amber_rounded,
                                        accent: Colors.amberAccent,
                                      );
                                    }
                                    throw StateError('同步码太短');
                                  }
                                  final res = await widget.library.syncNow(overrideSyncKey: key);
                                  if (context.mounted) {
                                    showGlassToast(
                                      context,
                                      '同步完成：共 ${res.count} 个歌单（rev ${res.rev}）',
                                      icon: Icons.cloud_done_rounded,
                                      accent: const Color(0xFF4ADE80),
                                    );
                                  }
                                },
                                onActionError: (e) {
                                  if (context.mounted && !e.toString().contains('同步码太短')) {
                                    showGlassToast(
                                      context,
                                      '$e',
                                      icon: Icons.error_outline_rounded,
                                      accent: const Color(0xFFFF6B81),
                                    );
                                  }
                                },
                              ),
                              if (cfg.syncKey.isNotEmpty)
                                GlassButton(
                                  label: '关闭同步',
                                  size: GlassButtonSize.md,
                                  onTap: () async {
                                    await cfg.setSyncKey('');
                                    _syncCtrl.clear();
                                  },
                                ),
                            ],
                          ),
                          if (widget.library.lastSyncMessage != null) ...[
                            const SizedBox(height: 10),
                            Text(
                              widget.library.lastSyncMessage!,
                              style: TextStyle(color: Colors.white.withValues(alpha: 0.56), fontSize: 12),
                            ),
                          ],
                        ],
                      ),
                    ),

                    const SizedBox(height: 14),

                    // 3. 音质与离线下载落盘
                    _GlassSectionPanel(
                      icon: Icons.high_quality_rounded,
                      title: '音质与离线下载落盘',
                      subtitle: '手机端自动写入系统可见音乐目录；下载时可选服务端自动转码为车载格式',
                      accent: accent,
                      lowPower: cfg.lowPowerMode,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const _GlassFieldLabel('首选音质（拿不到自动降级）'),
                          const SizedBox(height: 8),
                          Wrap(
                            spacing: 8,
                            runSpacing: 8,
                            children: AudioQuality.values.map((q) {
                              return _GlassOptionPill(
                                label: q.label,
                                active: cfg.preferredQuality == q,
                                accent: accent,
                                onTap: () => cfg.setPreferredQuality(q),
                              );
                            }).toList(),
                          ),
                          if (cfg.profiles.isNotEmpty) ...[
                            const SizedBox(height: 16),
                            const _GlassFieldLabel('下载时服务端自动转码预设'),
                            const SizedBox(height: 8),
                            LiquidGlassSurface(
                              borderRadius: BorderRadius.circular(15),
                              style: GlassSurfaceStyle.hybrid,
                              tint: const Color(0xFF141828),
                              opacity: 0.24,
                              borderOpacity: 0.24,
                              blur: 0,
                              showShadow: false,
                              lowPower: cfg.effectiveLowPower,
                              padding: const EdgeInsets.symmetric(horizontal: 14),
                              child: DropdownButtonHideUnderline(
                                child: DropdownButton<String>(
                                  isExpanded: true,
                                  value: cfg.profiles.any((p) => p.id == cfg.autoConvertProfileId)
                                      ? cfg.autoConvertProfileId
                                      : '',
                                  dropdownColor: const Color(0xF5141826),
                                  borderRadius: BorderRadius.circular(15),
                                  style: const TextStyle(color: Colors.white, fontSize: 13),
                                  items: [
                                    const DropdownMenuItem(value: '', child: Text('不转码（保留原音频格式与内嵌封面）')),
                                    ...cfg.profiles.map(
                                      (p) => DropdownMenuItem(value: p.id, child: Text('${p.name} (${p.format})')),
                                    ),
                                  ],
                                  onChanged: (v) => cfg.setAutoConvertProfileId(v ?? ''),
                                ),
                              ),
                            ),
                          ],
                          if (isDesktop) ...[
                            const SizedBox(height: 16),
                            LiquidGlassSurface(
                              borderRadius: BorderRadius.circular(16),
                              style: GlassSurfaceStyle.hybrid,
                              tint: const Color(0xFF141828),
                              opacity: 0.22,
                              borderOpacity: 0.22,
                              blur: 0,
                              showShadow: false,
                              lowPower: cfg.effectiveLowPower,
                              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                              child: Row(
                                children: [
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        const Text(
                                          '桌面下载目录',
                                          style: TextStyle(color: Colors.white, fontSize: 13.5, fontWeight: FontWeight.w600),
                                        ),
                                        const SizedBox(height: 2),
                                        Text(
                                          cfg.desktopDownloadDir.isEmpty
                                              ? '默认：系统 Downloads/fuck-music'
                                              : cfg.desktopDownloadDir,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: TextStyle(color: Colors.white.withValues(alpha: 0.52), fontSize: 12),
                                        ),
                                      ],
                                    ),
                                  ),
                                  const SizedBox(width: 10),
                                  _GlassActionButton(
                                    icon: Icons.folder_open_rounded,
                                    label: '选择目录',
                                    onTap: () async {
                                      final picked = await FilePicker.getDirectoryPath(
                                        dialogTitle: '选择音乐下载保存文件夹',
                                      );
                                      if (picked != null && picked.isNotEmpty) {
                                        await cfg.setDesktopDownloadDir(picked);
                                      }
                                    },
                                  ),
                                ],
                              ),
                            ),
                          ],
                          const SizedBox(height: 10),
                          _GlassToggleRow(
                            title: '按歌单名自动建子文件夹',
                            value: cfg.groupByPlaylist,
                            accent: accent,
                            onChanged: cfg.setGroupByPlaylist,
                          ),
                          _GlassToggleRow(
                            title: '同步保存独立 .lrc 歌词文件',
                            value: cfg.saveLrc,
                            accent: accent,
                            showDivider: false,
                            onChanged: cfg.setSaveLrc,
                          ),
                        ],
                      ),
                    ),

                    const SizedBox(height: 14),

                    // 4. 性能引擎与服务器安全
                    _GlassSectionPanel(
                      icon: Icons.speed_rounded,
                      title: '极速性能引擎与服务器安全',
                      subtitle: '低端安卓自动降载保满帧；可手动切换极速流畅或旗舰全效模式',
                      accent: accent,
                      lowPower: cfg.effectiveLowPower,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const _GlassFieldLabel('渲染性能档位'),
                          const SizedBox(height: 8),
                          GlassTabs<PerformanceTier>(
                            value: cfg.performanceTier,
                            accent: accent,
                            height: 38,
                            expand: true,
                            onChanged: cfg.setPerformanceTier,
                            options: const [
                              GlassTabOption(
                                value: PerformanceTier.auto,
                                label: '智能自适应',
                                icon: Icons.auto_mode_rounded,
                              ),
                              GlassTabOption(
                                value: PerformanceTier.ultraFast,
                                label: '极速流畅',
                                icon: Icons.bolt_rounded,
                              ),
                              GlassTabOption(
                                value: PerformanceTier.flagship,
                                label: '旗舰全效',
                                icon: Icons.auto_awesome_rounded,
                              ),
                            ],
                          ),
                          const SizedBox(height: 8),
                          Text(
                            cfg.deviceTotalRamMb > 0
                                ? '${cfg.performanceTier.description}（当前设备：${(cfg.deviceTotalRamMb / 1024).toStringAsFixed(1)} GB 内存 · ${cfg.deviceCpuCores} 核${cfg.deviceIsLowEnd ? ' · 已自动启用低端机零卡顿优化' : ''}）'
                                : cfg.performanceTier.description,
                            style: TextStyle(color: Colors.white.withValues(alpha: 0.50), fontSize: 11.5),
                          ),
                          const SizedBox(height: 14),
                          Divider(height: 1, color: Colors.white.withValues(alpha: 0.06)),
                          const SizedBox(height: 14),
                          const _GlassFieldLabel('服务端地址'),
                          const SizedBox(height: 8),
                          _GlassInputWell(
                            controller: _serverCtrl,
                            hintText: 'https://fuckmusic.020909.xyz',
                            monospace: true,
                          ),
                          const SizedBox(height: 12),
                          Wrap(
                            spacing: 10,
                            runSpacing: 8,
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: [
                              GlassActionButton(
                                label: '保存并检测连通性',
                                pendingLabel: '检测中…',
                                successLabel: '已检测',
                                icon: Icons.radar_rounded,
                                size: GlassActionSize.md,
                                style: GlassSurfaceStyle.hybrid,
                                enabled: !_testingServer,
                                onAction: _testServer,
                              ),
                              GlassButton(
                                icon: Icons.logout_rounded,
                                label: '退出登录',
                                size: GlassButtonSize.md,
                                style: GlassSurfaceStyle.tinted,
                                tintColor: const Color(0xFFFF4D6D),
                                foregroundColor: Colors.white,
                                onTap: cfg.logout,
                              ),
                            ],
                          ),
                          if (_serverStatus != null) ...[
                            const SizedBox(height: 10),
                            Text(_serverStatus!, style: const TextStyle(color: Colors.white70, fontSize: 12.2)),
                          ],
                        ],
                      ),
                    ),

                    if (widget.updater != null) ...[
                      const SizedBox(height: 14),
                      _GlassSectionPanel(
                        icon: Icons.system_update_rounded,
                        title: '软件版本与自动更新',
                        subtitle: isMac
                            ? '接入 GitHub Releases · 支持免沙盒一键替换并自动重启'
                            : isAndroid
                                ? '接入 GitHub Releases · 支持应用内 SHA-256 校验与覆盖升级'
                                : '接入 GitHub Releases · 随时获取最新版本与更新日志',
                        accent: accent,
                        lowPower: cfg.effectiveLowPower,
                        child: Builder(
                          builder: (context) {
                            final updater = widget.updater!;
                            final remote = updater.latestRelease;
                            final checking = updater.phase == UpdatePhase.checking;

                            return Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  children: [
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          Text(
                                            '当前版本 v${updater.currentVersion} (Build ${updater.currentBuildNumber})',
                                            style: const TextStyle(
                                              color: Colors.white,
                                              fontSize: 14,
                                              fontWeight: FontWeight.w700,
                                            ),
                                          ),
                                          const SizedBox(height: 3),
                                          Text(
                                            updater.errorMessage ??
                                                updater.statusMessage ??
                                                '发布源：github.com/${AppUpdateService.defaultGithubRepo}',
                                            style: TextStyle(
                                              color: updater.errorMessage != null
                                                  ? const Color(0xFFFF8FA3)
                                                  : Colors.white.withValues(alpha: 0.52),
                                              fontSize: 11.8,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                    if (updater.hasUpdate && remote != null)
                                      GlassBadge(
                                        label: '新版 v${remote.version}',
                                        color: accent,
                                        compact: true,
                                      ),
                                  ],
                                ),
                                const SizedBox(height: 10),
                                _GlassToggleRow(
                                  title: '启动时自动静默检查新版本',
                                  subtitle: '发现新版时弹出液态玻璃更新提示，不会打断播放',
                                  value: cfg.autoCheckUpdates,
                                  accent: accent,
                                  showDivider: false,
                                  onChanged: cfg.setAutoCheckUpdates,
                                ),
                                const SizedBox(height: 8),
                                Wrap(
                                  spacing: 10,
                                  runSpacing: 8,
                                  crossAxisAlignment: WrapCrossAlignment.center,
                                  children: [
                                    if (updater.hasUpdate && remote != null)
                                      GlassActionButton(
                                        label: isMac
                                            ? '一键更新到 v${remote.version}'
                                            : '立即更新 v${remote.version}',
                                        icon: Icons.download_for_offline_rounded,
                                        size: GlassActionSize.md,
                                        style: GlassSurfaceStyle.tinted,
                                        tintColor: Colors.white,
                                        foregroundColor: const Color(0xFF0A0B12),
                                        resetAfter: const Duration(milliseconds: 500),
                                        onAction: () => showAppUpdateDialog(
                                          context,
                                          updater: updater,
                                          config: cfg,
                                          accent: accent,
                                        ),
                                      ),
                                    GlassActionButton(
                                      label: '检查更新',
                                      pendingLabel: '检查中…',
                                      successLabel: '已检查',
                                      icon: Icons.refresh_rounded,
                                      size: GlassActionSize.md,
                                      style: GlassSurfaceStyle.hybrid,
                                      enabled: !checking,
                                      onAction: () async {
                                        final found = await updater.checkForUpdate(
                                          silent: false,
                                          forceRefresh: true,
                                        );
                                        if (!context.mounted) return;
                                        if (found) {
                                          await showAppUpdateDialog(
                                            context,
                                            updater: updater,
                                            config: cfg,
                                            accent: accent,
                                          );
                                        } else if (updater.phase == UpdatePhase.upToDate) {
                                          showGlassToast(
                                            context,
                                            updater.statusMessage ?? '当前已是最新版本',
                                            icon: Icons.check_circle_outline_rounded,
                                            accent: accent,
                                          );
                                        }
                                      },
                                    ),
                                    GlassButton(
                                      icon: Icons.open_in_new_rounded,
                                      label: 'GitHub Releases',
                                      size: GlassButtonSize.md,
                                      onTap: updater.openReleasePage,
                                    ),
                                    if (isIOS)
                                      GlassButton(
                                        icon: Icons.copy_rounded,
                                        label: '复制 AltStore 源',
                                        size: GlassButtonSize.md,
                                        onTap: () async {
                                          await Clipboard.setData(
                                            ClipboardData(text: updater.altStoreSourceUrl),
                                          );
                                          if (context.mounted) {
                                            showGlassToast(
                                              context,
                                              '已复制 SideStore / AltStore 源地址',
                                              icon: Icons.copy_rounded,
                                              accent: accent,
                                            );
                                          }
                                        },
                                      ),
                                  ],
                                ),
                              ],
                            );
                          },
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            );
          },
        );
      },
    );
  }
}

class _GlassSectionPanel extends StatelessWidget {
  const _GlassSectionPanel({
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.accent,
    required this.lowPower,
    required this.child,
  });

  final IconData icon;
  final String title;
  final String subtitle;
  final Color accent;
  final bool lowPower;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final isMobile = !kIsWeb && (Platform.isAndroid || Platform.isIOS);
    return RepaintBoundary(
      child: GlassCard(
        borderRadius: BorderRadius.circular(24),
        style: GlassSurfaceStyle.hybrid,
        opacity: 0.30,
        borderOpacity: 0.28,
        // 移动端滚动列表内卡片免 BackdropFilter 实时重模糊，滑动满血 120Hz 且不发热
        enableBlur: !isMobile,
        interactivePointerLight: !isMobile,
        padding: const EdgeInsets.all(18),
        lowPower: lowPower,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Container(
                  width: 32,
                  height: 32,
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(10),
                    color: accent.withValues(alpha: 0.18),
                    border: Border.all(color: accent.withValues(alpha: 0.36), width: 0.7),
                  ),
                  child: Icon(icon, size: 17, color: accent),
                ),
                const SizedBox(width: 11),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title,
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 15.5,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.2,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        subtitle,
                        style: TextStyle(color: Colors.white.withValues(alpha: 0.48), fontSize: 11.8),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 15),
            child,
          ],
        ),
      ),
    );
  }
}

class _GlassFieldLabel extends StatelessWidget {
  const _GlassFieldLabel(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    return Text(
      text,
      style: TextStyle(
        color: Colors.white.withValues(alpha: 0.62),
        fontSize: 12,
        fontWeight: FontWeight.w600,
        letterSpacing: 0.2,
      ),
    );
  }
}

class _GlassOptionPill extends StatelessWidget {
  const _GlassOptionPill({
    required this.label,
    required this.active,
    required this.accent,
    required this.onTap,
    this.icon,
  });

  final String label;
  final bool active;
  final Color accent;
  final VoidCallback onTap;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    return GlassOptionChip(
      label: label,
      active: active,
      accent: accent,
      onTap: onTap,
      icon: icon,
    );
  }
}

class _GlassToggleRow extends StatelessWidget {
  const _GlassToggleRow({
    required this.title,
    required this.value,
    required this.accent,
    required this.onChanged,
    this.subtitle,
    this.showDivider = true,
  });

  final String title;
  final String? subtitle;
  final bool value;
  final Color accent;
  final ValueChanged<bool> onChanged;
  final bool showDivider;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: () {
            HapticFeedback.selectionClick();
            onChanged(!value);
          },
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 11),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title,
                        style: const TextStyle(color: Colors.white, fontSize: 13.8, fontWeight: FontWeight.w500),
                      ),
                      if (subtitle != null) ...[
                        const SizedBox(height: 2),
                        Text(
                          subtitle!,
                          style: TextStyle(color: Colors.white.withValues(alpha: 0.45), fontSize: 11.5),
                        ),
                      ],
                    ],
                  ),
                ),
                const SizedBox(width: 12),
                GlassSwitch(
                  value: value,
                  accent: accent,
                  height: 27,
                  onChanged: onChanged,
                ),
              ],
            ),
          ),
        ),
        if (showDivider) Divider(height: 1, color: Colors.white.withValues(alpha: 0.06)),
      ],
    );
  }
}

class _GlassInputWell extends StatelessWidget {
  const _GlassInputWell({
    required this.controller,
    required this.hintText,
    this.monospace = false,
    this.suffix,
  });

  final TextEditingController controller;
  final String hintText;
  final bool monospace;
  final Widget? suffix;

  @override
  Widget build(BuildContext context) {
    return GlassInput(
      controller: controller,
      hintText: hintText,
      monospace: monospace,
      suffix: suffix,
    );
  }
}

class _GlassActionButton extends StatelessWidget {
  const _GlassActionButton({
    required this.label,
    this.icon,
    this.onTap,
  });

  final String label;
  final IconData? icon;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return GlassButton(
      icon: icon,
      label: label,
      size: GlassButtonSize.sm,
      style: GlassSurfaceStyle.hybrid,
      onTap: onTap,
    );
  }
}

class _AndroidWidgetTile extends StatelessWidget {
  const _AndroidWidgetTile({
    required this.sizeBadge,
    required this.name,
    required this.desc,
    required this.icon,
    required this.accent,
    required this.onPin,
  });

  final String sizeBadge;
  final String name;
  final String desc;
  final IconData icon;
  final Color accent;
  final Future<void> Function() onPin;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 9),
      child: LiquidGlassSurface(
        borderRadius: BorderRadius.circular(16),
        style: GlassSurfaceStyle.hybrid,
        tint: const Color(0xFF141828),
        opacity: 0.22,
        borderOpacity: 0.24,
        blur: 0,
        showShadow: false,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        child: Row(
          children: [
            Container(
              width: 38,
              height: 38,
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(11),
                color: accent.withValues(alpha: 0.16),
                border: Border.all(color: accent.withValues(alpha: 0.35), width: 0.7),
              ),
              child: Icon(icon, size: 19, color: accent),
            ),
            const SizedBox(width: 11),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Flexible(
                        child: Text(
                          name,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 13.5,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      GlassBadge(label: sizeBadge, compact: true),
                    ],
                  ),
                  const SizedBox(height: 2.5),
                  Text(
                    desc,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: Colors.white.withValues(alpha: 0.48), fontSize: 11.2),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            GlassActionButton(
              label: '添加',
              pendingLabel: '请求中…',
              successLabel: '已请求',
              icon: Icons.add_rounded,
              size: GlassActionSize.sm,
              style: GlassSurfaceStyle.tinted,
              tintColor: Colors.white,
              foregroundColor: const Color(0xFF0A0B12),
              onAction: onPin,
            ),
          ],
        ),
      ),
    );
  }
}

/// 播放器全局视觉主题可视化预览卡片（含 3 色流光预览窗、微缩玻璃岛、折射边框与标签）
class _ThemePreviewCard extends StatelessWidget {
  const _ThemePreviewCard({
    required this.theme,
    required this.active,
    required this.onTap,
  });

  final PlayerVisualTheme theme;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c0 = theme.previewColors[0];
    final c1 = theme.previewColors[1];
    final c2 = theme.previewColors[2];
    final isOled = theme == PlayerVisualTheme.oledPureInk;
    final isCyber = theme == PlayerVisualTheme.cyberNeon;

    return TactilePress(
      onTap: onTap,
      pressedScale: 0.96,
      child: LiquidGlassSurface(
        borderRadius: BorderRadius.circular(19),
        style: active ? GlassSurfaceStyle.tinted : GlassSurfaceStyle.hybrid,
        tint: active ? c0 : const Color(0xFF141828),
        customRimColor: active ? c0 : theme.rimTint,
        opacity: active ? 0.22 : 0.22,
        borderOpacity: active ? 0.72 : 0.26,
        blur: 0,
        showShadow: active,
        padding: const EdgeInsets.all(10),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            // 微缩主题氛围舞台预览
            Expanded(
              child: ClipRRect(
                borderRadius: BorderRadius.circular(11),
                child: Container(
                  width: double.infinity,
                  decoration: BoxDecoration(
                    color: isOled ? theme.scaffoldColor : null,
                    gradient: isOled
                        ? null
                        : LinearGradient(
                            begin: Alignment.topLeft,
                            end: Alignment.bottomRight,
                            colors: [
                              Color.alphaBlend(c0.withValues(alpha: 0.58), theme.scaffoldColor),
                              Color.alphaBlend(c1.withValues(alpha: 0.44), theme.scaffoldColor),
                              c2,
                            ],
                          ),
                    border: Border.all(
                      color: theme.rimTint.withValues(alpha: isOled ? 0.28 : 0.22),
                      width: 0.7,
                    ),
                  ),
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      // 赛博点阵装饰 / OLED 极细发光轨
                      if (isCyber)
                        Positioned(
                          right: -12,
                          top: -12,
                          child: Container(
                            width: 48,
                            height: 48,
                            decoration: BoxDecoration(
                              shape: BoxShape.circle,
                              gradient: RadialGradient(
                                colors: [
                                  c1.withValues(alpha: 0.65),
                                  Colors.transparent,
                                ],
                              ),
                            ),
                          ),
                        ),
                      // 模拟播放器微缩玻璃卡片 + 音轨条
                      Padding(
                        padding: const EdgeInsets.all(7),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Row(
                              children: [
                                Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 5.5, vertical: 1.5),
                                  decoration: BoxDecoration(
                                    borderRadius: BorderRadius.circular(6),
                                    color: Colors.black.withValues(alpha: 0.48),
                                    border: Border.all(
                                      color: theme.rimTint.withValues(alpha: 0.34),
                                      width: 0.55,
                                    ),
                                  ),
                                  child: Text(
                                    theme.badge,
                                    style: TextStyle(
                                      color: isOled ? Colors.white : c0,
                                      fontSize: 9,
                                      fontWeight: FontWeight.w800,
                                      height: 1.15,
                                    ),
                                  ),
                                ),
                                const Spacer(),
                                if (active)
                                  Container(
                                    width: 16,
                                    height: 16,
                                    decoration: BoxDecoration(
                                      shape: BoxShape.circle,
                                      color: c0,
                                      boxShadow: [
                                        BoxShadow(color: c0.withValues(alpha: 0.65), blurRadius: 8),
                                      ],
                                    ),
                                    child: const Icon(Icons.check_rounded, size: 11, color: Colors.black),
                                  ),
                              ],
                            ),
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4.5),
                              decoration: BoxDecoration(
                                borderRadius: BorderRadius.circular(7),
                                color: theme.glassTint.withValues(alpha: isOled ? 0.92 : 0.72),
                                border: Border.all(
                                  color: theme.rimTint.withValues(alpha: 0.28),
                                  width: 0.6,
                                ),
                              ),
                              child: Row(
                                children: [
                                  Container(
                                    width: 12,
                                    height: 12,
                                    decoration: BoxDecoration(
                                      borderRadius: BorderRadius.circular(3.5),
                                      gradient: LinearGradient(colors: [c0, c1]),
                                    ),
                                  ),
                                  const SizedBox(width: 5),
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        Container(
                                          height: 3.2,
                                          width: 34,
                                          decoration: BoxDecoration(
                                            borderRadius: BorderRadius.circular(2),
                                            color: Colors.white.withValues(alpha: 0.88),
                                          ),
                                        ),
                                        const SizedBox(height: 2.5),
                                        Container(
                                          height: 2.4,
                                          width: 22,
                                          decoration: BoxDecoration(
                                            borderRadius: BorderRadius.circular(2),
                                            color: c0.withValues(alpha: 0.85),
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                  Container(
                                    width: 10,
                                    height: 10,
                                    decoration: BoxDecoration(
                                      shape: BoxShape.circle,
                                      color: c0,
                                    ),
                                  ),
                                ],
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
            const SizedBox(height: 7),
            Row(
              children: [
                Icon(
                  theme.icon,
                  size: 13.5,
                  color: active ? c0 : Colors.white60,
                ),
                const SizedBox(width: 5),
                Expanded(
                  child: Text(
                    theme.label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      color: Colors.white,
                      fontSize: 12.6,
                      fontWeight: FontWeight.w800,
                      letterSpacing: -0.2,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 1.5),
            Text(
              theme.subtitle,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: Colors.white.withValues(alpha: 0.48),
                fontSize: 10.2,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
