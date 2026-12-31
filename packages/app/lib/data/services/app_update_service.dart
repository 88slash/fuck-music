import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart' as crypto;
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../repositories/app_config_repository.dart';
import 'native_bridge.dart';

enum UpdatePhase {
  idle,
  checking,
  upToDate,
  available,
  downloading,
  verifying,
  installing,
  needsPermission,
  restarting,
  error,
}

class UpdateAssetInfo {
  const UpdateAssetInfo({
    required this.name,
    required this.downloadUrl,
    this.proxyUrl = '',
    this.size = 0,
    this.sha256 = '',
    this.kind = 'file',
  });

  final String name;
  final String downloadUrl;
  final String proxyUrl;
  final int size;
  final String sha256;
  final String kind;

  factory UpdateAssetInfo.fromJson(Map<String, dynamic> json) {
    return UpdateAssetInfo(
      name: (json['name'] ?? '').toString(),
      downloadUrl: (json['downloadUrl'] ?? '').toString(),
      proxyUrl: (json['proxyUrl'] ?? '').toString(),
      size: (json['size'] as num?)?.toInt() ?? 0,
      sha256: (json['sha256'] ?? '').toString().trim().toLowerCase(),
      kind: (json['kind'] ?? 'file').toString(),
    );
  }
}

class AppReleaseInfo {
  const AppReleaseInfo({
    required this.repo,
    required this.tag,
    required this.version,
    required this.buildNumber,
    required this.publishedAt,
    required this.notes,
    required this.force,
    required this.htmlUrl,
    required this.platform,
    this.asset,
  });

  final String repo;
  final String tag;
  final String version;
  final int buildNumber;
  final String publishedAt;
  final String notes;
  final bool force;
  final String htmlUrl;
  final String platform;
  final UpdateAssetInfo? asset;

  String get displayVersion => 'v$version (Build $buildNumber)';
}

/// 跨平台 GitHub Releases 自动更新引擎：
/// - 优先经由自有后端 /api/app/update 查询（3 分钟缓存，国内直连不超时），异常自动直连 GitHub API 兜底；
/// - 下载优先走 GitHub Releases CDN 跑满带宽，如遇网络受阻自动无缝回退自有服务器加速代理；
/// - 下载后强制执行流式 SHA-256 完整性校验；
/// - macOS 免沙盒自动解压、原子替换当前 .app 并重启；Android 应用内拉起覆盖安装器；iOS 支持直链与 AltStore 源。
class AppUpdateService extends ChangeNotifier {
  AppUpdateService({required this.config})
      : _dio = Dio(
          BaseOptions(
            connectTimeout: const Duration(seconds: 12),
            receiveTimeout: const Duration(minutes: 10),
            followRedirects: true,
            maxRedirects: 8,
            validateStatus: (code) => code != null && code < 500,
          ),
        );

  static const String defaultGithubRepo = '88slash/fuck-music';
  static const String fallbackVersion = String.fromEnvironment('FM_APP_VERSION', defaultValue: '1.0.0');
  static const int fallbackBuildNumber = int.fromEnvironment('FM_BUILD_NUMBER', defaultValue: 1);

  final AppConfigRepository config;
  final Dio _dio;

  String _currentVersion = fallbackVersion;
  String get currentVersion => _currentVersion;

  int _currentBuildNumber = fallbackBuildNumber;
  int get currentBuildNumber => _currentBuildNumber;

  UpdatePhase _phase = UpdatePhase.idle;
  UpdatePhase get phase => _phase;

  AppReleaseInfo? _latestRelease;
  AppReleaseInfo? get latestRelease => _latestRelease;

  bool _hasUpdate = false;
  bool get hasUpdate => _hasUpdate;

  double _downloadProgress = 0;
  double get downloadProgress => _downloadProgress;

  int _receivedBytes = 0;
  int get receivedBytes => _receivedBytes;

  int _totalBytes = 0;
  int get totalBytes => _totalBytes;

  double _speedBytesPerSec = 0;
  double get speedBytesPerSec => _speedBytesPerSec;

  bool _usingMirrorProxy = false;
  bool get usingMirrorProxy => _usingMirrorProxy;

  String? _statusMessage;
  String? get statusMessage => _statusMessage;

  String? _errorMessage;
  String? get errorMessage => _errorMessage;

  String? _downloadedFilePath;
  String? get downloadedFilePath => _downloadedFilePath;

  CancelToken? _downloadCancel;
  bool _autoPromptedThisSession = false;

