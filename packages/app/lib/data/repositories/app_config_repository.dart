import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../domain/models/app_theme_mode.dart';
import '../../domain/models/music_models.dart';
import '../services/api_client.dart';

/// 全局应用配置与鉴权状态管理（持久化到 SharedPreferences）。
class AppConfigRepository extends ChangeNotifier {
  static const defaultServerUrl = 'https://fuckmusic.020909.xyz';

  static const _kServerUrl = 'fm_server_url';
  static const _kAuthToken = 'fm_auth_token';
  static const _kSyncKey = 'fm_sync_key';
  static const _kSyncRev = 'fm_sync_rev';
  static const _kQuality = 'fm_preferred_quality';
  static const _kConvertProfile = 'fm_auto_convert_profile';
  static const _kDesktopDownloadDir = 'fm_desktop_download_dir';
  static const _kGroupByPlaylist = 'fm_group_by_playlist';
  static const _kSaveLrc = 'fm_save_lrc';
  static const _kLowPowerMode = 'fm_low_power_mode';
  static const _kLyricStyle = 'fm_lyric_style';
  static const _kLyricFontScale = 'fm_lyric_font_scale';
  static const _kLyricBlur = 'fm_lyric_blur';
  static const _kLyricShowTranslation = 'fm_lyric_show_translation';
  static const _kLyricAlignCenter = 'fm_lyric_align_center';
  static const _kLyricOffsetMs = 'fm_lyric_offset_ms';
  static const _kMacStatusBarLyrics = 'fm_mac_status_bar_lyrics';
  static const _kMacStatusBarTranslation = 'fm_mac_status_bar_translation';
  static const _kVisualTheme = 'fm_visual_theme';
  static const _kPerformanceTier = 'fm_performance_tier';
  static const _kAutoCheckUpdates = 'fm_auto_check_updates';
  static const _kIgnoredUpdateTag = 'fm_ignored_update_tag';

  SharedPreferences? _prefs;
  late final MusicApiClient api;

  bool _initialized = false;
  bool get initialized => _initialized;

  bool _authenticated = false;
  bool get authenticated => _authenticated;

  bool _modernBackend = true;
  bool get modernBackend => _modernBackend;

  String _serverUrl = defaultServerUrl;
  String get serverUrl => _serverUrl;

  String _authToken = '';
  String get authToken => _authToken;

  String _syncKey = '';
  String get syncKey => _syncKey;

  int _syncRev = 0;
  int get syncRev => _syncRev;

  AudioQuality _preferredQuality = AudioQuality.q320;
  AudioQuality get preferredQuality => _preferredQuality;

  String _autoConvertProfileId = '';
  String get autoConvertProfileId => _autoConvertProfileId;

  String _desktopDownloadDir = '';
  String get desktopDownloadDir => _desktopDownloadDir;

  bool _groupByPlaylist = true;
  bool get groupByPlaylist => _groupByPlaylist;

  bool _saveLrc = true;
  bool get saveLrc => _saveLrc;

  bool _lowPowerMode = false;
  bool get lowPowerMode => _lowPowerMode;

  LyricVisualStyle _lyricStyle = LyricVisualStyle.amllFluid;
  LyricVisualStyle get lyricStyle => _lyricStyle;

  double _lyricFontScale = 1.0;
  double get lyricFontScale => _lyricFontScale;

  bool _lyricBlurEnabled = true;
  bool get lyricBlurEnabled => _lyricBlurEnabled;

  bool _lyricShowTranslation = true;
  bool get lyricShowTranslation => _lyricShowTranslation;

  bool _lyricAlignCenter = false;
  bool get lyricAlignCenter => _lyricAlignCenter;

  int _lyricOffsetMs = 0;
  int get lyricOffsetMs => _lyricOffsetMs;

  bool _macStatusBarLyricsEnabled = true;
  bool get macStatusBarLyricsEnabled => _macStatusBarLyricsEnabled;

