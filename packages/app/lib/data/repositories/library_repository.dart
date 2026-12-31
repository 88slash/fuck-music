import 'dart:async';

import 'package:flutter/foundation.dart';

import '../../domain/models/music_models.dart';
import '../services/api_client.dart';
import '../services/local_store.dart';
import 'app_config_repository.dart';

/// 本地优先歌单库 + 同步码多端云同步仓库。
/// - 本地使用原子 JSON 落盘（含软删除墓碑），离线秒开；
/// - 填写同步码后自动与服务端双向合并，与门禁密码解耦。
class LibraryRepository extends ChangeNotifier {
  LibraryRepository({required this.config});

  final AppConfigRepository config;
  final AtomicJsonStore _store = AtomicJsonStore('playlists_v1.json');

  final Map<String, PlaylistRecord> _records = {};
  final Set<String> _favoriteKeys = {};
  List<PlaylistRecord>? _cachedPlaylists;
  Timer? _syncDebounce;

  bool _syncing = false;
  bool get syncing => _syncing;

  String? _lastSyncMessage;
  String? get lastSyncMessage => _lastSyncMessage;

  void _invalidateCaches() {
    _cachedPlaylists = null;
    _favoriteKeys.clear();
    final fav = _records[favoritesKey];
    if (fav != null && !fav.isDeleted) {
      for (final t in fav.tracks) {
        _favoriteKeys.add(t.key);
      }
    }
  }

  List<PlaylistRecord> get playlists {
    final cached = _cachedPlaylists;
    if (cached != null) return cached;
    final list = _records.values.where((p) => !p.isDeleted).toList()
      ..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
    _cachedPlaylists = List.unmodifiable(list);
    return _cachedPlaylists!;
  }

  PlaylistRecord? getByKey(String key) {
    final p = _records[key];
    return (p != null && !p.isDeleted) ? p : null;
  }

  /// 收藏快捷歌单（固定 key：local:favorites）
  static const favoritesKey = 'local:favorites';

  /// O(1) 哈希表查收藏，千首歌单滚屏零卡顿
  bool isFavorite(Track track) => _favoriteKeys.contains(track.key);

  Future<void> init() async {
    final raw = await _store.readMap();
    if (raw != null && raw['playlists'] is List) {
      for (final item in (raw['playlists'] as List).whereType<Map<String, dynamic>>()) {
        final rec = PlaylistRecord.fromJson(item);
        _records[rec.localKey] = rec;
      }
    }
    _invalidateCaches();
    notifyListeners();

    if (config.authenticated && config.syncKey.length >= 4) {
      unawaited(syncNow(silent: true));
    }
  }

  Future<void> _persist() async {
    await _store.writeMap({
      'updatedAt': DateTime.now().millisecondsSinceEpoch,
      'playlists': _records.values.map((e) => e.toJson()).toList(),
    });
  }

  void _scheduleSync() {
    if (config.syncKey.trim().length < 4 || !config.authenticated) return;
    _syncDebounce?.cancel();
    _syncDebounce = Timer(const Duration(milliseconds: 900), () {
      unawaited(syncNow(silent: true));
    });
  }

  List<Track> _dedupe(List<Track> list) {
    final seen = <String>{};
    final out = <Track>[];
    for (final t in list) {
      final k = t.platform == 'local'
          ? 'local:${t.title.toLowerCase()}:${t.artists.join(',').toLowerCase()}'
          : t.key;
      if (seen.add(k)) out.add(t);
    }
    return out;
  }

  Future<PlaylistRecord> saveImportedPlaylist(PlaylistRecord incoming) async {
    final now = DateTime.now().millisecondsSinceEpoch;
    final existing = _records[incoming.localKey];
    final deduped = _dedupe(incoming.tracks);
    final saved = PlaylistRecord(
      id: incoming.id,
      platform: incoming.platform,
      name: incoming.name.trim().isEmpty ? '导入歌单' : incoming.name.trim(),
      localKey: incoming.localKey,
      tracks: deduped,
      savedAt: existing?.savedAt ?? now,
      updatedAt: now,
      sourceKind: incoming.sourceKind,
      sourceDetail: incoming.sourceDetail,
      cover: incoming.effectiveCover ?? existing?.cover,
      creator: incoming.creator,
      description: incoming.description,
      webUrl: incoming.webUrl,
    );
    _records[saved.localKey] = saved;
    _invalidateCaches();
    notifyListeners();
    await _persist();
    _scheduleSync();
    return saved;
  }

  Future<PlaylistRecord> createPlaylist(String name, {List<Track> tracks = const []}) async {
    final now = DateTime.now().millisecondsSinceEpoch;
    final id = 'own_${now.toRadixString(36)}';
    final record = PlaylistRecord(
      id: id,
      platform: 'local',
      name: name.trim().isEmpty ? '新歌单' : name.trim(),
      localKey: 'local:$id',
      tracks: _dedupe(tracks),
      savedAt: now,
      updatedAt: now,
      sourceKind: 'manual',
    );
    _records[record.localKey] = record;
    _invalidateCaches();
    notifyListeners();
    await _persist();
    _scheduleSync();
    return record;
  }