  String get currentPlatform {
    if (kIsWeb) return 'web';
    if (Platform.isAndroid) return 'android';
    if (Platform.isMacOS) return 'macos';
    if (Platform.isIOS) return 'ios';
    if (Platform.isWindows) return 'windows';
    return 'linux';
  }

  String get altStoreSourceUrl => '${config.api.normalizedBaseUrl}/api/app/altstore.json';

  String get releasesPageUrl =>
      _latestRelease?.htmlUrl ?? 'https://github.com/$defaultGithubRepo/releases';

  bool get isBusy =>
      _phase == UpdatePhase.checking ||
      _phase == UpdatePhase.downloading ||
      _phase == UpdatePhase.verifying ||
      _phase == UpdatePhase.installing ||
      _phase == UpdatePhase.restarting;

  Future<void> init() async {
    final nativeVer = await NativePlatformBridge.getAppVersion();
    if (nativeVer != null) {
      _currentVersion = nativeVer.version;
      _currentBuildNumber = nativeVer.buildNumber;
      notifyListeners();
    }
  }

  /// 比较语义化版本号与递增构建号（主版本.次版本.修订号 优先，一致时比较 buildNumber）
  static bool isRemoteNewer({
    required String currentVersion,
    required int currentBuild,
    required String remoteVersion,
    required int remoteBuild,
  }) {
    final cur = _parseSemver(currentVersion);
    final rem = _parseSemver(remoteVersion);
    for (var i = 0; i < 3; i++) {
      if (rem[i] != cur[i]) return rem[i] > cur[i];
    }
    return remoteBuild > currentBuild;
  }

  static List<int> _parseSemver(String raw) {
    final clean = raw.trim().replaceFirst(RegExp(r'^[vV]'), '').split('+').first.split('-').first;
    final parts = clean.split('.');
    return List<int>.generate(3, (i) {
      if (i >= parts.length) return 0;
      return int.tryParse(parts[i].trim()) ?? 0;
    });
  }

  static ({String version, int buildNumber}) parseTagVersion(String tag) {
    final cleaned = tag.trim().replaceFirst(RegExp(r'^[vV]'), '');
    final plusIdx = cleaned.indexOf('+');
    if (plusIdx > 0) {
      final ver = cleaned.substring(0, plusIdx).trim();
      final build = int.tryParse(cleaned.substring(plusIdx + 1).trim()) ?? 1;
      return (version: ver.isEmpty ? '1.0.0' : ver, buildNumber: build > 0 ? build : 1);
    }
    return (version: cleaned.isEmpty ? '1.0.0' : cleaned, buildNumber: 1);
  }

  static String _detectKind(String name) {
    final lower = name.toLowerCase();
    if (lower.endsWith('.apk')) return 'apk';
    if (lower.endsWith('.zip')) return 'zip';
    if (lower.endsWith('.dmg')) return 'dmg';
    if (lower.endsWith('.ipa')) return 'ipa';
    if (lower.endsWith('.exe')) return 'exe';
    return 'file';
  }

  /// 解析后端 /api/app/update 响应结构
  static AppReleaseInfo? parseServerUpdatePayload(Map<String, dynamic> data) {
    if (data['hasRelease'] != true) return null;
    final version = (data['version'] ?? '').toString().trim();
    if (version.isEmpty) return null;
    final assetJson = data['asset'] is Map<String, dynamic>
        ? data['asset'] as Map<String, dynamic>
        : null;
    return AppReleaseInfo(
      repo: (data['repo'] ?? defaultGithubRepo).toString(),
      tag: (data['tag'] ?? 'v$version').toString(),
      version: version,
      buildNumber: (data['buildNumber'] as num?)?.toInt() ?? 1,
      publishedAt: (data['publishedAt'] ?? '').toString(),
      notes: (data['notes'] ?? '').toString().trim(),
      force: data['force'] == true,
      htmlUrl: (data['htmlUrl'] ?? 'https://github.com/$defaultGithubRepo/releases').toString(),
      platform: (data['platform'] ?? '').toString(),
      asset: assetJson != null ? UpdateAssetInfo.fromJson(assetJson) : null,
    );
  }