  bool _macStatusBarShowTranslation = false;
  bool get macStatusBarShowTranslation => _macStatusBarShowTranslation;

  PlayerVisualTheme _visualTheme = PlayerVisualTheme.auroraAdaptive;
  PlayerVisualTheme get visualTheme => _visualTheme;

  PerformanceTier _performanceTier = PerformanceTier.auto;
  PerformanceTier get performanceTier => _performanceTier;

  bool _autoCheckUpdates = true;
  bool get autoCheckUpdates => _autoCheckUpdates;

  String _ignoredUpdateTag = '';
  String get ignoredUpdateTag => _ignoredUpdateTag;

  /// Android 运行时硬件自检结果（用于自动识别低端/小内存手机）
  bool _deviceIsLowEnd = false;
  bool get deviceIsLowEnd => _deviceIsLowEnd;

  int _deviceTotalRamMb = 0;
  int get deviceTotalRamMb => _deviceTotalRamMb;

  int _deviceCpuCores = 0;
  int get deviceCpuCores => _deviceCpuCores;

  static bool get _isAndroid => !kIsWeb && Platform.isAndroid;

  /// 是否处于极速低负载渲染模式（显式极速/低功耗，或低端安卓手机在自适应模式下自动触发）
  bool get effectiveLowPower {
    if (_lowPowerMode || _performanceTier == PerformanceTier.ultraFast) return true;
    if (_performanceTier == PerformanceTier.flagship) return false;
    return _deviceIsLowEnd;
  }

  /// 是否允许实时 BackdropFilter 离屏高斯模糊：
  /// Android 在智能自适应与极速模式下默认关闭实时离屏模糊（改用零离屏多段光学玻璃，GPU 提速 ~20x），
  /// 仅桌面端、iOS 或显式开启「旗舰全效」时启用 BackdropFilter。
  bool get allowLiveBackdropBlur {
    if (effectiveLowPower || _visualTheme == PlayerVisualTheme.oledPureInk) return false;
    if (_isAndroid && _performanceTier != PerformanceTier.flagship) return false;
    return true;
  }

  /// 全屏播放页是否运行 24fps GPU 片元着色器（低端/极速模式下零 GPU 消耗静帧多极光渐变）
  bool get allowFullscreenShader {
    if (effectiveLowPower || _visualTheme == PlayerVisualTheme.oledPureInk) return false;
    if (_isAndroid && _performanceTier == PerformanceTier.auto && _deviceTotalRamMb > 0 && _deviceTotalRamMb < 6144) {
      return false;
    }
    return true;
  }

  /// 非焦点歌词是否允许逐行 ImageFilter.blur 景深（低端/极速模式下改用零离屏透明度与缩放景深）
  bool get allowLyricBlur => _lyricBlurEnabled && !effectiveLowPower;

  /// 歌词逐字扫光 Ticker 刷新间隔（ms）：极速 50ms(20fps) / Android 自适应 33ms(30fps) / 桌面与旗舰 16ms(60fps)
  int get lyricTickIntervalMs {
    if (effectiveLowPower) return 50;
    if (_isAndroid && _performanceTier != PerformanceTier.flagship) return 33;
    return 16;
  }

  /// 接收 Android 原生硬件探测数据，自动为低端机启用零卡顿渲染策略
  void applyDeviceHardwareProfile({
    required int totalRamMb,
    required int cpuCores,
    required bool isLowRamDevice,
    required int sdkInt,
  }) {
    final lowEnd = isLowRamDevice ||
        (totalRamMb > 0 && totalRamMb <= 4608) ||
        (cpuCores > 0 && cpuCores <= 4) ||
        (sdkInt > 0 && sdkInt < 29);
    final changed = _deviceIsLowEnd != lowEnd ||
        _deviceTotalRamMb != totalRamMb ||
        _deviceCpuCores != cpuCores;
    _deviceIsLowEnd = lowEnd;
    _deviceTotalRamMb = totalRamMb;
    _deviceCpuCores = cpuCores;
    if (changed) notifyListeners();
  }

