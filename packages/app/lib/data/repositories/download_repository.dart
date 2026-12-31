import 'dart:async';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import '../../domain/models/music_models.dart';
import '../services/api_client.dart';
import '../services/local_store.dart';
import 'app_config_repository.dart';

enum DownloadTaskStatus {
  queued,
  preparing,
  downloading,
  done,
  failed,
  canceled,
}

class DownloadTaskItem {
  DownloadTaskItem({
    required this.id,
    required this.track,
    required this.quality,
    this.playlistName,
    this.index,
  }) : createdAt = DateTime.now().millisecondsSinceEpoch;

  final String id;
  final Track track;
  final String quality;
  final String? playlistName;
  final int? index;
  final int createdAt;

  DownloadTaskStatus status = DownloadTaskStatus.queued;
  double progress = 0; // 0.0 ~ 1.0
  int receivedBytes = 0;
  int totalBytes = 0;
  int speedBps = 0;
  String message = '等待下载';
  String? error;
  String? outputPath;
  CancelToken? cancelToken;
}

/// 四端原生流式下载管理器 + 本机离线音乐索引库。
/// - Android：保存至 App 内部离线目录并同步导出到公共 Music/fuck-music/（MediaStore 可见）；
/// - iOS：保存至系统「文件」App 可见的 Documents/Music/；
/// - Windows / macOS：保存至用户自选目录或系统 Downloads/fuck-music/。
class DownloadRepository extends ChangeNotifier {
  DownloadRepository({required this.config});

  static const _mediaStoreChannel = MethodChannel('xyz.fuckmusic.fuck_music/media_store');
  static const int _maxConcurrent = 3;

  final AppConfigRepository config;
  final AtomicJsonStore _store = AtomicJsonStore('downloads_v1.json');

  final Map<String, DownloadedTrack> _downloaded = {};
  final List<DownloadTaskItem> _tasks = [];
  final Map<String, DownloadTaskItem> _activeTasksByKey = {};
  List<DownloadedTrack>? _cachedDownloadedList;
  int _activeWorkers = 0;

  void _rebuildActiveTaskIndex() {
    _activeTasksByKey.clear();
    for (final t in _tasks) {
      if (t.status == DownloadTaskStatus.queued ||
          t.status == DownloadTaskStatus.preparing ||
          t.status == DownloadTaskStatus.downloading) {
        _activeTasksByKey.putIfAbsent(t.track.key, () => t);
      }
    }
  }

  List<DownloadedTrack> get downloadedTracks {
    final cached = _cachedDownloadedList;
    if (cached != null) return cached;
    final list = _downloaded.values.toList()
      ..sort((a, b) => b.downloadedAt.compareTo(a.downloadedAt));
    _cachedDownloadedList = List.unmodifiable(list);
    return _cachedDownloadedList!;
  }

  List<DownloadTaskItem> get tasks => List.unmodifiable(_tasks);

  /// O(1) 活跃下载任务计数
  int get activeTaskCount => _activeTasksByKey.length;

  /// 纯内存 O(1) 查询，彻底杜绝滚屏时在 UI 线程调用 File.existsSync() 造成卡顿
  DownloadedTrack? findDownloaded(String trackKey) => _downloaded[trackKey];

  bool isDownloaded(String trackKey) => _downloaded.containsKey(trackKey);

  /// 播放前异步校验文件是否仍存在于磁盘；若已被用户手动删除则清理索引
  Future<DownloadedTrack?> verifyDownloadedForPlayback(String trackKey) async {
    final item = _downloaded[trackKey];
    if (item == null) return null;
    if (await File(item.localPath).exists()) return item;
    _downloaded.remove(trackKey);
    _cachedDownloadedList = null;
    notifyListeners();
    return null;
  }

  /// O(1) 哈希查找当前曲目的进行中下载任务
  DownloadTaskItem? activeTaskFor(String trackKey) => _activeTasksByKey[trackKey];

  Future<void> init() async {
    final raw = await _store.readMap();
    if (raw != null && raw['items'] is List) {
      final candidates = (raw['items'] as List)
          .whereType<Map<String, dynamic>>()
          .map(DownloadedTrack.fromJson)
          .toList();
      // 异步并发检查本地文件有效性，绝不在 UI 线程同步 stat()
      final checks = await Future.wait(
        candidates.map((r) async => (record: r, exists: await File(r.localPath).exists())),
      );
      for (final c in checks) {
        if (c.exists) {
          _downloaded[c.record.trackKey] = c.record;
        }
      }
      _cachedDownloadedList = null;
    }
    notifyListeners();
  }