  /// 直连 GitHub Releases API 兜底解析（服务端未升级或离线时依然可用）
  static AppReleaseInfo? parseGithubReleaseJson(
    Map<String, dynamic> releaseJson, {
    required String platform,
    String repo = defaultGithubRepo,
    Map<String, dynamic>? manifestJson,
  }) {
    final tag = (releaseJson['tag_name'] ?? '').toString().trim();
    if (tag.isEmpty) return null;

    final rawAssets = (releaseJson['assets'] as List? ?? const [])
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .toList();

    final tagParsed = parseTagVersion(tag);
    final version = (manifestJson?['version'] ?? tagParsed.version).toString().trim();
    final buildNumber = (manifestJson?['buildNumber'] as num?)?.toInt() ?? tagParsed.buildNumber;
    final notes = (manifestJson?['notes'] ?? releaseJson['body'] ?? '').toString().trim();
    final force = manifestJson?['force'] == true;
    final publishedAt = (manifestJson?['publishedAt'] ?? releaseJson['published_at'] ?? '').toString();
    final htmlUrl = (releaseJson['html_url'] ?? 'https://github.com/$repo/releases').toString();

    final platformsMap = manifestJson?['platforms'] is Map
        ? Map<String, dynamic>.from(manifestJson!['platforms'] as Map)
        : const <String, dynamic>{};
    final manifestEntry = platformsMap[platform] is Map
        ? Map<String, dynamic>.from(platformsMap[platform] as Map)
        : null;

    Map<String, dynamic>? matched;
    final manifestFileName = (manifestEntry?['fileName'] ?? '').toString().trim();
    if (manifestFileName.isNotEmpty) {
      for (final a in rawAssets) {
        if ((a['name'] ?? '').toString() == manifestFileName) {
          matched = a;
          break;
        }
      }
    }
    matched ??= _matchPlatformAsset(platform, rawAssets);

    UpdateAssetInfo? assetInfo;
    if (matched != null) {
      final name = (matched['name'] ?? '').toString();
      assetInfo = UpdateAssetInfo(
        name: name,
        downloadUrl: (manifestEntry?['url'] ?? matched['browser_download_url'] ?? '').toString(),
        size: (matched['size'] as num?)?.toInt() ?? (manifestEntry?['size'] as num?)?.toInt() ?? 0,
        sha256: (manifestEntry?['sha256'] ?? '').toString().trim().toLowerCase(),
        kind: (manifestEntry?['kind'] ?? _detectKind(name)).toString(),
      );
    }

    return AppReleaseInfo(
      repo: repo,
      tag: tag,
      version: version,
      buildNumber: buildNumber > 0 ? buildNumber : 1,
      publishedAt: publishedAt,
      notes: notes,
      force: force,
      htmlUrl: htmlUrl,
      platform: platform,
      asset: assetInfo,
    );
  }

  static Map<String, dynamic>? _matchPlatformAsset(
    String platform,
    List<Map<String, dynamic>> assets,
  ) {
    Map<String, dynamic>? findWhere(bool Function(String lower) test) {
      for (final a in assets) {
        final name = (a['name'] ?? '').toString().toLowerCase();
        if (test(name)) return a;
      }
      return null;
    }

    return switch (platform) {
      'android' => findWhere((n) => n.endsWith('.apk')),
      'macos' =>
        findWhere((n) => n.contains('macos') && n.endsWith('.zip')) ??
            findWhere((n) => n.endsWith('.dmg')),
      'ios' => findWhere((n) => n.endsWith('.ipa')),
      'windows' =>
        findWhere((n) => n.contains('windows') && n.endsWith('.exe')) ??
            findWhere((n) => n.contains('windows') && n.endsWith('.zip')) ??
            findWhere((n) => n.endsWith('.exe')),
      _ => null,
    };
  }

