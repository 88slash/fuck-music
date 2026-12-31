import 'dart:async';
import 'dart:collection';

import 'package:dio/dio.dart';

import '../../domain/models/music_models.dart';

/// 业务异常（携带后端返回的 code / hint）
class ApiException implements Exception {
  ApiException({
    required this.code,
    required this.message,
    this.statusCode = 0,
    this.hint,
  });

  final String code;
  final String message;
  final int statusCode;
  final String? hint;

  @override
  String toString() => hint != null && hint!.isNotEmpty ? '$message（$hint）' : message;
}

/// 当服务端尚未部署两步式 prepare-download 时触发，提示下载器降级到旧接口
class LegacyDownloadFallbackException implements Exception {
  const LegacyDownloadFallbackException();
}

/// 与 fuck-music Node 后端通信的统一 HTTP 客户端。
/// 同时兼容新版后端（HMAC Token / 同步码 / 两步断点下载）与尚未更新部署的旧版线上后端。
class MusicApiClient {
  MusicApiClient({
    required this.getBaseUrl,
    required this.getToken,
    this.onUnauthorized,
  }) : _dio = Dio(
          BaseOptions(
            connectTimeout: const Duration(seconds: 15),
            receiveTimeout: const Duration(seconds: 90),
            sendTimeout: const Duration(seconds: 30),
            validateStatus: (code) => code != null && code < 600,
          ),
        );

  final String Function() getBaseUrl;
  final String Function() getToken;
  final VoidCallback? onUnauthorized;
  final Dio _dio;

  // 短效内存 LRU 缓存：重复点开推荐歌单或热评页 0ms 瞬开，零网络等待
  static const Duration _cacheTtl = Duration(minutes: 4);
  final LinkedHashMap<String, ({DateTime at, PlaylistRecord data})> _refCache = LinkedHashMap();
  final LinkedHashMap<String, ({DateTime at, SongCommentsPage data})> _commentsCache = LinkedHashMap();

  Dio get rawDio => _dio;

  String get normalizedBaseUrl {
    final raw = getBaseUrl().trim();
    if (raw.isEmpty) return 'https://fuckmusic.020909.xyz';
    return raw.endsWith('/') ? raw.substring(0, raw.length - 1) : raw;
  }

  Map<String, String> authHeaders([Map<String, String>? extra]) {
    final token = getToken().trim();
    return {
      if (token.isNotEmpty && token != 'legacy-ok') 'x-fm-token': token,
      ...?extra,
    };
  }

  /// 将后端相对路径转为完整绝对 URL，并按需附带 ?token= 供音频引擎/原生下载器使用
  String resolveMediaUrl(String relativeOrFullUrl) {
    final full = relativeOrFullUrl.startsWith('http://') || relativeOrFullUrl.startsWith('https://')
        ? relativeOrFullUrl
        : '$normalizedBaseUrl${relativeOrFullUrl.startsWith('/') ? '' : '/'}$relativeOrFullUrl';

    final token = getToken().trim();
    if (token.isEmpty || token == 'legacy-ok') return full;
    if (RegExp(r'[?&]token=').hasMatch(full)) return full;
    final sep = full.contains('?') ? '&' : '?';
    return '$full${sep}token=${Uri.encodeQueryComponent(token)}';
  }

  Future<T> _request<T>(
    String method,
    String path, {
    Object? data,
    Map<String, dynamic>? queryParameters,
    Map<String, String>? headers,
    CancelToken? cancelToken,
    Duration? receiveTimeout,
    T Function(dynamic json)? parser,
  }) async {
    final url = '$normalizedBaseUrl$path';
    Response<dynamic> res;
    try {
      res = await _dio.request<dynamic>(
        url,
        data: data,
        queryParameters: queryParameters,
        cancelToken: cancelToken,
        options: Options(
          method: method,
          headers: authHeaders({
            if (data != null) 'content-type': 'application/json',
            ...?headers,
          }),
          receiveTimeout: receiveTimeout,
        ),
      );
    } on DioException catch (e) {
      if (e.type == DioExceptionType.cancel) {
        throw ApiException(code: 'CANCELED', message: '请求已取消');
      }
      throw ApiException(
        code: 'NETWORK',
        message: '无法连接到服务器',
        hint: '请检查网络或核对服务器地址：$normalizedBaseUrl',
      );
    }

    final status = res.statusCode ?? 0;
    final body = res.data;
    if (body is! Map<String, dynamic>) {
      throw ApiException(
        code: 'BAD_RESPONSE',
        message: '服务返回了无法解析的响应（HTTP $status）',
        statusCode: status,
      );
    }

    if (body['ok'] != true) {
      final err = body['error'] is Map<String, dynamic>
          ? body['error'] as Map<String, dynamic>
          : const <String, dynamic>{};
      final code = (err['code'] ?? 'ERROR').toString();
      if (status == 401 && code == 'UNAUTHORIZED') {
        onUnauthorized?.call();
      }
      throw ApiException(
        code: code,
        message: (err['message'] ?? '请求失败（HTTP $status）').toString(),
        statusCode: status,
        hint: err['hint']?.toString(),
      );
    }

    final payload = body['data'];
    return parser != null ? parser(payload) : payload as T;
  }