  Future<void> _persist() async {
    await _store.writeMap({
      'updatedAt': DateTime.now().millisecondsSinceEpoch,
      'items': _downloaded.values.map((e) => e.toJson()).toList(),
    });
  }

  /// 加入单首或批量下载队列
  void enqueueTracks(
    List<Track> tracks, {
    String? quality,
    String? playlistName,
  }) {
    final q = quality ?? config.preferredQuality.code;
    final now = DateTime.now().millisecondsSinceEpoch;
    int added = 0;

    for (int i = 0; i < tracks.length; i++) {
      final track = tracks[i];
      if (activeTaskFor(track.key) != null) continue;
      _tasks.insert(
        0,
        DownloadTaskItem(
          id: 'dl_${now}_${i}_${track.id}',
          track: track,
          quality: q,
          playlistName: playlistName,
          index: i + 1,
        ),
      );
      added++;
    }

    if (added > 0) {
      _rebuildActiveTaskIndex();
      notifyListeners();
      _pumpQueue();
    }
  }

  void cancelTask(String taskId) {
    final idx = _tasks.indexWhere((t) => t.id == taskId);
    if (idx < 0) return;
    final task = _tasks[idx];
    task.cancelToken?.cancel('用户已取消');
    task.status = DownloadTaskStatus.canceled;
    task.message = '已取消';
    task.speedBps = 0;
    _rebuildActiveTaskIndex();
    notifyListeners();
  }

  void retryTask(String taskId) {
    final idx = _tasks.indexWhere((t) => t.id == taskId);
    if (idx < 0) return;
    final task = _tasks[idx];
    task.status = DownloadTaskStatus.queued;
    task.progress = 0;
    task.error = null;
    task.message = '等待重试';
    task.speedBps = 0;
    _rebuildActiveTaskIndex();
    notifyListeners();
    _pumpQueue();
  }

  void clearFinishedTasks() {
    _tasks.removeWhere((t) =>
        t.status == DownloadTaskStatus.done ||
        t.status == DownloadTaskStatus.failed ||
        t.status == DownloadTaskStatus.canceled);
    _rebuildActiveTaskIndex();
    notifyListeners();
  }

  Future<void> deleteDownloaded(String trackKey) async {
    final item = _downloaded.remove(trackKey);
    if (item != null) {
      _cachedDownloadedList = null;
      try {
        final file = File(item.localPath);
        if (await file.exists()) await file.delete();
        final lrcPath = '${p.withoutExtension(item.localPath)}.lrc';
        final lrcFile = File(lrcPath);
        if (await lrcFile.exists()) await lrcFile.delete();
      } catch (_) {}
      await _persist();
      notifyListeners();
    }
  }

  /// 解析当前平台的目标下载目录
  Future<Directory> resolveMusicDirectory({String? playlistName}) async {
    Directory baseDir;
    if (!kIsWeb && (Platform.isMacOS || Platform.isWindows || Platform.isLinux)) {
      if (config.desktopDownloadDir.isNotEmpty) {
        baseDir = Directory(config.desktopDownloadDir);
      } else {
        final dl = await getDownloadsDirectory();
        final doc = await getApplicationDocumentsDirectory();
        baseDir = Directory(p.join((dl ?? doc).path, 'fuck-music'));
      }
    } else {
      // iOS: Documents/Music 直接暴露在系统「文件」App -> 我的 iPhone -> Fuck Music
      // Android: Documents/Music 作为 App 离线播放主库（随后同步导出到公共 Music/fuck-music/）
      final doc = await getApplicationDocumentsDirectory();
      baseDir = Directory(p.join(doc.path, 'Music'));
    }

    if (config.groupByPlaylist && playlistName != null && playlistName.trim().isNotEmpty) {
      final cleanSub = _sanitizeFilename(playlistName.trim());
      if (cleanSub.isNotEmpty) {
        baseDir = Directory(p.join(baseDir.path, cleanSub));
      }
    }

    if (!await baseDir.exists()) {
      await baseDir.create(recursive: true);
    }
    return baseDir;
  }