  Future<void> renamePlaylist(String key, String newName) async {
    final existing = _records[key];
    if (existing == null || existing.isDeleted) return;
    final cleaned = newName.trim();
    if (cleaned.isEmpty) return;
    _records[key] = existing.copyWith(
      name: cleaned,
      updatedAt: DateTime.now().millisecondsSinceEpoch,
    );
    _invalidateCaches();
    notifyListeners();
    await _persist();
    _scheduleSync();
  }

  Future<int> addTracks(String key, List<Track> incoming) async {
    final existing = _records[key];
    if (existing == null || existing.isDeleted) return 0;
    final merged = _dedupe([...existing.tracks, ...incoming]);
    final added = merged.length - existing.tracks.length;
    if (added <= 0) return 0;
    _records[key] = existing.copyWith(
      tracks: merged,
      updatedAt: DateTime.now().millisecondsSinceEpoch,
    );
    _invalidateCaches();
    notifyListeners();
    await _persist();
    _scheduleSync();
    return added;
  }

  Future<void> removeTrack(String key, String trackKey) async {
    final existing = _records[key];
    if (existing == null || existing.isDeleted) return;
    final nextTracks = existing.tracks.where((t) => t.key != trackKey).toList();
    _records[key] = existing.copyWith(
      tracks: nextTracks,
      updatedAt: DateTime.now().millisecondsSinceEpoch,
    );
    _invalidateCaches();
    notifyListeners();
    await _persist();
    _scheduleSync();
  }

  Future<bool> toggleFavorite(Track track) async {
    final now = DateTime.now().millisecondsSinceEpoch;
    final fav = _records[favoritesKey];
    if (fav == null || fav.isDeleted) {
      _records[favoritesKey] = PlaylistRecord(
        id: 'favorites',
        platform: 'local',
        name: '我喜欢的音乐',
        localKey: favoritesKey,
        tracks: [track],
        savedAt: now,
        updatedAt: now,
        sourceKind: 'manual',
      );
      _invalidateCaches();
      notifyListeners();
      await _persist();
      _scheduleSync();
      return true;
    }

    final exists = _favoriteKeys.contains(track.key);
    final next = exists
        ? fav.tracks.where((t) => t.key != track.key).toList()
        : [track, ...fav.tracks];
    _records[favoritesKey] = fav.copyWith(tracks: next, updatedAt: now);
    _invalidateCaches();
    notifyListeners();
    await _persist();
    _scheduleSync();
    return !exists;
  }

  Future<void> deletePlaylist(String key) async {
    final existing = _records[key];
    if (existing == null) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    _records[key] = existing.copyWith(
      tracks: const [],
      updatedAt: now,
      deletedAt: now,
    );
    _invalidateCaches();
    notifyListeners();
    await _persist();
    _scheduleSync();
  }

  /// 执行一次与服务端的歌单双向合并同步
  Future<({int rev, int count})> syncNow({String? overrideSyncKey, bool silent = false}) async {
    final key = (overrideSyncKey ?? config.syncKey).trim();
    if (key.length < 4) {
      throw ApiException(code: 'BAD_REQUEST', message: '同步码至少需要 4 位字符');
    }

    if (_syncing) {
      return (rev: config.syncRev, count: playlists.length);
    }

    _syncing = true;
    notifyListeners();

    try {
      final isNewSpace = overrideSyncKey != null && overrideSyncKey.trim() != config.syncKey;
      final res = await config.api.syncPullPush(
        syncKey: key,
        sinceRev: isNewSpace ? 0 : config.syncRev,
        playlists: _records.values.toList(),
      );

      _records
        ..clear()
        ..addEntries(res.playlists.map((p) => MapEntry(p.localKey, p)));
      _invalidateCaches();

      if (overrideSyncKey != null) {
        await config.setSyncKey(key);
      }
      await config.setSyncRev(res.rev);
      await _persist();

      final activeCount = playlists.length;
      _lastSyncMessage = '已同步 $activeCount 个歌单（rev ${res.rev}）';
      return (rev: res.rev, count: activeCount);
    } on ApiException catch (e) {
      if (e.statusCode == 404) {
        _lastSyncMessage = '服务端尚未部署新版同步接口（请执行 npm run deploy）';
        if (!silent) {
          throw ApiException(
            code: 'SYNC_UNAVAILABLE',
            message: '服务端尚未升级歌单同步接口',
            hint: '请在项目根目录运行 npm run deploy 更新线上后端后重试。',
          );
        }
      } else {
        _lastSyncMessage = e.message;
        if (!silent) rethrow;
      }
      return (rev: config.syncRev, count: playlists.length);
    } finally {
      _syncing = false;
      notifyListeners();
    }
  }
}
