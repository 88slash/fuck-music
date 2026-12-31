import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../data/repositories/app_config_repository.dart';
import '../../data/services/app_update_service.dart';
import 'liquid_glass.dart';
import 'liquid_glass_kit.dart';
import 'motion_physics.dart';

/// 液态玻璃版本更新弹窗：
/// - 展示新旧版本对比、更新日志、安装包体积与 SHA-256 安全标识；
/// - 下载阶段实时显示百分比、进度条、下载速率（MB/s）及直连/加速通道状态；
/// - macOS 支持免沙盒一键原地替换并自动重启，Android 支持覆盖安装与未知来源权限引导，iOS 支持直链与 AltStore 源。
Future<void> showAppUpdateDialog(
  BuildContext context, {
  required AppUpdateService updater,
  required AppConfigRepository config,
  required Color accent,
}) {
  return showDialog<void>(
    context: context,
    barrierDismissible: !updater.isBusy,
    barrierColor: Colors.black.withValues(alpha: 0.62),
    builder: (ctx) => _AppUpdateDialog(
      updater: updater,
      config: config,
      accent: accent,
    ),
  );
}

class _AppUpdateDialog extends StatelessWidget {
  const _AppUpdateDialog({
    required this.updater,
    required this.config,
    required this.accent,
  });

  final AppUpdateService updater;
  final AppConfigRepository config;
  final Color accent;