  /* ------------------------------------------------------------------ *
   * 探活与门禁鉴权（兼容新旧版本服务端）
   * ------------------------------------------------------------------ */

  static const _legacyPasswords = {'yjnb888', '19146717279', '15613233830'};

  /// 探测服务器是否可达、是否已升级支持新版鉴权/同步接口
  Future<({bool reachable, bool supportsModernApi, bool authEnabled})> probeServer() async {
    try {
      final ping = await _request<Map<String, dynamic>>('GET', '/api/ping');
      return (
        reachable: true,
        supportsModernApi: true,
        authEnabled: ping['authEnabled'] != false,
      );
    } on ApiException catch (e) {
      if (e.statusCode == 404) {
        // 旧版服务端没有 /api/ping，改试 /api/platforms 确认服务是否在线
        try {
          await _request<Map<String, dynamic>>('GET', '/api/platforms');
          return (reachable: true, supportsModernApi: false, authEnabled: true);
        } catch (_) {
          return (reachable: false, supportsModernApi: false, authEnabled: true);
        }
      }
      return (reachable: false, supportsModernApi: false, authEnabled: true);
    }
  }

  /// 使用门禁密码登录换取 Token；若服务端为旧版，自动降级校验以保证开箱即用
  Future<({String token, bool modernAuth})> login(String password) async {
    final trimmed = password.trim();
    if (trimmed.isEmpty) {
      throw ApiException(code: 'BAD_REQUEST', message: '请输入访问密码');
    }

    try {
      final data = await _request<Map<String, dynamic>>(
        'POST',
        '/api/auth/login',
        data: {'password': trimmed},
      );
      return (token: (data['token'] ?? '').toString(), modernAuth: true);
    } on ApiException catch (e) {
      if (e.statusCode == 404) {
        // 兼容尚未重新部署的老版本后端
        if (_legacyPasswords.contains(trimmed)) {
          await _request<Map<String, dynamic>>('GET', '/api/platforms');
          return (token: 'legacy-ok', modernAuth: false);
        }
        throw ApiException(code: 'UNAUTHORIZED', message: '访问密码错误', statusCode: 401);
      }
      rethrow;
    }
  }

  /// 检查当前 Token 是否仍然有效
  Future<bool> checkAuthValid() async {
    try {
      final data = await _request<Map<String, dynamic>>('GET', '/api/auth/status');
      return data['enabled'] == false || data['authenticated'] == true;
    } on ApiException catch (e) {
      if (e.statusCode == 404) {
        return getToken().isNotEmpty;
      }
      return false;
    }
  }

  /* ------------------------------------------------------------------ *
   * 平台、搜索、歌词、音源诊断
   * ------------------------------------------------------------------ */

  Future<({List<PlatformMeta> platforms, List<ConvertProfileItem> profiles})> fetchCatalogMeta() async {
    final data = await _request<Map<String, dynamic>>('GET', '/api/platforms');
    final platforms = (data['platforms'] as List<dynamic>?)
            ?.whereType<Map<String, dynamic>>()
            .map(PlatformMeta.fromJson)
            .toList() ??
        PlatformMeta.fallbackList;
    final profiles = (data['profiles'] as List<dynamic>?)
            ?.whereType<Map<String, dynamic>>()
            .map(ConvertProfileItem.fromJson)
            .toList() ??
        const <ConvertProfileItem>[];
    return (platforms: platforms, profiles: profiles);
  }

  Future<SearchResultData> search({
    required String keyword,
    required String platform,
    String type = 'track',
    int page = 1,
    int pageSize = 30,
    CancelToken? cancelToken,
  }) {
    return _request<SearchResultData>(
      'GET',
      '/api/search',
      queryParameters: {
        'keyword': keyword,
        'platform': platform,
        'type': type,
        'page': page,
        'pageSize': pageSize,
      },
      cancelToken: cancelToken,
      parser: (d) => SearchResultData.fromJson(d as Map<String, dynamic>),
    );
  }

