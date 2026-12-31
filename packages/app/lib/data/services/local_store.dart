import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

Map<String, dynamic>? _decodeJsonMapIsolate(String raw) {
  final decoded = jsonDecode(raw);
  return decoded is Map<String, dynamic> ? decoded : null;
}

String _encodeJsonMapIsolate(Map<String, dynamic> data) => jsonEncode(data);

/// 四端通用原子 JSON 存储（大文件自动移入后台 Isolate 编解码，杜绝 UI 线程掉帧）：
/// 使用「串行写队列 + 临时文件 rename」防止闪退损坏或并发覆盖，
/// 不依赖平台原生 SQLite 动态库，Windows / macOS / Android / iOS 行为完全一致。
class AtomicJsonStore {
  AtomicJsonStore(this.fileName);

  /// 超过 16KB 的 JSON（例如千首歌单、百首歌词缓存）自动走后台 Isolate 编解码
  static const int _isolateThresholdBytes = 16 * 1024;

  final String fileName;
  File? _cachedFile;
  Future<void> _writeChain = Future<void>.value();

  Future<File> _resolveFile() async {
    if (_cachedFile != null) return _cachedFile!;
    final dir = await getApplicationSupportDirectory();
    final target = Directory(p.join(dir.path, 'fuck_music_store'));
    if (!await target.exists()) {
      await target.create(recursive: true);
    }
    _cachedFile = File(p.join(target.path, fileName));
    return _cachedFile!;
  }

  Future<Map<String, dynamic>?> readMap() async {
    try {
      final file = await _resolveFile();
      if (!await file.exists()) return null;
      final raw = await file.readAsString();
      if (raw.trim().isEmpty) return null;
      if (raw.length >= _isolateThresholdBytes) {
        return await compute(_decodeJsonMapIsolate, raw);
      }
      final decoded = jsonDecode(raw);
      return decoded is Map<String, dynamic> ? decoded : null;
    } catch (_) {
      return null;
    }
  }

  Future<void> writeMap(Map<String, dynamic> data) {
    _writeChain = _writeChain.then((_) => _writeMapInternal(data)).catchError((_) {});
    return _writeChain;
  }

  Future<void> _writeMapInternal(Map<String, dynamic> data) async {
    final file = await _resolveFile();
    final tmp = File('${file.path}.tmp');
    // 含较大列表（例如歌单或缓存条目）时移入后台 Isolate 序列化，避免主线程卡顿
    final shouldOffload = _looksLarge(data);
    final encoded = shouldOffload ? await compute(_encodeJsonMapIsolate, data) : jsonEncode(data);
    await tmp.writeAsString(encoded, flush: true);
    if (await file.exists()) {
      try {
        await tmp.rename(file.path);
        return;
      } catch (_) {
        // Windows 在目标文件被占用时 rename 可能抛异常，回退覆盖写
        await file.writeAsString(encoded, flush: true);
        if (await tmp.exists()) await tmp.delete();
        return;
      }
    }
    await tmp.rename(file.path);
  }

  bool _looksLarge(Map<String, dynamic> data) {
    final playlists = data['playlists'];
    if (playlists is List && playlists.isNotEmpty) return true;
    final entries = data['entries'];
    if (entries is Map && entries.length >= 6) return true;
    final items = data['items'];
    if (items is List && items.length >= 20) return true;
    return false;
  }
}