  /// 根据当前全局主题融合封面色板，驱动全局强调色、背景流光与小组件底色
  DynamicPalette resolvePalette(DynamicPalette coverPalette) =>
      _visualTheme.resolvePalette(coverPalette);

  List<PlatformMeta> _platforms = PlatformMeta.fallbackList;
  List<PlatformMeta> get platforms => _platforms;

  List<ConvertProfileItem> _profiles = const [];
  List<ConvertProfileItem> get profiles => _profiles;

  AppConfigRepository() {
    api = MusicApiClient(
      getBaseUrl: () => _serverUrl,
      getToken: () => _authToken,
      onUnauthorized: () {
        if (_authenticated) {
          logout();
        }
      },
    );
  }

  Future<void> init() async {
    _prefs = await SharedPreferences.getInstance();
    _serverUrl = _prefs?.getString(_kServerUrl)?.trim() ?? defaultServerUrl;
    if (_serverUrl.isEmpty) _serverUrl = defaultServerUrl;

    _authToken = _prefs?.getString(_kAuthToken) ?? '';
    _syncKey = _prefs?.getString(_kSyncKey) ?? '';
    _syncRev = _prefs?.getInt(_kSyncRev) ?? 0;
    _preferredQuality = AudioQuality.fromCode(_prefs?.getString(_kQuality));
    _autoConvertProfileId = _prefs?.getString(_kConvertProfile) ?? '';
    _desktopDownloadDir = _prefs?.getString(_kDesktopDownloadDir) ?? '';
    _groupByPlaylist = _prefs?.getBool(_kGroupByPlaylist) ?? true;
    _saveLrc = _prefs?.getBool(_kSaveLrc) ?? true;
    _lowPowerMode = _prefs?.getBool(_kLowPowerMode) ?? false;

    final lyricStyleIdx = _prefs?.getInt(_kLyricStyle) ?? 0;
    _lyricStyle = LyricVisualStyle.values[lyricStyleIdx.clamp(0, LyricVisualStyle.values.length - 1)];
    _lyricFontScale = (_prefs?.getDouble(_kLyricFontScale) ?? 1.0).clamp(0.85, 1.35);
    _lyricBlurEnabled = _prefs?.getBool(_kLyricBlur) ?? true;
    _lyricShowTranslation = _prefs?.getBool(_kLyricShowTranslation) ?? true;
    _lyricAlignCenter = _prefs?.getBool(_kLyricAlignCenter) ?? false;
    _lyricOffsetMs = (_prefs?.getInt(_kLyricOffsetMs) ?? 0).clamp(-3000, 3000);
    _macStatusBarLyricsEnabled = _prefs?.getBool(_kMacStatusBarLyrics) ?? true;
    _macStatusBarShowTranslation = _prefs?.getBool(_kMacStatusBarTranslation) ?? false;
    _visualTheme = PlayerVisualTheme.fromId(_prefs?.getString(_kVisualTheme));
    final savedTier = _prefs?.getString(_kPerformanceTier);
    if (savedTier != null) {
      _performanceTier = PerformanceTier.fromId(savedTier);
    } else if (_lowPowerMode) {
      _performanceTier = PerformanceTier.ultraFast;
    }
    _autoCheckUpdates = _prefs?.getBool(_kAutoCheckUpdates) ?? true;
    _ignoredUpdateTag = _prefs?.getString(_kIgnoredUpdateTag) ?? '';

    // 零阻塞首屏启动：无论是否已登录，网络探活全部异步在后台完成，不卡主屏 1 毫秒
    if (_authToken.isNotEmpty) {
      _authenticated = true;
      unawaited(_verifyOnlineInBackground());
    } else {
      unawaited(_probeUnauthenticatedInBackground());
    }

    _initialized = true;
    notifyListeners();
  }