  @override
  Widget build(BuildContext context) {
    final isMac = !kIsWeb && Platform.isMacOS;
    final isAndroid = !kIsWeb && Platform.isAndroid;
    final isIOS = !kIsWeb && Platform.isIOS;

    return ListenableBuilder(
      listenable: updater,
      builder: (context, _) {
        final release = updater.latestRelease;
        final asset = release?.asset;
        final phase = updater.phase;
        final canDismiss = !updater.isBusy && !(release?.force ?? false);

        return PopScope(
          canPop: canDismiss,
          child: GlassDialogFrame(
            maxWidth: 450,
            lowPower: config.effectiveLowPower,
            padding: const EdgeInsets.all(22),
            child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    // 顶部标题与版本徽章
                    Row(
                      children: [
                        Container(
                          width: 42,
                          height: 42,
                          decoration: BoxDecoration(
                            borderRadius: BorderRadius.circular(13),
                            gradient: LinearGradient(
                              begin: Alignment.topLeft,
                              end: Alignment.bottomRight,
                              colors: [
                                accent.withValues(alpha: 0.92),
                                accent.withValues(alpha: 0.48),
                              ],
                            ),
                            boxShadow: [
                              BoxShadow(
                                color: accent.withValues(alpha: 0.32),
                                blurRadius: 14,
                                offset: const Offset(0, 5),
                              ),
                            ],
                          ),
                          child: Icon(
                            phase == UpdatePhase.restarting
                                ? Icons.restart_alt_rounded
                                : Icons.system_update_rounded,
                            color: Colors.white,
                            size: 22,
                          ),
                        ),
                        const SizedBox(width: 13),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              const Text(
                                '发现新版本',
                                style: TextStyle(
                                  color: Colors.white,
                                  fontSize: 17.5,
                                  fontWeight: FontWeight.w800,
                                  letterSpacing: -0.3,
                                ),
                              ),
                              const SizedBox(height: 3),
                              Text(
                                release != null
                                    ? 'v${updater.currentVersion}  →  v${release.version} (Build ${release.buildNumber})'
                                    : '当前版本 v${updater.currentVersion}',
                                style: TextStyle(
                                  color: accent,
                                  fontSize: 12.2,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                            ],
                          ),
                        ),
                        if (canDismiss)
                          IconButton(
                            onPressed: () => Navigator.of(context).pop(),
                            icon: Icon(
                              Icons.close_rounded,
                              color: Colors.white.withValues(alpha: 0.62),
                              size: 20,
                            ),
                            visualDensity: VisualDensity.compact,
                          ),
                      ],
                    ),

                    if (asset != null) ...[
                      const SizedBox(height: 14),
                      Wrap(
                        spacing: 7,
                        runSpacing: 6,
                        children: [
                          _MetaChip(
                            icon: Icons.inventory_2_outlined,
                            label: AppUpdateService.formatBytes(asset.size),
                          ),
                          if (asset.sha256.isNotEmpty)
                            const _MetaChip(
                              icon: Icons.verified_user_outlined,
                              label: 'SHA-256 校验',
                            ),
                          _MetaChip(
                            icon: Icons.bolt_rounded,
                            label: isMac
                                ? '免沙盒原地替换并重启'
                                : isAndroid
                                    ? '覆盖升级保留本地数据'
                                    : isIOS
                                        ? 'iOS 侧载 IPA'
                                        : 'GitHub Releases',
                          ),
                        ],
                      ),
                    ],

                    // 更新日志区域
                    const SizedBox(height: 14),
                    Container(
                      width: double.infinity,
                      constraints: const BoxConstraints(maxHeight: 190),
                      padding: const EdgeInsets.all(13),
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(15),
                        color: Colors.white.withValues(alpha: 0.05),
                        border: Border.all(
                          color: Colors.white.withValues(alpha: 0.08),
                          width: 0.7,
                        ),
                      ),
                      child: SingleChildScrollView(
                        physics: const BouncingScrollPhysics(),
                        child: Text(
                          (release?.notes.isNotEmpty ?? false)
                              ? release!.notes
                              : '包含性能调优、播放体验提升与已知问题修复。',
                          style: TextStyle(
                            color: Colors.white.withValues(alpha: 0.84),
                            fontSize: 12.8,
                            height: 1.55,
                          ),
                        ),
                      ),
                    ),

                    // 下载 / 校验 / 重启进度区
                    if (phase == UpdatePhase.downloading ||
                        phase == UpdatePhase.verifying ||
                        phase == UpdatePhase.installing ||
                        phase == UpdatePhase.restarting) ...[
                      const SizedBox(height: 16),
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              updater.statusMessage ?? '处理中…',
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                color: Colors.white.withValues(alpha: 0.82),
                                fontSize: 12.2,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                          if (phase == UpdatePhase.downloading && updater.totalBytes > 0) ...[
                            const SizedBox(width: 8),
                            Text(
                              '${(updater.downloadProgress * 100).round()}%',
                              style: TextStyle(
                                color: accent,
                                fontSize: 12.5,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                          ],
                        ],
                      ),
                      const SizedBox(height: 8),
                      ClipRRect(
                        borderRadius: BorderRadius.circular(6),
                        child: LinearProgressIndicator(
                          value: phase == UpdatePhase.downloading && updater.totalBytes > 0
                              ? updater.downloadProgress
                              : null,
                          minHeight: 6,
                          backgroundColor: Colors.white.withValues(alpha: 0.10),
                          valueColor: AlwaysStoppedAnimation<Color>(accent),
                        ),
                      ),
                      if (phase == UpdatePhase.downloading) ...[
                        const SizedBox(height: 6),
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Text(
                              updater.totalBytes > 0
                                  ? '${AppUpdateService.formatBytes(updater.receivedBytes)} / ${AppUpdateService.formatBytes(updater.totalBytes)}'
                                  : AppUpdateService.formatBytes(updater.receivedBytes),
                              style: TextStyle(
                                color: Colors.white.withValues(alpha: 0.48),
                                fontSize: 11,
                              ),
                            ),
                            Text(
                              updater.speedBytesPerSec > 0
                                  ? '${AppUpdateService.formatBytes(updater.speedBytesPerSec.round())}/s${updater.usingMirrorProxy ? ' · 加速通道' : ''}'
                                  : (updater.usingMirrorProxy ? '加速通道连接中…' : 'GitHub CDN 连接中…'),
                              style: TextStyle(
                                color: Colors.white.withValues(alpha: 0.48),
                                fontSize: 11,
                              ),
                            ),
                          ],
                        ),
                      ],
                    ],

                    if (phase == UpdatePhase.needsPermission) ...[
                      const SizedBox(height: 14),
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(11),
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(13),
                          color: Colors.amber.withValues(alpha: 0.14),
                          border: Border.all(
                            color: Colors.amber.withValues(alpha: 0.40),
                            width: 0.7,
                          ),
                        ),
                        child: Text(
                          updater.statusMessage ?? '请先授予「安装未知应用」权限，再点击继续安装。',
                          style: const TextStyle(color: Colors.amberAccent, fontSize: 12.2, height: 1.4),
                        ),
                      ),
                    ],

                    if (phase == UpdatePhase.error && updater.errorMessage != null) ...[
                      const SizedBox(height: 14),
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(11),
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(13),
                          color: const Color(0xFFFF4D6D).withValues(alpha: 0.14),
                          border: Border.all(
                            color: const Color(0xFFFF4D6D).withValues(alpha: 0.36),
                            width: 0.7,
                          ),
                        ),
                        child: Text(
                          updater.errorMessage!,
                          style: const TextStyle(color: Color(0xFFFF8FA3), fontSize: 12.2, height: 1.4),
                        ),
                      ),
                    ],

                    // 底部操作按钮组
                    const SizedBox(height: 18),
                    if (phase == UpdatePhase.downloading)
                      SizedBox(
                        width: double.infinity,
                        child: _DialogButton(
                          label: '取消下载',
                          onTap: updater.cancelDownload,
                        ),
                      )
                    else if (phase == UpdatePhase.verifying || phase == UpdatePhase.restarting)
                      SizedBox(
                        width: double.infinity,
                        child: _DialogButton(
                          label: phase == UpdatePhase.restarting ? '正在替换并重启…' : '校验完整性中…',
                          primary: true,
                          accent: accent,
                          onTap: null,
                        ),
                      )
                    else if (phase == UpdatePhase.needsPermission)
                      Row(
                        children: [
                          Expanded(
                            child: _DialogButton(
                              label: '稍后再说',
                              onTap: () => Navigator.of(context).pop(),
                            ),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            flex: 2,
                            child: _DialogButton(
                              label: '已授权，继续安装',
                              primary: true,
                              accent: accent,
                              onTap: updater.retryInstallDownloaded,
                            ),
                          ),
                        ],
                      )
                    else
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Row(
                            children: [
                              if (canDismiss) ...[
                                Expanded(
                                  child: _DialogButton(
                                    label: '稍后',
                                    onTap: () => Navigator.of(context).pop(),
                                  ),
                                ),
                                const SizedBox(width: 10),
                              ],
                              Expanded(
                                flex: 2,
                                child: _DialogButton(
                                  label: isIOS
                                      ? '前往下载 IPA'
                                      : isMac
                                          ? '一键更新并重启'
                                          : '立即下载并安装',
                                  primary: true,
                                  accent: accent,
                                  onTap: updater.downloadAndInstall,
                                ),
                              ),
                            ],
                          ),
                          if (isIOS) ...[
                            const SizedBox(height: 8),
                            _DialogButton(
                              label: '复制 AltStore / SideStore 自动更新源',
                              onTap: () async {
                                await Clipboard.setData(ClipboardData(text: updater.altStoreSourceUrl));
                                if (context.mounted) {
                                  showGlassToast(
                                    context,
                                    '已复制源地址，粘贴到 SideStore / AltStore 即可一键升级',
                                    icon: Icons.copy_rounded,
                                    accent: accent,
                                  );
                                }
                              },
                            ),
                          ],
                          if (canDismiss && release != null) ...[
                            const SizedBox(height: 6),
                            Row(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                TextButton(
                                  onPressed: () async {
                                    await updater.skipCurrentRemoteVersion();
                                    if (context.mounted) Navigator.of(context).pop();
                                  },
                                  style: TextButton.styleFrom(
                                    foregroundColor: Colors.white.withValues(alpha: 0.45),
                                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                                    minimumSize: Size.zero,
                                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                                  ),
                                  child: const Text('暂不提醒此版本', style: TextStyle(fontSize: 11.8)),
                                ),
                                TextButton(
                                  onPressed: updater.openReleasePage,
                                  style: TextButton.styleFrom(
                                    foregroundColor: Colors.white.withValues(alpha: 0.56),
                                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                                    minimumSize: Size.zero,
                                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                                  ),
                                  child: const Text('前往 GitHub Release →', style: TextStyle(fontSize: 11.8)),
                                ),
                              ],
                            ),
                          ],
                        ],
                      ),
                  ],
                ),
          ),
        );
      },
    );
  }
}