  Future<({String? lyrics, String? tlyrics, String? rlyrics})> fetchLyrics(Track track) async {
    final data = await _request<Map<String, dynamic>>(
      'GET',
      '/api/lyrics',
      queryParameters: {
        'platform': track.platform,
        'id': track.id,
        'title': track.title,
        'artist': track.artists.join(' '),
      },
    );
    return (
      lyrics: data['lyrics']?.toString(),
      tlyrics: data['tlyrics']?.toString(),
      rlyrics: data['rlyrics']?.toString(),
    );
  }

  /// 拉取任意歌曲的网易云评论区（非网易云歌曲服务端自动精准匹配原曲，首屏带 4 分钟内存缓存）
  Future<SongCommentsPage> fetchSongComments(
    Track track, {
    String type = 'all',
    int page = 1,
    int pageSize = 20,
    int? beforeTime,
    CancelToken? cancelToken,
  }) async {
    final cacheKey = page == 1 && (beforeTime == null || beforeTime <= 0)
        ? '${track.key}:$type:$pageSize'
        : null;
    if (cacheKey != null) {
      final hit = _commentsCache[cacheKey];
      if (hit != null && DateTime.now().difference(hit.at) < _cacheTtl) {
        return hit.data;
      }
    }

    final data = await _request<Map<String, dynamic>>(
      'GET',
      '/api/comments',
      queryParameters: {
        'platform': track.platform,
        'id': track.id,
        'title': track.title,
        'artist': track.artists.join(' '),
        'type': type,
        'page': page,
        'pageSize': pageSize,
        if (beforeTime != null && beforeTime > 0) 'beforeTime': beforeTime,
      },
      cancelToken: cancelToken,
    );
    final parsed = SongCommentsPage.fromJson(data);
    if (cacheKey != null) {
      _commentsCache.remove(cacheKey);
      _commentsCache[cacheKey] = (at: DateTime.now(), data: parsed);
      while (_commentsCache.length > 32) {
        _commentsCache.remove(_commentsCache.keys.first);
      }
    }
    return parsed;
  }

  Future<({bool found, List<String> trail, String? summary})> previewResolve(
    Track track, {
    String quality = '320k',
  }) async {
    final data = await _request<Map<String, dynamic>>(
      'POST',
      '/api/resolve/preview',
      data: {
        'track': track.toJson(),
        'quality': quality,
        'crossPlatform': true,
      },
    );
    final trail = (data['trail'] as List<dynamic>?)?.map((e) => e.toString()).toList() ?? const <String>[];
    final source = data['source'] as Map<String, dynamic>?;
    final summary = source != null
        ? '${source['quality']} · ${source['format']} · ${source['resolvedBy']}'
        : null;
    return (found: data['found'] == true, trail: trail, summary: summary);
  }

  /* ------------------------------------------------------------------ *
   * 歌单导入（链接 / 文本 / 集合引用）
   * ------------------------------------------------------------------ */

  Future<({PlaylistRecord playlist, List<String> skipped})> importFromInput(
    String input, {
    String? platform,
  }) async {
    final data = await _request<Map<String, dynamic>>(
      'POST',
      '/api/import',
      data: {
        'input': input,
        if (platform != null && platform.isNotEmpty) 'platform': platform,
        'save': false,
      },
    );
    final rawPl = data['playlist'] as Map<String, dynamic>;
    final source = data['source'] as Map<String, dynamic>?;
    final now = DateTime.now().millisecondsSinceEpoch;
    final pl = PlaylistRecord.fromJson({
      ...rawPl,
      'savedAt': now,
      'updatedAt': now,
      'sourceKind': source?['kind'] ?? 'url',
      'sourceDetail': source?['detail'],
    });
    final skipped = (data['skipped'] as List<dynamic>?)?.map((e) => e.toString()).toList() ?? const <String>[];
    return (playlist: pl, skipped: skipped);
  }

