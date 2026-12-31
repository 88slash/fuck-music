import 'dart:async';

import 'package:flutter/foundation.dart';

import '../../domain/models/music_models.dart';
import '../services/local_store.dart';

/// 持久化播放历史仓库（后台 Isolate 原子 JSON 落盘，O(1) 缓存读取）：
/// - 最多保留最近 300 首去重记录，重播自动累加次数并置顶；
/// - 防抖异步落盘，切歌期间零主线程阻塞。
class HistoryRepository extends ChangeNotifier {
  static const int _maxEntries = 300;

  final AtomicJsonStore _store = AtomicJsonStore('play_history_v1.json');
  final List<HistoryEntry> _entries = [];
  List<HistoryEntry>? _cachedEntries;
  int _totalPlayCount = 0;
  Timer? _flushTimer;

  List<HistoryEntry> get entries => _cachedEntries ??= List.unmodifiable(_entries);
  int get count => _entries.length;
  int get totalPlayCount => _totalPlayCount;
  bool get isEmpty => _entries.isEmpty;

  void _invalidateCache() {
    _cachedEntries = null;
    int sum = 0;
    for (final e in _entries) {
      sum += e.playCount;
    }
    _totalPlayCount = sum;
  }

  Future<void> init() async {
    final raw = await _store.readMap();
    if (raw != null && raw['items'] is List) {
      _entries.clear();
      for (final item in (raw['items'] as List).whereType<Map<String, dynamic>>()) {
        try {
          _entries.add(HistoryEntry.fromJson(item));
        } catch (_) {}
      }
      _entries.sort((a, b) => b.playedAt.compareTo(a.playedAt));
      if (_entries.length > _maxEntries) {
        _entries.removeRange(_maxEntries, _entries.length);
      }
      _invalidateCache();
      notifyListeners();
    }
  }

  /// 记录一次播放（重复曲目自动置顶并递增播放次数）
  void recordPlay(Track track) {
    final now = DateTime.now().millisecondsSinceEpoch;
    final idx = _entries.indexWhere((e) => e.trackKey == track.key);
    if (idx >= 0) {
      final prev = _entries.removeAt(idx);
      _entries.insert(
        0,
        prev.copyWith(
          track: track,
          playedAt: now,
          playCount: prev.playCount + 1,
        ),
      );
    } else {
      _entries.insert(0, HistoryEntry(track: track, playedAt: now, playCount: 1));
      if (_entries.length > _maxEntries) {
        _entries.removeRange(_maxEntries, _entries.length);
      }
    }
    _invalidateCache();
    notifyListeners();
    _scheduleFlush();
  }

  Future<void> removeEntry(String trackKey) async {
    final before = _entries.length;
    _entries.removeWhere((e) => e.trackKey == trackKey);
    if (_entries.length == before) return;
    _invalidateCache();
    notifyListeners();
    await _persistNow();
  }

  Future<void> clearAll() async {
    if (_entries.isEmpty) return;
    _entries.clear();
    _invalidateCache();
    notifyListeners();
    await _persistNow();
  }

  void _scheduleFlush() {
    _flushTimer?.cancel();
    _flushTimer = Timer(const Duration(milliseconds: 800), () {
      unawaited(_persistNow());
    });
  }

  Future<void> _persistNow() async {
    _flushTimer?.cancel();
    await _store.writeMap({
      'version': 1,
      'updatedAt': DateTime.now().millisecondsSinceEpoch,
      'items': _entries.map((e) => e.toJson()).toList(),
    });
  }

  @override
  void dispose() {
    _flushTimer?.cancel();
    super.dispose();
  }
}