  /// 检查更新；返回 true 表示存在应当弹窗提示用户的可用新版本
  Future<bool> checkForUpdate({
    bool silent = false,
    bool forceRefresh = false,
  }) async {
    if (kIsWeb || isBusy) return false;
    if (silent && (!config.autoCheckUpdates || _autoPromptedThisSession)) {
      return false;
    }

    _phase = UpdatePhase.checking;
    _errorMessage = null;
    _statusMessage = '正在检查 GitHub Releases 最新版本…';
    notifyListeners();

    try {
      AppReleaseInfo? release = await _fetchFromServer(forceRefresh: forceRefresh);
      release ??= await _fetchDirectFromGithub();

      if (release == null) {
        _latestRelease = null;
        _hasUpdate = false;
        _phase = UpdatePhase.upToDate;
        _statusMessage = '已是最新版本（尚未发布更新包）';
        notifyListeners();
        return false;
      }

      _latestRelease = release;
      final newer = isRemoteNewer(
        currentVersion: _currentVersion,
        currentBuild: _currentBuildNumber,
        remoteVersion: release.version,
        remoteBuild: release.buildNumber,
      );
      _hasUpdate = newer;

      if (!newer) {
        _phase = UpdatePhase.upToDate;
        _statusMessage = '当前已是最新版本（v$_currentVersion）';
        notifyListeners();
        return false;
      }

      _phase = UpdatePhase.available;
      _statusMessage = '发现新版本 ${release.displayVersion}';
      notifyListeners();

      if (silent) {
        if (!release.force && config.ignoredUpdateTag == release.tag) {
          return false;
        }
        _autoPromptedThisSession = true;
      }
      return true;
    } catch (e) {
      if (silent) {
        _phase = UpdatePhase.idle;
        _statusMessage = null;
        _errorMessage = null;
      } else {
        _phase = UpdatePhase.error;
        _errorMessage = '检查更新失败：$e';
        _statusMessage = null;
      }
      notifyListeners();
      return false;
    }
  }

  Future<AppReleaseInfo?> _fetchFromServer({required bool forceRefresh}) async {
    try {
      final url = '${config.api.normalizedBaseUrl}/api/app/update';
      final res = await _dio.get<dynamic>(
        url,
        queryParameters: {
          'platform': currentPlatform,
          if (forceRefresh) 'refresh': '1',
        },
        options: Options(receiveTimeout: const Duration(seconds: 12)),
      );
      if (res.statusCode == 200 && res.data is Map<String, dynamic>) {
        final body = res.data as Map<String, dynamic>;
        if (body['ok'] == true && body['data'] is Map<String, dynamic>) {
          return parseServerUpdatePayload(body['data'] as Map<String, dynamic>);
        }
      }
    } catch (_) {
      // 服务端不可达或未升级接口时自动回退直连 GitHub API
    }
    return null;
  }

  Future<AppReleaseInfo?> _fetchDirectFromGithub() async {
    final res = await _dio.get<dynamic>(
      'https://api.github.com/repos/$defaultGithubRepo/releases/latest',
      options: Options(
        headers: const {
          'accept': 'application/vnd.github+json',
          'user-agent': 'fuck-music-client-updater/1.0',
        },
        receiveTimeout: const Duration(seconds: 12),
      ),
    );
    if (res.statusCode == 404) return null;
    if (res.statusCode != 200 || res.data is! Map<String, dynamic>) {
      throw Exception('GitHub API 返回 HTTP ${res.statusCode}');
    }
    final releaseJson = res.data as Map<String, dynamic>;
    Map<String, dynamic>? manifestJson;

    final rawAssets = (releaseJson['assets'] as List? ?? const []).whereType<Map>();
    for (final item in rawAssets) {
      if ((item['name'] ?? '').toString().toLowerCase() == 'update-manifest.json') {
        final url = (item['browser_download_url'] ?? '').toString();
        if (url.isNotEmpty) {
          try {
            final mRes = await _dio.get<dynamic>(
              url,
              options: Options(
                responseType: ResponseType.plain,
                receiveTimeout: const Duration(seconds: 10),
              ),
            );
            if (mRes.statusCode == 200 && mRes.data is String) {
              final decoded = jsonDecode(mRes.data as String);
              if (decoded is Map<String, dynamic>) {
                manifestJson = decoded;
              }
            }
          } catch (_) {}
        }
        break;
      }
    }

    return parseGithubReleaseJson(
      releaseJson,
      platform: currentPlatform,
      repo: defaultGithubRepo,
      manifestJson: manifestJson,
    );
  }

  Future<void> skipCurrentRemoteVersion() async {
    final tag = _latestRelease?.tag;
    if (tag != null && tag.isNotEmpty) {
      await config.setIgnoredUpdateTag(tag);
    }
  }

  void cancelDownload() {
    _downloadCancel?.cancel('用户取消下载');
    _downloadCancel = null;
    if (_phase == UpdatePhase.downloading) {
      _phase = _hasUpdate ? UpdatePhase.available : UpdatePhase.idle;
      _statusMessage = '已取消下载';
      _speedBytesPerSec = 0;
      notifyListeners();
    }
  }

  Future<void> openReleasePage() async {
    final uri = Uri.tryParse(releasesPageUrl);
    if (uri != null) {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    }
  }

