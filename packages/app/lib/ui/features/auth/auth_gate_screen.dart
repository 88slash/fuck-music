import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../../data/repositories/app_config_repository.dart';
import '../../../domain/models/app_theme_mode.dart';
import '../../core/aurora_shader_background.dart';
import '../../core/liquid_glass.dart';
import '../../core/liquid_glass_kit.dart';

/// 门禁登录页：GPU 流体极光背景 + Liquid Glass 光学卡片 + 水滴融合 GlassActionButton + 离线模式入口
class AuthGateScreen extends StatefulWidget {
  const AuthGateScreen({super.key, required this.config});

  final AppConfigRepository config;

  @override
  State<AuthGateScreen> createState() => _AuthGateScreenState();
}

class _AuthGateScreenState extends State<AuthGateScreen> with SingleTickerProviderStateMixin {
  late final TextEditingController _pwdCtrl;
  late final TextEditingController _urlCtrl;
  late final AnimationController _shakeCtrl;

  bool _obscure = true;
  bool _showServerEdit = false;
  String? _error;
  int _actionResetKey = 0;

  @override
  void initState() {
    super.initState();
    _pwdCtrl = TextEditingController();
    _urlCtrl = TextEditingController(text: widget.config.serverUrl);
    _shakeCtrl = AnimationController(vsync: this, duration: const Duration(milliseconds: 420));
  }

  @override
  void dispose() {
    _pwdCtrl.dispose();
    _urlCtrl.dispose();
    _shakeCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final pwd = _pwdCtrl.text.trim();
    if (pwd.isEmpty) {
      _triggerError('请输入访问密码');
      throw StateError('请输入访问密码');
    }

    setState(() => _error = null);
    try {
      await widget.config.login(pwd, serverUrlOverride: _urlCtrl.text.trim());
    } catch (e) {
      _triggerError(e.toString());
      rethrow;
    }
  }

  void _triggerError(String msg) {
    HapticFeedback.heavyImpact();
    setState(() => _error = msg);
    _shakeCtrl.forward(from: 0);
  }

  @override
  Widget build(BuildContext context) {
    const accent = Color(0xFFFA2D48);

    return Scaffold(
      backgroundColor: const Color(0xFF0A0B12),
      body: AuroraShaderBackground(
        palette: DynamicPalette.defaultAurora,
        isPlaying: false,
        animate: false,
        lowPower: widget.config.lowPowerMode,
        darkenOverlay: 0.24,
        child: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(24),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 420),
                child: AnimatedBuilder(
                  animation: _shakeCtrl,
                  builder: (context, child) {
                    final offset = math.sin(_shakeCtrl.value * math.pi * 4) *
                        10 *
                        (1 - _shakeCtrl.value);
                    return Transform.translate(offset: Offset(offset, 0), child: child);
                  },
                  child: GlassCard(
                    borderRadius: BorderRadius.circular(30),
                    style: GlassSurfaceStyle.hybrid,
                    opacity: 0.44,
                    borderOpacity: 0.34,
                    enableBlur: true,
                    interactivePointerLight: true,
                    lowPower: widget.config.lowPowerMode,
                    padding: const EdgeInsets.fromLTRB(26, 30, 26, 24),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        // 液态玻璃图标基座
                        LiquidGlassSurface(
                          borderRadius: BorderRadius.circular(22),
                          style: GlassSurfaceStyle.liquid,
                          blur: 10,
                          enableBlur: false,
                          opacity: 0.30,
                          borderOpacity: 0.46,
                          customRimColor: accent,
                          padding: const EdgeInsets.all(5),
                          child: ClipRRect(
                            borderRadius: BorderRadius.circular(17),
                            child: Image.asset(
                              'assets/app_icon_master.png',
                              width: 64,
                              height: 64,
                              fit: BoxFit.cover,
                            ),
                          ),
                        ),
                        const SizedBox(height: 16),
                        const Text(
                          'Fuck Music',
                          style: TextStyle(
                            color: Colors.white,
                            fontSize: 25,
                            fontWeight: FontWeight.w800,
                            letterSpacing: -0.6,
                          ),
                        ),
                        const SizedBox(height: 6),
                        const GlassBadge(
                          label: 'LIQUID GLASS STUDIO',
                          icon: Icons.auto_awesome_rounded,
                          compact: true,
                        ),
                        const SizedBox(height: 8),
                        Text(
                          '多端原生音乐工作室 · 请输入门禁密码连接服务器',
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            color: Colors.white.withValues(alpha: 0.62),
                            fontSize: 12.8,
                          ),
                        ),
                        const SizedBox(height: 22),
                        GlassInput(
                          controller: _pwdCtrl,
                          obscureText: _obscure,
                          hintText: '输入访问密码',
                          prefixIcon: Icons.lock_outline_rounded,
                          accent: accent,
                          onSubmitted: (_) {
                            _submit().catchError((_) {});
                          },
                          onChanged: (_) {
                            if (_error != null) {
                              setState(() {
                                _error = null;
                                _actionResetKey++;
                              });
                            }
                          },
                          suffix: IconButton(
                            icon: Icon(
                              _obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined,
                              color: Colors.white.withValues(alpha: 0.58),
                              size: 19,
                            ),
                            onPressed: () => setState(() => _obscure = !_obscure),
                          ),
                        ),
                        AnimatedSize(
                          duration: const Duration(milliseconds: 240),
                          curve: const Cubic(0.16, 1.0, 0.3, 1.0),
                          child: _showServerEdit
                              ? Padding(
                                  padding: const EdgeInsets.only(top: 12),
                                  child: GlassInput(
                                    controller: _urlCtrl,
                                    labelText: '服务端地址',
                                    hintText: 'https://fuckmusic.020909.xyz',
                                    prefixIcon: Icons.dns_outlined,
                                    monospace: true,
                                    accent: accent,
                                  ),
                                )
                              : const SizedBox.shrink(),
                        ),
                        if (_error != null) ...[
                          const SizedBox(height: 12),
                          Align(
                            alignment: Alignment.centerLeft,
                            child: GlassBadge(
                              label: _error!,
                              icon: Icons.error_outline_rounded,
                              color: const Color(0xFFFF4D6D),
                            ),
                          ),
                        ],
                        const SizedBox(height: 20),
                        // 标志性液态玻璃水滴融合操作按钮（点击后右端箭头水滴丝滑融入主胶囊）
                        GlassActionButton(
                          label: '验证并进入',
                          pendingLabel: '正在验证…',
                          successLabel: '验证通过',
                          errorLabel: '重新验证',
                          resetKey: _actionResetKey,
                          resetAfter: null,
                          fullWidth: true,
                          size: GlassActionSize.lg,
                          style: GlassSurfaceStyle.tinted,
                          tintColor: Colors.white,
                          foregroundColor: const Color(0xFF0A0B12),
                          onAction: _submit,
                          onActionError: (_) {},
                        ),
                        const SizedBox(height: 18),
                        GlassButtonGroup(
                          height: 36,
                          children: [
                            GlassButtonGroupItem(
                              icon: Icons.dns_outlined,
                              label: _showServerEdit ? '收起地址' : '服务器地址',
                              active: _showServerEdit,
                              activeColor: accent,
                              onTap: () => setState(() => _showServerEdit = !_showServerEdit),
                            ),
                            const GlassButtonGroupSeparator(),
                            GlassButtonGroupItem(
                              icon: Icons.offline_pin_outlined,
                              label: '离线听本地库',
                              onTap: widget.config.enterOfflineMode,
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
        ),
      ),
    );
  }
}