  Future<void> _probeUnauthenticatedInBackground() async {
    try {
      final probe = await api.probeServer();
      _modernBackend = probe.supportsModernApi;
      if (probe.reachable && !probe.authEnabled && !_authenticated) {
        _authenticated = true;
        notifyListeners();
        unawaited(refreshCatalogMeta());
      }
    } catch (_) {
      // 保持未登录页，允许用户离线切换或输入密码
    }
  }

  Future<void> _verifyOnlineInBackground() async {
    try {
      final probe = await api.probeServer();
      if (!probe.reachable) return;
      _modernBackend = probe.supportsModernApi;
      if (probe.supportsModernApi && probe.authEnabled) {
        final ok = await api.checkAuthValid();
        if (!ok) {
          await logout();
          return;
        }
      }
      await refreshCatalogMeta();
      notifyListeners();
    } catch (_) {
      // 网络波动不踢出用户
    }
  }

  Future<void> refreshCatalogMeta() async {
    try {
      final res = await api.fetchCatalogMeta();
      if (res.platforms.isNotEmpty) _platforms = res.platforms;
      _profiles = res.profiles;
      notifyListeners();
    } catch (_) {
      // 保留内置兜底平台表
    }
  }

  Future<void> login(String password, {String? serverUrlOverride}) async {
    if (serverUrlOverride != null && serverUrlOverride.trim().isNotEmpty) {
      await setServerUrl(serverUrlOverride.trim());
    }
    final res = await api.login(password);
    _authToken = res.token;
    _modernBackend = res.modernAuth;
    _authenticated = true;
    await _prefs?.setString(_kAuthToken, _authToken);
    notifyListeners();
    unawaited(refreshCatalogMeta());
  }

  /// 离线进入：无网时依然允许进入已下载本地音乐库听歌
  void enterOfflineMode() {
    _authenticated = true;
    notifyListeners();
  }

  Future<void> logout() async {
    _authToken = '';
    _authenticated = false;
    await _prefs?.remove(_kAuthToken);
    notifyListeners();
  }

  Future<void> setServerUrl(String url) async {
    final cleaned = url.trim().replaceAll(RegExp(r'/+$'), '');
    if (cleaned.isEmpty) return;
    _serverUrl = cleaned;
    await _prefs?.setString(_kServerUrl, cleaned);
    notifyListeners();
  }

  Future<void> setSyncKey(String key) async {
    final cleaned = key.trim();
    if (cleaned != _syncKey) {
      _syncKey = cleaned;
      _syncRev = 0;
      await _prefs?.setString(_kSyncKey, _syncKey);
      await _prefs?.setInt(_kSyncRev, 0);
      notifyListeners();
    }
  }

  Future<void> setSyncRev(int rev) async {
    _syncRev = rev;
    await _prefs?.setInt(_kSyncRev, rev);
    notifyListeners();
  }

  Future<void> setPreferredQuality(AudioQuality q) async {
    _preferredQuality = q;
    await _prefs?.setString(_kQuality, q.code);
    notifyListeners();
  }

  Future<void> setAutoConvertProfileId(String id) async {
    _autoConvertProfileId = id;
    await _prefs?.setString(_kConvertProfile, id);
    notifyListeners();
  }

  Future<void> setDesktopDownloadDir(String dir) async {
    _desktopDownloadDir = dir.trim();
    await _prefs?.setString(_kDesktopDownloadDir, _desktopDownloadDir);
    notifyListeners();
  }

  Future<void> setGroupByPlaylist(bool v) async {
    _groupByPlaylist = v;
    await _prefs?.setBool(_kGroupByPlaylist, v);
    notifyListeners();
  }

  Future<void> setSaveLrc(bool v) async {
    _saveLrc = v;
    await _prefs?.setBool(_kSaveLrc, v);
    notifyListeners();
  }