  void _pumpQueue() {
    while (_activeWorkers < _maxConcurrent) {
      DownloadTaskItem? next;
      for (int i = _tasks.length - 1; i >= 0; i--) {
        if (_tasks[i].status == DownloadTaskStatus.queued) {
          next = _tasks[i];
          break;
        }
      }
      if (next == null) break;

      _activeWorkers++;
      next.status = DownloadTaskStatus.preparing;
      next.message = '正在解析音源与写入标签…';
      notifyListeners();

      final task = next;
      _runWorker(task).whenComplete(() {
        _activeWorkers--;
        _pumpQueue();
      });
    }
  }

  Future<void> _runWorker(DownloadTaskItem task) async {
    final cancelToken = CancelToken();
    task.cancelToken = cancelToken;

    try {
      String filename;
      String format;
      String? lyrics;
      String qualityUsed = task.quality;
      final targetDir = await resolveMusicDirectory(playlistName: task.playlistName);
      String finalPath;
      int sizeBytes = 0;

      try {
        // 优先走新版两步式 GET 断点流式下载（支持试听拦截、防网关超时、大文件零 OOM）
        final prepared = await config.api.prepareDownload(
          track: task.track,
          quality: task.quality,
          autoConvertProfileId: config.autoConvertProfileId,
          writeTags: true,
          verifyIntegrity: true,
          playlistName: task.playlistName,
          index: task.index,
          cancelToken: cancelToken,
        );

        filename = _sanitizeFilename(prepared.filename);
        format = prepared.format;
        lyrics = prepared.lyrics;
        qualityUsed = prepared.quality;
        finalPath = p.join(targetDir.path, filename);
        final tempPath = '$finalPath.part';

        task.status = DownloadTaskStatus.downloading;
        task.totalBytes = prepared.sizeBytes;
        task.message = '正在流式写入本地…';
        notifyListeners();

        int lastBytes = 0;
        int lastTick = DateTime.now().millisecondsSinceEpoch;

        final downloadUrl = config.api.resolveMediaUrl(prepared.downloadUrl);
        await config.api.rawDio.download(
          downloadUrl,
          tempPath,
          cancelToken: cancelToken,
          options: Options(headers: config.api.authHeaders()),
          onReceiveProgress: (received, total) {
            final actualTotal = total > 0 ? total : prepared.sizeBytes;
            task.receivedBytes = received;
            task.totalBytes = actualTotal;
            task.progress = actualTotal > 0 ? (received / actualTotal).clamp(0.0, 0.99) : 0.5;
            final now = DateTime.now().millisecondsSinceEpoch;
            if (now - lastTick >= 260) {
              task.speedBps = (((received - lastBytes) * 1000) / (now - lastTick)).round();
              lastBytes = received;
              lastTick = now;
              notifyListeners();
            }
          },
        );

        final partFile = File(tempPath);
        if (await File(finalPath).exists()) await File(finalPath).delete();
        await partFile.rename(finalPath);
        sizeBytes = await File(finalPath).length();
      } on LegacyDownloadFallbackException {
        // 自动无缝兼容尚未部署新版接口的旧线上后端：直接流式消费 POST /api/player/download-file
        task.status = DownloadTaskStatus.downloading;
        task.message = '正在从服务端流式拉取音频…';
        notifyListeners();

        final res = await config.api.rawDio.post<ResponseBody>(
          '${config.api.normalizedBaseUrl}/api/player/download-file',
          data: {
            'track': task.track.toJson(),
            'quality': task.quality,
            if (config.autoConvertProfileId.isNotEmpty)
              'autoConvertProfileId': config.autoConvertProfileId,
            'writeTags': true,
            'verifyIntegrity': true,
          },
          cancelToken: cancelToken,
          options: Options(
            responseType: ResponseType.stream,
            headers: config.api.authHeaders({'content-type': 'application/json'}),
            receiveTimeout: const Duration(minutes: 4),
          ),
        );

        format = (res.headers.value('x-audio-format') ?? 'mp3').toLowerCase().replaceAll('.', '');
        final rawLrc = res.headers.value('x-audio-lyrics');
        if (rawLrc != null && rawLrc.isNotEmpty) {
          try {
            lyrics = Uri.decodeComponent(rawLrc);
          } catch (_) {
            lyrics = rawLrc;
          }
        }
        final totalHeader = int.tryParse(res.headers.value('content-length') ?? '') ?? 0;
        task.totalBytes = totalHeader;

        filename = _sanitizeFilename('${task.track.artistText} - ${task.track.title}.$format');
        finalPath = p.join(targetDir.path, filename);
        final tempPath = '$finalPath.part';
        final sink = File(tempPath).openWrite();

        int received = 0;
        int lastBytes = 0;
        int lastTick = DateTime.now().millisecondsSinceEpoch;

        try {
          final stream = res.data!.stream;
          await for (final chunk in stream) {
            if (cancelToken.isCancelled) {
              throw DioException.requestCancelled(
                requestOptions: res.requestOptions,
                reason: '用户取消',
              );
            }
            sink.add(chunk);
            received += chunk.length;
            task.receivedBytes = received;
            task.progress = totalHeader > 0 ? (received / totalHeader).clamp(0.0, 0.99) : 0.5;
            final now = DateTime.now().millisecondsSinceEpoch;
            if (now - lastTick >= 260) {
              task.speedBps = (((received - lastBytes) * 1000) / (now - lastTick)).round();
              lastBytes = received;
              lastTick = now;
              notifyListeners();
            }
          }
          await sink.flush();
          await sink.close();
        } catch (e) {
          await sink.close();
          final partFile = File(tempPath);
          if (await partFile.exists()) await partFile.delete();
          rethrow;
        }

        if (await File(finalPath).exists()) await File(finalPath).delete();
        await File(tempPath).rename(finalPath);
        sizeBytes = await File(finalPath).length();
      }

      // 额外保存独立 .lrc 歌词文件
      if (config.saveLrc && lyrics != null && lyrics.trim().isNotEmpty) {
        try {
          final lrcFile = File('${p.withoutExtension(finalPath)}.lrc');
          await lrcFile.writeAsString(lyrics, flush: true);
        } catch (_) {}
      }

      // Android 同步写入系统公共 Music/fuck-music/ 目录（MediaStore 可见）
      String? publicDisplayPath;
      if (!kIsWeb && Platform.isAndroid) {
        try {
          publicDisplayPath = await _mediaStoreChannel.invokeMethod<String>(
            'saveToPublicMusic',
            {
              'sourcePath': finalPath,
              'displayName': filename,
              'mimeType': _mimeForExt(format),
              'subDir': config.groupByPlaylist ? (task.playlistName ?? '') : '',
            },
          );
        } catch (_) {
          // 公共目录写入失败不阻断内部离线库使用
        }
      } else if (!kIsWeb && Platform.isIOS) {
        publicDisplayPath = '文件 App / 我的 iPhone / Fuck Music / Music / $filename';
      } else {
        publicDisplayPath = finalPath;
      }

      final record = DownloadedTrack(
        track: task.track,
        localPath: finalPath,
        filename: filename,
        format: format,
        quality: qualityUsed,
        sizeBytes: sizeBytes,
        downloadedAt: DateTime.now().millisecondsSinceEpoch,
        publicDisplayPath: publicDisplayPath,
        playlistName: task.playlistName,
        lyrics: lyrics,
      );

      _downloaded[record.trackKey] = record;
      _cachedDownloadedList = null;
      await _persist();

      task.status = DownloadTaskStatus.done;
      task.progress = 1.0;
      task.speedBps = 0;
      task.outputPath = publicDisplayPath ?? finalPath;
      task.message = '已保存至本机';
    } on DioException catch (e) {
      if (e.type == DioExceptionType.cancel) {
        task.status = DownloadTaskStatus.canceled;
        task.message = '已取消';
      } else {
        task.status = DownloadTaskStatus.failed;
        task.error = e.message ?? '网络传输中断';
        task.message = '下载失败';
      }
      task.speedBps = 0;
    } catch (e) {
      task.status = DownloadTaskStatus.failed;
      task.error = e.toString();
      task.message = '下载失败';
      task.speedBps = 0;
    } finally {
      task.cancelToken = null;
      _rebuildActiveTaskIndex();
      notifyListeners();
    }
  }

  String _sanitizeFilename(String name) {
    return name
        .replaceAll(RegExp(r'[/\\:*?"<>|]'), '_')
        .replaceAll(RegExp(r'\s+'), ' ')
        .trim();
  }

  String _mimeForExt(String ext) {
    switch (ext.toLowerCase()) {
      case 'flac':
        return 'audio/flac';
      case 'm4a':
        return 'audio/mp4';
      case 'aac':
        return 'audio/aac';
      case 'wav':
        return 'audio/wav';
      case 'ogg':
        return 'audio/ogg';
      default:
        return 'audio/mpeg';
    }
  }
}