class _MetaChip extends StatelessWidget {
  const _MetaChip({required this.icon, required this.label});

  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) {
    return GlassBadge(icon: icon, label: label);
  }
}

class _DialogButton extends StatelessWidget {
  const _DialogButton({
    required this.label,
    required this.onTap,
    this.primary = false,
    this.accent = Colors.white,
  });

  final String label;
  final VoidCallback? onTap;
  final bool primary;
  final Color accent;

  @override
  Widget build(BuildContext context) {
    if (primary && onTap != null) {
      return GlassActionButton(
        label: label,
        pendingLabel: '准备中…',
        successLabel: '已启动',
        size: GlassActionSize.md,
        style: GlassSurfaceStyle.tinted,
        tintColor: Colors.white,
        foregroundColor: const Color(0xFF0A0B12),
        fullWidth: true,
        resetAfter: const Duration(milliseconds: 600),
        onAction: () async => onTap!(),
      );
    }
    return GlassButton(
      label: label,
      size: GlassButtonSize.md,
      style: primary ? GlassSurfaceStyle.tinted : GlassSurfaceStyle.hybrid,
      tintColor: primary ? Colors.white : null,
      foregroundColor: primary ? const Color(0xFF0A0B12) : Colors.white,
      fullWidth: true,
      onTap: onTap,
    );
  }
}