  Future<void> setLowPowerMode(bool v) async {
    _lowPowerMode = v;
    _performanceTier = v ? PerformanceTier.ultraFast : PerformanceTier.auto;
    await _prefs?.setBool(_kLowPowerMode, v);
    await _prefs?.setString(_kPerformanceTier, _performanceTier.id);
    notifyListeners();
  }

  Future<void> setPerformanceTier(PerformanceTier tier) async {
    if (_performanceTier == tier && _lowPowerMode == (tier == PerformanceTier.ultraFast)) return;
    _performanceTier = tier;
    _lowPowerMode = tier == PerformanceTier.ultraFast;
    await _prefs?.setString(_kPerformanceTier, tier.id);
    await _prefs?.setBool(_kLowPowerMode, _lowPowerMode);
    notifyListeners();
  }

  Future<void> setLyricStyle(LyricVisualStyle style) async {
    if (_lyricStyle == style) return;
    _lyricStyle = style;
    await _prefs?.setInt(_kLyricStyle, style.index);
    notifyListeners();
  }

  void cycleLyricStyle() {
    final next = LyricVisualStyle.values[(_lyricStyle.index + 1) % LyricVisualStyle.values.length];
    unawaited(setLyricStyle(next));
  }

  Future<void> setLyricFontScale(double scale) async {
    final clamped = scale.clamp(0.85, 1.35);
    if ((_lyricFontScale - clamped).abs() < 0.001) return;
    _lyricFontScale = clamped;
    await _prefs?.setDouble(_kLyricFontScale, clamped);
    notifyListeners();
  }

  Future<void> setLyricBlurEnabled(bool v) async {
    if (_lyricBlurEnabled == v) return;
    _lyricBlurEnabled = v;
    await _prefs?.setBool(_kLyricBlur, v);
    notifyListeners();
  }

  Future<void> setLyricShowTranslation(bool v) async {
    if (_lyricShowTranslation == v) return;
    _lyricShowTranslation = v;
    await _prefs?.setBool(_kLyricShowTranslation, v);
    notifyListeners();
  }

  Future<void> setLyricAlignCenter(bool v) async {
    if (_lyricAlignCenter == v) return;
    _lyricAlignCenter = v;
    await _prefs?.setBool(_kLyricAlignCenter, v);
    notifyListeners();
  }

  Future<void> setLyricOffsetMs(int offsetMs) async {
    final clamped = offsetMs.clamp(-3000, 3000);
    if (_lyricOffsetMs == clamped) return;
    _lyricOffsetMs = clamped;
    await _prefs?.setInt(_kLyricOffsetMs, clamped);
    notifyListeners();
  }

  Future<void> setMacStatusBarLyricsEnabled(bool v) async {
    if (_macStatusBarLyricsEnabled == v) return;
    _macStatusBarLyricsEnabled = v;
    await _prefs?.setBool(_kMacStatusBarLyrics, v);
    notifyListeners();
  }

  Future<void> setMacStatusBarShowTranslation(bool v) async {
    if (_macStatusBarShowTranslation == v) return;
    _macStatusBarShowTranslation = v;
    await _prefs?.setBool(_kMacStatusBarTranslation, v);
    notifyListeners();
  }

  Future<void> setVisualTheme(PlayerVisualTheme theme) async {
    if (_visualTheme == theme) return;
    _visualTheme = theme;
    await _prefs?.setString(_kVisualTheme, theme.id);
    notifyListeners();
  }

  Future<void> setAutoCheckUpdates(bool v) async {
    if (_autoCheckUpdates == v) return;
    _autoCheckUpdates = v;
    await _prefs?.setBool(_kAutoCheckUpdates, v);
    notifyListeners();
  }

  Future<void> setIgnoredUpdateTag(String tag) async {
    final clean = tag.trim();
    if (_ignoredUpdateTag == clean) return;
    _ignoredUpdateTag = clean;
    await _prefs?.setString(_kIgnoredUpdateTag, clean);
    notifyListeners();
  }
}

void unawaited(Future<void> future) {
  future.catchError((_) {});
}