  /// 下载并按平台执行安装：
  /// - Android：下载 APK → SHA-256 校验 → 拉起系统安装器覆盖升级；
  /// - macOS：下载 .zip → SHA-256 校验 → 免沙盒解压原子替换 .app 并自动重启；
  /// - iOS：跳转下载 IPA（同时支持在设置中一键复制 AltStore/SideStore 订阅源）；
  /// - Windows：下载安装程序 → 校验 → 启动安装。
  Future<void> downloadAndInstall() async {
    final release = _latestRelease;
    final asset = release?.asset;
    if (release == null || asset == null || asset.downloadUrl.isEmpty) {
      await openReleasePage();
      return;
    }

    // iOS 系统禁止应用内覆盖安装，直接拉起系统下载 IPA 或引导侧载工具更新
    if (!kIsWeb && Platform.isIOS) {
      final uri = Uri.tryParse(asset.downloadUrl);
      if (uri != null) {
        await launchUrl(uri, mode: LaunchMode.externalApplication);
      }
      return;
    }

    _downloadCancel?.cancel();
    _downloadCancel = CancelToken();

    _phase = UpdatePhase.downloading;
    _errorMessage = null;
    _usingMirrorProxy = false;
    _downloadProgress = 0;
    _receivedBytes = 0;
    _totalBytes = asset.size;
    _speedBytesPerSec = 0;
    _statusMessage = '正在从 GitHub Releases 高速下载…';
    notifyListeners();

    try {
      final tempDir = await getTemporaryDirectory();
      final updateDir = Directory(p.join(tempDir.path, 'updates'));
      if (!await updateDir.exists()) {
        await updateDir.create(recursive: true);
      }

      // 清理历史残留包，避免占用手机存储空间
      await for (final entity in updateDir.list()) {
        try {
          if (entity is File) await entity.delete();
        } catch (_) {}
      }

      final safeName = asset.name.replaceAll(RegExp(r'[^a-zA-Z0-9._-]'), '_');
      final finalPath = p.join(updateDir.path, safeName);
      final partPath = '$finalPath.part';

      try {
        await _downloadFile(
          url: asset.downloadUrl,
          savePath: partPath,
          expectedSize: asset.size,
          cancelToken: _downloadCancel!,
        );
      } on DioException catch (e) {
        if (CancelToken.isCancel(e)) {
          rethrow;
        }
        // GitHub CDN 直连受阻时无缝切换到自有服务端加速通道重试
        if (asset.proxyUrl.isNotEmpty) {
          _usingMirrorProxy = true;
          _downloadProgress = 0;
          _receivedBytes = 0;
          _speedBytesPerSec = 0;
          _statusMessage = 'GitHub 直连受阻，已自动切换服务器加速通道…';
          notifyListeners();

          final fallbackUrl = asset.proxyUrl.startsWith('http')
              ? asset.proxyUrl
              : '${config.api.normalizedBaseUrl}${asset.proxyUrl}';
          await _downloadFile(
            url: fallbackUrl,
            savePath: partPath,
            expectedSize: asset.size,
            cancelToken: _downloadCancel!,
          );
        } else {
          rethrow;
        }
      }

      final partFile = File(partPath);
      if (!await partFile.exists() || await partFile.length() == 0) {
        throw Exception('下载的安装包为空');
      }
      final targetFile = File(finalPath);
      if (await targetFile.exists()) {
        await targetFile.delete();
      }
      await partFile.rename(finalPath);

      if (asset.sha256.isNotEmpty) {
        _phase = UpdatePhase.verifying;
        _statusMessage = '正在执行 SHA-256 完整性校验…';
        notifyListeners();

        final actualHash = await _computeFileSha256(targetFile);
        if (actualHash.toLowerCase() != asset.sha256.toLowerCase()) {
          await targetFile.delete();
          throw Exception('安装包 SHA-256 校验不匹配，已自动丢弃以保障安全');
        }
      }

      _downloadedFilePath = finalPath;
      await _installLocalFile(finalPath, asset.kind);
    } on DioException catch (e) {
      if (CancelToken.isCancel(e)) {
        _phase = UpdatePhase.available;
        _statusMessage = '已取消下载';
        notifyListeners();
        return;
      }
      _phase = UpdatePhase.error;
      _errorMessage = '下载失败：${e.message ?? '网络连接中断'}';
      _statusMessage = null;
      notifyListeners();
    } on PlatformException catch (e) {
      _phase = UpdatePhase.error;
      _errorMessage = e.message ?? '系统安装接口调用失败（${e.code}）';
      _statusMessage = null;
      notifyListeners();
    } catch (e) {
      _phase = UpdatePhase.error;
      _errorMessage = e.toString().replaceFirst('Exception: ', '');
      _statusMessage = null;
      notifyListeners();
    } finally {
      _downloadCancel = null;
    }
  }