  Future<PlaylistRecord> importByRef({
    required String platform,
    required String type,
    required String id,
  }) async {
    final cacheKey = '$platform:$type:$id';
    final hit = _refCache[cacheKey];
    if (hit != null && DateTime.now().difference(hit.at) < _cacheTtl) {
      return hit.data;
    }

    final data = await _request<Map<String, dynamic>>(
      'POST',
      '/api/import/ref',
      data: {
        'platform': platform,
        'type': type,
        'id': id,
        'save': false,
      },
    );
    final rawPl = data['playlist'] as Map<String, dynamic>;
    final now = DateTime.now().millisecondsSinceEpoch;
    final record = PlaylistRecord.fromJson({
      ...rawPl,
      'savedAt': now,
      'updatedAt': now,
      'sourceKind': 'url',
      'sourceDetail': cacheKey,
    });
    _refCache.remove(cacheKey);
    _refCache[cacheKey] = (at: DateTime.now(), data: record);
    while (_refCache.length > 24) {
      _refCache.remove(_refCache.keys.first);
    }
    return record;
  }

  /* ------------------------------------------------------------------ *
   * 播放流解析 & 两步式断点下载准备
   * ------------------------------------------------------------------ */

  Future<ResolvedPlayResult> resolvePlayAudio(
    Track track, {
    String quality = '320k',
  }) async {
    final data = await _request<Map<String, dynamic>>(
      'POST',
      '/api/player/resolve',
      data: {
        'track': track.toJson(),
        'quality': quality,
      },
    );
    final source = data['source'] as Map<String, dynamic>? ?? const <String, dynamic>{};
    final matched = source['matchedFrom'] as Map<String, dynamic>?;
    final rawStreamUrl = (data['streamUrl'] ?? '').toString();
    final rawDirectUrl = (source['url'] ?? '').toString().trim();
    return ResolvedPlayResult(
      streamUrl: resolveMediaUrl(rawStreamUrl),
      directUrl: rawDirectUrl.isNotEmpty ? rawDirectUrl : null,
      directPlayable: source['directPlayable'] == true && rawDirectUrl.isNotEmpty,
      quality: (source['quality'] ?? quality).toString(),
      format: (source['format'] ?? 'mp3').toString(),
      resolvedBy: (source['resolvedBy'] ?? '').toString(),
      matchedPlatform: matched?['platform']?.toString(),
      matchedScore: (matched?['score'] as num?)?.toDouble(),
      trail: (data['trail'] as List<dynamic>?)?.map((e) => e.toString()).toList() ?? const [],
    );
  }

  Future<PreparedDownload> prepareDownload({
    required Track track,
    required String quality,
    String? autoConvertProfileId,
    bool writeTags = true,
    bool verifyIntegrity = true,
    String? playlistName,
    int? index,
    CancelToken? cancelToken,
  }) async {
    try {
      final data = await _request<Map<String, dynamic>>(
        'POST',
        '/api/player/prepare-download',
        data: {
          'track': track.toJson(),
          'quality': quality,
          'crossPlatform': true,
          if (autoConvertProfileId != null && autoConvertProfileId.isNotEmpty)
            'autoConvertProfileId': autoConvertProfileId,
          'writeTags': writeTags,
          'verifyIntegrity': verifyIntegrity,
          if (playlistName != null && playlistName.isNotEmpty) 'playlistName': playlistName,
          'index': ?index,
        },
        cancelToken: cancelToken,
        receiveTimeout: const Duration(minutes: 4),
      );
      return PreparedDownload.fromJson(data);
    } on ApiException catch (e) {
      if (e.statusCode == 404) {
        throw const LegacyDownloadFallbackException();
      }
      rethrow;
    }
  }

  /* ------------------------------------------------------------------ *
   * 同步码多端歌单双向合并
   * ------------------------------------------------------------------ */

  Future<({int rev, List<PlaylistRecord> playlists, int mergedCount})> syncPullPush({
    required String syncKey,
    required int sinceRev,
    required List<PlaylistRecord> playlists,
  }) async {
    final data = await _request<Map<String, dynamic>>(
      'POST',
      '/api/sync/pull-push',
      headers: {'x-fm-sync-key': syncKey.trim()},
      data: {
        'sinceRev': sinceRev,
        'playlists': playlists.map((p) => p.toJson()).toList(),
      },
    );
    final outList = (data['playlists'] as List<dynamic>?)
            ?.whereType<Map<String, dynamic>>()
            .map(PlaylistRecord.fromJson)
            .toList() ??
        const <PlaylistRecord>[];
    return (
      rev: (data['rev'] as num?)?.toInt() ?? sinceRev,
      playlists: outList,
      mergedCount: (data['mergedCount'] as num?)?.toInt() ?? 0,
    );
  }
}

typedef VoidCallback = void Function();