  /// 权限授予后直接安装已下载校验完毕的本地包，无需重复下载
  Future<void> retryInstallDownloaded() async {
    final path = _downloadedFilePath;
    final kind = _latestRelease?.asset?.kind ?? 'apk';
    if (path == null || !await File(path).exists()) {
      await downloadAndInstall();
      return;
    }
    try {
      await _installLocalFile(path, kind);
    } on PlatformException catch (e) {
      _phase = UpdatePhase.error;
      _errorMessage = e.message ?? '启动安装失败';
      notifyListeners();
    } catch (e) {
      _phase = UpdatePhase.error;
      _errorMessage = e.toString();
      notifyListeners();
    }
  }

  Future<void> _downloadFile({
    required String url,
    required String savePath,
    required int expectedSize,
    required CancelToken cancelToken,
  }) async {
    var lastReportAt = DateTime.now();
    var lastBytes = 0;

    final res = await _dio.download(
      url,
      savePath,
      cancelToken: cancelToken,
      deleteOnError: true,
      options: Options(
        headers: const {'user-agent': 'fuck-music-client-updater/1.0'},
        connectTimeout: const Duration(seconds: 15),
        receiveTimeout: const Duration(minutes: 10),
      ),
      onReceiveProgress: (received, total) {
        final effectiveTotal = total > 0 ? total : expectedSize;
        final now = DateTime.now();
        final elapsedMs = now.difference(lastReportAt).inMilliseconds;
        if (elapsedMs >= 150 || (effectiveTotal > 0 && received >= effectiveTotal)) {
          final deltaBytes = received - lastBytes;
          _speedBytesPerSec = elapsedMs > 0 ? (deltaBytes * 1000.0) / elapsedMs : _speedBytesPerSec;
          _receivedBytes = received;
          _totalBytes = effectiveTotal;
          _downloadProgress = effectiveTotal > 0 ? (received / effectiveTotal).clamp(0.0, 1.0) : 0.0;
          lastReportAt = now;
          lastBytes = received;
          notifyListeners();
        }
      },
    );

    final status = res.statusCode ?? 0;
    if (status < 200 || status >= 300) {
      throw DioException(
        requestOptions: res.requestOptions,
        response: res,
        message: '下载返回 HTTP $status',
      );
    }
  }

  Future<String> _computeFileSha256(File file) async {
    final digest = await crypto.sha256.bind(file.openRead()).first;
    return digest.toString();
  }

  Future<void> _installLocalFile(String filePath, String kind) async {
    if (Platform.isAndroid) {
      _phase = UpdatePhase.installing;
      _statusMessage = '正在拉起 Android 系统安装器…';
      notifyListeners();

      final status = await NativePlatformBridge.installAndroidApk(filePath);
      if (status == 'needs_permission') {
        _phase = UpdatePhase.needsPermission;
        _statusMessage = '请在系统设置中允许「安装未知应用」，返回后点击「继续安装」即可覆盖升级';
      } else {
        _phase = UpdatePhase.installing;
        _statusMessage = '已拉起系统安装界面，确认更新后将自动覆盖升级并保留全部数据';
      }
      notifyListeners();
      return;
    }

    if (Platform.isMacOS) {
      if (kind == 'zip') {
        _phase = UpdatePhase.restarting;
        _statusMessage = '校验通过，正在原地替换应用并自动重启…';
        notifyListeners();
        await NativePlatformBridge.installMacUpdate(filePath);
        return;
      }
      _phase = UpdatePhase.installing;
      _statusMessage = '已下载新版 DMG，正在为你打开安装镜像…';
      notifyListeners();
      await Process.run('open', [filePath]);
      return;
    }

    if (Platform.isWindows) {
      _phase = UpdatePhase.installing;
      _statusMessage = '已校验完毕，正在启动新版安装程序…';
      notifyListeners();
      if (kind == 'exe') {
        await Process.start(filePath, const [], mode: ProcessStartMode.detached);
      } else {
        await Process.start('explorer.exe', ['/select,', filePath], mode: ProcessStartMode.detached);
      }
      return;
    }
  }

  static String formatBytes(int bytes) {
    if (bytes <= 0) return '未知大小';
    if (bytes < 1024) return '$bytes B';
    if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
    return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
  }
}
