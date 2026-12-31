import 'dart:async';
import 'dart:collection';
import 'dart:io';
import 'dart:math' as math;

import 'package:audio_service/audio_service.dart';
import 'package:audio_session/audio_session.dart';
import 'package:flutter/foundation.dart';
import 'package:just_audio/just_audio.dart';

import '../../domain/models/app_theme_mode.dart';
import '../../domain/models/music_models.dart';
import '../services/local_store.dart';
import '../services/palette_extractor.dart';
import 'app_config_repository.dart';
import 'download_repository.dart';
import 'history_repository.dart';

/// 四端统一音频播放控制器（本地优先 + CDN 直链秒播回退 + 极速起播缓冲 + 后台锁屏通知栏控制 + 实时封面取色 + 逐行歌词）。
/// - Android：ExoPlayer 定制 280ms 极速起播缓冲（较默认 2.5s 提速近 9 倍）+ AudioService 通知栏；
/// - macOS / iOS：原生 AVPlayer 零等待即时起播；
/// - Windows：just_audio_media_kit (libmpv)。
class PlayerController extends ChangeNotifier {
  PlayerController({
    required this.config,
    required this.downloads,
    this.history,
  });

  final AppConfigRepository config;
  final DownloadRepository downloads;
  final HistoryRepository? history;

  AudioPlayer? _playerInstance;
  AudioPlayer get _player => _playerInstance ??= AudioPlayer(
        audioLoadConfiguration: const AudioLoadConfiguration(
          androidLoadControl: AndroidLoadControl(
            minBufferDuration: Duration(seconds: 12),
            maxBufferDuration: Duration(seconds: 40),
            bufferForPlaybackDuration: Duration(milliseconds: 280),
            bufferForPlaybackAfterRebufferDuration: Duration(milliseconds: 700),
          ),
          darwinLoadControl: DarwinLoadControl(
            automaticallyWaitsToMinimizeStalling: false,
            preferredForwardBufferDuration: Duration(seconds: 12),
          ),
        ),
      );
  bool _streamsBound = false;
  _FuckMusicAudioHandler? _audioHandler;

  final List<StreamSubscription<dynamic>> _subs = [];

  List<Track> _queue = [];
  List<Track> get queue => List.unmodifiable(_queue);

  int _currentIndex = -1;
  int get currentIndex => _currentIndex;

  Track? get currentTrack =>
      (_currentIndex >= 0 && _currentIndex < _queue.length) ? _queue[_currentIndex] : null;

  /// 细粒度广播通道：防止全站顶层（AppRoot / AuroraShell）在无关状态变更时全树重建
  final ValueNotifier<DynamicPalette> paletteNotifier = ValueNotifier(DynamicPalette.defaultAurora);
  final ValueNotifier<Track?> currentTrackNotifier = ValueNotifier(null);
  final ValueNotifier<bool> isPlayingNotifier = ValueNotifier(false);

  bool _isPlaying = false;
  bool get isPlaying => _isPlaying;

  bool _isLoading = false;
  bool get isLoading => _isLoading;

  bool _playingLocalFile = false;
  bool get playingLocalFile => _playingLocalFile;

  String _resolvedMeta = '';
  String get resolvedMeta => _resolvedMeta;

  Duration _position = Duration.zero;
  Duration get position => _position;

  /// 高频播放进度独立广播，避免每 200ms 触发整个播放器 UI 树重建
  final ValueNotifier<Duration> positionNotifier = ValueNotifier(Duration.zero);

  final Stopwatch _clock = Stopwatch()..start();
  int _anchorPosMs = 0;
  int _anchorClockMs = 0;

  // 拖拽/点击进度条后的防回弹锁：忽略 seek 落地前播放器吐出的旧进度帧，彻底消除进度条闪烁跳回
  int? _seekTargetMs;
  DateTime? _seekLockUntil;

  /// 60/120fps 平滑插值时钟（供 AMLL 流体歌词引擎实现丝滑无阶跃扫光与弹簧跟进）
  Duration get interpolatedPosition {
    if (!_isPlaying || _isLoading) return _position;
    final elapsedMs = (_clock.elapsedMilliseconds - _anchorClockMs).clamp(0, 420);
    final extrapolated = _anchorPosMs + (elapsedMs * _speed).round();
    final maxMs = _duration.inMilliseconds;
    final upperCap = maxMs > 0 ? math.min(maxMs, _anchorPosMs + 420) : _anchorPosMs + 420;
    return Duration(milliseconds: extrapolated.clamp(0, upperCap));
  }

  void _syncPositionAnchor(Duration pos, {bool fromPlayerStream = false}) {
    if (fromPlayerStream && _seekLockUntil != null && _seekTargetMs != null) {
      final now = DateTime.now();
      final diff = (pos.inMilliseconds - _seekTargetMs!).abs();
      if (now.isBefore(_seekLockUntil!) && diff > 1500) {
        // 仍在等待底层音频引擎完成 HTTP Range 跳转，丢弃旧时间戳避免进度条闪回
        return;
      }
      if (diff <= 1500 || !now.isBefore(_seekLockUntil!)) {
        _seekLockUntil = null;
        _seekTargetMs = null;
      }
    }
    _position = pos;
    _anchorPosMs = pos.inMilliseconds;
    _anchorClockMs = _clock.elapsedMilliseconds;
    if (positionNotifier.value != pos) {
      positionNotifier.value = pos;
    }
  }

  Duration _duration = Duration.zero;
  Duration get duration => _duration;

  Duration _buffered = Duration.zero;
  Duration get buffered => _buffered;

  double _volume = 0.85;
  double get volume => _volume;

  double _speed = 1.0;
  double get speed => _speed;

  PlayLoopMode _loopMode = PlayLoopMode.listLoop;
  PlayLoopMode get loopMode => _loopMode;

  String? _error;
  String? get error => _error;

  DynamicPalette _palette = DynamicPalette.defaultAurora;
  DynamicPalette get palette => _palette;

  List<LyricLine> _lyrics = const [];
  List<LyricLine> get lyrics => _lyrics;

  bool _lyricsLoading = false;
  bool get lyricsLoading => _lyricsLoading;

  bool get showTranslation => config.lyricShowTranslation;

  int _playGeneration = 0;
  int _lastSkipDirection = 1; // +1 下一首 / -1 上一首，用于全屏封面方向性滑动动效
  int get lastSkipDirection => _lastSkipDirection;

  // 歌词双层缓存（RAM LRU + 本地原子 JSON 磁盘缓存），切歌/重播 0ms 瞬时出词
  static const _maxCachedLyrics = 120;
  final AtomicJsonStore _lyricsDiskStore = AtomicJsonStore('lyrics_cache_v1.json');
  final LinkedHashMap<String, _CachedLyricsEntry> _lyricsCache = LinkedHashMap();
  final Set<String> _inFlightPrefetch = {};
  bool _lyricsDiskLoaded = false;
  Timer? _lyricsFlushTimer;

  // 下一首音频流地址预解析缓存（10 分钟有效期），点击下一首或自动连播 0ms 瞬时开播
  static const _maxResolvedCache = 40;
  static const Duration _resolvedTtl = Duration(minutes: 10);
  final LinkedHashMap<String, ({DateTime at, ResolvedPlayResult result})> _resolvedCache = LinkedHashMap();
  final Set<String> _inFlightStreamPrefetch = {};
  Timer? _nextStreamPrefetchTimer;

  void _ensureStreamsBound() {
    if (_streamsBound) return;
    _streamsBound = true;
    final player = _player;
    _subs.add(player.playingStream.listen((playing) {
      if (_isPlaying != playing) {
        _isPlaying = playing;
        isPlayingNotifier.value = playing;
        _syncPositionAnchor(player.position);
        notifyListeners();
      }
    }));

    _subs.add(player.positionStream.listen((pos) {
      _syncPositionAnchor(pos, fromPlayerStream: true);
    }));

    _subs.add(player.bufferedPositionStream.listen((buf) {
      _buffered = buf;
    }));

    _subs.add(player.durationStream.listen((dur) {
      if (dur != null && dur > Duration.zero) {
        _duration = dur;
        _updateMediaItemDuration(dur);
        notifyListeners();
      }
    }));

    _subs.add(player.processingStateStream.listen((state) {
      final loading = state == ProcessingState.loading || state == ProcessingState.buffering;
      if (_isLoading != loading && currentTrack != null) {
        _isLoading = loading;
        notifyListeners();
      }
      if (state == ProcessingState.completed) {
        _handleTrackCompleted();
      }
    }));
  }

  Future<void> init() async {
    _ensureStreamsBound();
    await _player.setVolume(_volume);
    unawaited(_loadLyricsDiskCache());

    // 音频会话与前台通知服务在后台异步挂载，绝不卡死首帧冷启动
    if (!kIsWeb && (Platform.isAndroid || Platform.isIOS || Platform.isMacOS)) {
      unawaited(_initPlatformAudioSession());
    }
  }

  Future<void> _initPlatformAudioSession() async {
    try {
      final session = await AudioSession.instance;
      await session.configure(const AudioSessionConfiguration.music());
    } catch (_) {}

    if (!kIsWeb && (Platform.isAndroid || Platform.isIOS)) {
      try {
        _audioHandler = await AudioService.init(
          builder: () => _FuckMusicAudioHandler(
            player: _player,
            onSkipNext: () => next(),
            onSkipPrevious: () => previous(),
          ),
          config: const AudioServiceConfig(
            androidNotificationChannelId: 'xyz.fuckmusic.fuck_music.channel.audio',
            androidNotificationChannelName: 'Fuck Music 音乐播放',
            androidNotificationOngoing: true,
            androidStopForegroundOnPause: true,
          ),
        );
        final active = currentTrack;
        if (active != null) _syncMediaNotification(active);
      } catch (_) {
        // 模拟器或无系统服务环境降级为直接播放
      }
    }
  }

  /// 指定播放位置对应哪一行歌词（二分 O(log N)）
  int activeLyricIndexAt(Duration pos, {int offsetMs = 0}) {
    if (_lyrics.isEmpty) return -1;
    final posMs = pos.inMilliseconds + offsetMs + 90;
    int low = 0;
    int high = _lyrics.length - 1;
    int ans = -1;
    while (low <= high) {
      final mid = (low + high) >> 1;
      if (_lyrics[mid].time.inMilliseconds <= posMs) {
        ans = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return ans;
  }

  /// 当前处于哪一行歌词
  int get activeLyricIndex => activeLyricIndexAt(_position, offsetMs: config.lyricOffsetMs);

  void toggleTranslation() {
    unawaited(config.setLyricShowTranslation(!config.lyricShowTranslation));
    notifyListeners();
  }

  Future<void> _loadLyricsDiskCache() async {
    if (_lyricsDiskLoaded) return;
    _lyricsDiskLoaded = true;
    final raw = await _lyricsDiskStore.readMap();
    if (raw == null) return;
    final entries = raw['entries'];
    if (entries is! Map<String, dynamic>) return;
    for (final kv in entries.entries) {
      if (kv.value is Map<String, dynamic>) {
        final m = kv.value as Map<String, dynamic>;
        final lrc = m['lrc']?.toString();
        final tlrc = m['tlrc']?.toString();
        final rlrc = m['rlrc']?.toString();
        if (lrc != null && lrc.trim().isNotEmpty) {
          _lyricsCache[kv.key] = _CachedLyricsEntry(lrc: lrc, tlyrics: tlrc, rlyrics: rlrc);
        }
      }
    }
    while (_lyricsCache.length > _maxCachedLyrics) {
      _lyricsCache.remove(_lyricsCache.keys.first);
    }
  }

  void _putLyricsCache(String key, _CachedLyricsEntry entry) {
    _lyricsCache.remove(key);
    _lyricsCache[key] = entry;
    while (_lyricsCache.length > _maxCachedLyrics) {
      _lyricsCache.remove(_lyricsCache.keys.first);
    }
    _lyricsFlushTimer?.cancel();
    _lyricsFlushTimer = Timer(const Duration(milliseconds: 900), () {
      final payload = <String, dynamic>{};
      for (final kv in _lyricsCache.entries) {
        payload[kv.key] = kv.value.toJson();
      }
      unawaited(_lyricsDiskStore.writeMap({'version': 1, 'entries': payload}));
    });
  }

  Future<void> _prefetchNextLyrics() async {
    if (_queue.length <= 1 || _currentIndex < 0) return;
    final nextIdx = (_currentIndex + 1) % _queue.length;
    final nextTrack = _queue[nextIdx];
    if (_lyricsCache.containsKey(nextTrack.key) || _inFlightPrefetch.contains(nextTrack.key)) {
      return;
    }
    _inFlightPrefetch.add(nextTrack.key);
    try {
      final res = await config.api.fetchLyrics(nextTrack);
      if (res.lyrics != null && res.lyrics!.trim().isNotEmpty) {
        final parsed = parseLrcLyrics(
          lrc: res.lyrics,
          tlyrics: res.tlyrics,
          rlyrics: res.rlyrics,
        );
        if (parsed.isNotEmpty) {
          _putLyricsCache(
            nextTrack.key,
            _CachedLyricsEntry(
              lrc: res.lyrics!,
              tlyrics: res.tlyrics,
              rlyrics: res.rlyrics,
              parsed: parsed,
            ),
          );
        }
      }
    } catch (_) {
      // 静默预加载，失败不影响当前播放
    } finally {
      _inFlightPrefetch.remove(nextTrack.key);
    }
  }

  void _schedulePrefetchNextStream(int gen) {
    _nextStreamPrefetchTimer?.cancel();
    if (_queue.length <= 1 || _currentIndex < 0) return;
    _nextStreamPrefetchTimer = Timer(const Duration(milliseconds: 1200), () {
      if (gen != _playGeneration) return;
      // 静默预解析队列中接下来 2 首的流地址与歌词，点击下一首/连播真正 0ms 瞬开
      unawaited(_prefetchTrackAtOffset(1));
      if (_queue.length > 2) {
        unawaited(_prefetchTrackAtOffset(2));
      }
    });
  }

  Future<void> _prefetchTrackAtOffset(int offset) async {
    if (_queue.length <= 1 || _currentIndex < 0) return;
    final idx = (_currentIndex + offset) % _queue.length;
    if (idx == _currentIndex) return;
    final nextTrack = _queue[idx];
    // 同时预热下一首歌词
    if (!_lyricsCache.containsKey(nextTrack.key) && !_inFlightPrefetch.contains(nextTrack.key)) {
      _inFlightPrefetch.add(nextTrack.key);
      unawaited(
        config.api.fetchLyrics(nextTrack).then((res) {
          if (res.lyrics != null && res.lyrics!.trim().isNotEmpty) {
            final parsed = parseLrcLyrics(
              lrc: res.lyrics,
              tlyrics: res.tlyrics,
              rlyrics: res.rlyrics,
            );
            if (parsed.isNotEmpty) {
              _putLyricsCache(
                nextTrack.key,
                _CachedLyricsEntry(
                  lrc: res.lyrics!,
                  tlyrics: res.tlyrics,
                  rlyrics: res.rlyrics,
                  parsed: parsed,
                ),
              );
            }
          }
        }).catchError((_) {}).whenComplete(() => _inFlightPrefetch.remove(nextTrack.key)),
      );
    }

    if (downloads.isDownloaded(nextTrack.key)) return;
    final q = config.preferredQuality.code;
    final cacheKey = '${nextTrack.key}|$q';
    final existing = _resolvedCache[cacheKey];
    if (existing != null && DateTime.now().difference(existing.at) < _resolvedTtl) return;
    if (!_inFlightStreamPrefetch.add(cacheKey)) return;
    try {
      final resolved = await config.api.resolvePlayAudio(nextTrack, quality: q);
      _putResolvedCache(cacheKey, resolved);
    } catch (_) {
      // 静默预解析失败不打扰用户
    } finally {
      _inFlightStreamPrefetch.remove(cacheKey);
    }
  }

  void _putResolvedCache(String cacheKey, ResolvedPlayResult result) {
    _resolvedCache.remove(cacheKey);
    _resolvedCache[cacheKey] = (at: DateTime.now(), result: result);
    while (_resolvedCache.length > _maxResolvedCache) {
      _resolvedCache.remove(_resolvedCache.keys.first);
    }
  }

  Future<void> playTrack(Track track, {List<Track>? newQueue, String? quality}) async {
    _ensureStreamsBound();
    final gen = ++_playGeneration;
    _nextStreamPrefetchTimer?.cancel();

    if (newQueue != null && newQueue.isNotEmpty) {
      _queue = List<Track>.from(newQueue);
    } else if (!_queue.any((t) => t.key == track.key)) {
      _queue = [..._queue, track];
    }

    final idx = _queue.indexWhere((t) => t.key == track.key);
    _currentIndex = idx >= 0 ? idx : 0;
    currentTrackNotifier.value = currentTrack;

    _error = null;
    _isLoading = true;
    _seekLockUntil = null;
    _seekTargetMs = null;
    _syncPositionAnchor(Duration.zero);
    _duration = track.duration;
    _resolvedMeta = '';
    _playingLocalFile = false;

    // 命中内存缓存立刻 0ms 上屏，彻底消除切歌闪屏与“暂无歌词”误报
    final cached = _lyricsCache[track.key];
    if (cached != null) {
      _lyrics = cached.ensureParsed();
      _lyricsLoading = false;
    } else {
      _lyrics = const [];
      _lyricsLoading = true;
    }
    notifyListeners();

    // 异步并行拉取动态封面 4 主色与同步歌词，不阻塞开播速度
    unawaited(_refreshPalette(track, gen));
    if (cached == null) {
      unawaited(_refreshLyrics(track, gen));
    } else {
      unawaited(_prefetchNextLyrics());
    }
    _syncMediaNotification(track);

    try {
      // 1. 本地离线文件优先（异步校验存在性，零主线程阻塞、断网秒播）
      final localItem = await downloads.verifyDownloadedForPlayback(track.key);
      if (localItem != null) {
        if (gen != _playGeneration) return;
        _playingLocalFile = true;
        _resolvedMeta = '本机离线 · ${localItem.quality.toUpperCase()} · ${localItem.format.toUpperCase()}';
        await _player.setFilePath(localItem.localPath);
        if ((_speed - 1.0).abs() > 0.01) await _player.setSpeed(_speed);
        unawaited(_player.play());
        if (gen == _playGeneration) {
          _isLoading = false;
          history?.recordPlay(track);
          notifyListeners();
          _schedulePrefetchNextStream(gen);
        }
        return;
      }

      // 2. 命中预解析缓存直接 0ms 开播，否则走服务端并发竞速解析
      final reqQuality = quality ?? config.preferredQuality.code;
      final cacheKey = '${track.key}|$reqQuality';
      final hit = _resolvedCache[cacheKey];
      final ResolvedPlayResult resolved;
      if (hit != null && DateTime.now().difference(hit.at) < _resolvedTtl) {
        resolved = hit.result;
      } else {
        resolved = await config.api.resolvePlayAudio(track, quality: reqQuality);
        _putResolvedCache(cacheKey, resolved);
      }
      if (gen != _playGeneration) return;

      final canDirect = !kIsWeb &&
          resolved.directPlayable &&
          resolved.directUrl != null &&
          resolved.directUrl!.isNotEmpty;

      _resolvedMeta = '${resolved.quality.toUpperCase()} · ${resolved.format.toUpperCase()}'
          '${canDirect ? ' · 直连极速' : ''}'
          '${resolved.matchedPlatform != null ? ' · 跨平台(${resolved.matchedPlatform})' : ''}';

      // 原生端优先直连上游音频 CDN（跳过服务端二次中转延迟，起播速度提升 3~5 倍）；
      // 若直连因防盗链/TLS 失败，毫秒级无感自动回退至服务端高速反代流
      bool loaded = false;
      if (canDirect) {
        try {
          await _player.setAudioSource(AudioSource.uri(Uri.parse(resolved.directUrl!)));
          loaded = true;
        } catch (_) {
          if (gen != _playGeneration) return;
          _resolvedMeta = '${resolved.quality.toUpperCase()} · ${resolved.format.toUpperCase()}'
              '${resolved.matchedPlatform != null ? ' · 跨平台(${resolved.matchedPlatform})' : ''}';
        }
      }
      if (!loaded) {
        await _player.setAudioSource(
          AudioSource.uri(Uri.parse(resolved.streamUrl)),
        );
      }
      if (gen != _playGeneration) return;

      if ((_speed - 1.0).abs() > 0.01) await _player.setSpeed(_speed);
      unawaited(_player.play());
      if (gen == _playGeneration) {
        _isLoading = false;
        history?.recordPlay(track);
        notifyListeners();
        _schedulePrefetchNextStream(gen);
      }
    } catch (e) {
      if (gen != _playGeneration) return;
      // 缓存流地址若失效则清理，确保下次重试重新解析
      final reqQuality = quality ?? config.preferredQuality.code;
      _resolvedCache.remove('${track.key}|$reqQuality');
      _isLoading = false;
      _error = e.toString();
      notifyListeners();
    }
  }

  Future<void> _refreshPalette(Track track, int gen) async {
    // 极速低功耗模式下若当前主题不依赖封面取色，直接跳过封面取色解码以节省 CPU/内存
    if (config.effectiveLowPower && !config.visualTheme.usesCoverAccent) return;
    final pal = await PaletteExtractor.extractFromUrl(track.cover);
    if (gen != _playGeneration) return;
    _palette = pal;
    paletteNotifier.value = pal;
    notifyListeners();
  }

  Future<void> _refreshLyrics(Track track, int gen) async {
    await _loadLyricsDiskCache();
    if (gen != _playGeneration) return;

    // 1. 磁盘缓存命中：毫秒级瞬出
    final diskHit = _lyricsCache[track.key];
    if (diskHit != null) {
      final parsed = diskHit.ensureParsed();
      if (parsed.isNotEmpty && gen == _playGeneration) {
        _lyrics = parsed;
        _lyricsLoading = false;
        notifyListeners();
        unawaited(_prefetchNextLyrics());
        return;
      }
    }

    // 2. 已下载离线歌曲附带的本地歌词立刻上屏
    final local = downloads.findDownloaded(track.key);
    if (local?.lyrics != null && local!.lyrics!.trim().isNotEmpty) {
      final parsed = parseLrcLyrics(lrc: local.lyrics);
      if (parsed.isNotEmpty && gen == _playGeneration) {
        _lyrics = parsed;
        _lyricsLoading = false;
        notifyListeners();
      }
    }

    // 3. 在线拉取完整原词 + 双语译文 + 罗马音并写入双层缓存
    try {
      final res = await config.api.fetchLyrics(track);
      if (gen != _playGeneration) return;
      final parsed = parseLrcLyrics(
        lrc: res.lyrics,
        tlyrics: res.tlyrics,
        rlyrics: res.rlyrics,
      );
      if (parsed.isNotEmpty) {
        _lyrics = parsed;
        _putLyricsCache(
          track.key,
          _CachedLyricsEntry(
            lrc: res.lyrics!,
            tlyrics: res.tlyrics,
            rlyrics: res.rlyrics,
            parsed: parsed,
          ),
        );
      }
    } catch (_) {
      // 离线或无歌词时保持本地歌词或空状态
    } finally {
      if (gen == _playGeneration) {
        _lyricsLoading = false;
        notifyListeners();
        unawaited(_prefetchNextLyrics());
      }
    }
  }

  void _syncMediaNotification(Track track) {
    _audioHandler?.updateCurrentMediaItem(
      MediaItem(
        id: track.key,
        title: track.title,
        artist: track.artistText,
        album: track.album ?? '',
        duration: track.durationMs != null ? Duration(milliseconds: track.durationMs!) : null,
        artUri: track.cover != null && track.cover!.isNotEmpty ? Uri.tryParse(track.cover!) : null,
      ),
    );
  }

  void _updateMediaItemDuration(Duration dur) {
    final current = currentTrack;
    if (current == null || _audioHandler == null) return;
    _audioHandler!.updateCurrentMediaItem(
      MediaItem(
        id: current.key,
        title: current.title,
        artist: current.artistText,
        album: current.album ?? '',
        duration: dur,
        artUri: current.cover != null && current.cover!.isNotEmpty ? Uri.tryParse(current.cover!) : null,
      ),
    );
  }

  Future<void> togglePlayPause() async {
    if (currentTrack == null) {
      if (_queue.isNotEmpty) {
        await playTrack(_queue.first);
      }
      return;
    }
    if (_player.playing) {
      await _player.pause();
    } else {
      await _player.play();
    }
  }

  Future<void> seek(Duration target) async {
    final maxMs = _duration.inMilliseconds;
    final clampedMs = maxMs > 0 ? target.inMilliseconds.clamp(0, maxMs) : math.max(0, target.inMilliseconds);
    final pos = Duration(milliseconds: clampedMs);
    _seekTargetMs = clampedMs;
    _seekLockUntil = DateTime.now().add(const Duration(milliseconds: 1600));
    _syncPositionAnchor(pos);
    notifyListeners();
    try {
      await _player.seek(pos);
    } catch (_) {
      _seekLockUntil = null;
      _seekTargetMs = null;
    }
  }

  Future<void> seekRelative(Duration delta) async {
    await seek(_position + delta);
  }

  Future<void> next() async {
    if (_queue.isEmpty) return;
    _lastSkipDirection = 1;
    if (_loopMode == PlayLoopMode.shuffle && _queue.length > 1) {
      final rand = math.Random();
      int pick = _currentIndex;
      while (pick == _currentIndex) {
        pick = rand.nextInt(_queue.length);
      }
      await playTrack(_queue[pick]);
      return;
    }
    final nextIdx = (_currentIndex + 1) % _queue.length;
    await playTrack(_queue[nextIdx]);
  }

  Future<void> previous() async {
    if (_queue.isEmpty) return;
    if (_position.inSeconds > 3) {
      await seek(Duration.zero);
      return;
    }
    _lastSkipDirection = -1;
    if (_loopMode == PlayLoopMode.shuffle && _queue.length > 1) {
      final pick = math.Random().nextInt(_queue.length);
      await playTrack(_queue[pick]);
      return;
    }
    final prevIdx = (_currentIndex - 1 + _queue.length) % _queue.length;
    await playTrack(_queue[prevIdx]);
  }

  void _handleTrackCompleted() {
    if (_queue.isEmpty) return;
    if (_loopMode == PlayLoopMode.singleLoop) {
      unawaited(seek(Duration.zero).then((_) => _player.play()));
      return;
    }
    unawaited(next());
  }

  Future<void> setVolume(double v) async {
    _volume = v.clamp(0.0, 1.0);
    await _player.setVolume(_volume);
    notifyListeners();
  }

  Future<void> setSpeed(double s) async {
    _speed = s.clamp(0.5, 2.0);
    _syncPositionAnchor(_player.position);
    await _player.setSpeed(_speed);
    notifyListeners();
  }

  void cycleLoopMode() {
    final nextIdx = (_loopMode.index + 1) % PlayLoopMode.values.length;
    _loopMode = PlayLoopMode.values[nextIdx];
    notifyListeners();
  }

  void addToQueue(Track track) {
    if (_queue.any((t) => t.key == track.key)) return;
    _queue = [..._queue, track];
    notifyListeners();
  }

  /// 插入「下一首播放」：紧跟在当前播放曲目之后，立刻顺带预解析流地址
  void playNext(Track track) {
    if (_queue.isEmpty || _currentIndex < 0) {
      unawaited(playTrack(track, newQueue: [track]));
      return;
    }
    if (currentTrack?.key == track.key) return;
    final nextQueue = List<Track>.from(_queue);
    final existingIdx = nextQueue.indexWhere((t) => t.key == track.key);
    if (existingIdx >= 0) {
      nextQueue.removeAt(existingIdx);
      if (existingIdx < _currentIndex) _currentIndex--;
    }
    final insertPos = (_currentIndex + 1).clamp(0, nextQueue.length);
    nextQueue.insert(insertPos, track);
    _queue = nextQueue;
    notifyListeners();
    unawaited(_prefetchTrackAtOffset(1));
  }

  void removeFromQueue(int index) {
    if (index < 0 || index >= _queue.length) return;
    final nextQueue = List<Track>.from(_queue)..removeAt(index);
    if (index == _currentIndex) {
      _queue = nextQueue;
      if (nextQueue.isEmpty) {
        _currentIndex = -1;
        currentTrackNotifier.value = null;
        unawaited(_player.stop());
      } else {
        final target = index < nextQueue.length ? index : 0;
        unawaited(playTrack(nextQueue[target]));
      }
    } else {
      if (index < _currentIndex) _currentIndex--;
      _queue = nextQueue;
    }
    notifyListeners();
  }

  void clearQueue() {
    _queue = [];
    _currentIndex = -1;
    currentTrackNotifier.value = null;
    _syncPositionAnchor(Duration.zero);
    _duration = Duration.zero;
    _lyrics = const [];
    _lyricsLoading = false;
    _error = null;
    unawaited(_player.stop());
    notifyListeners();
  }

  @override
  void dispose() {
    _lyricsFlushTimer?.cancel();
    _nextStreamPrefetchTimer?.cancel();
    for (final s in _subs) {
      s.cancel();
    }
    positionNotifier.dispose();
    paletteNotifier.dispose();
    currentTrackNotifier.dispose();
    isPlayingNotifier.dispose();
    _playerInstance?.dispose();
    super.dispose();
  }
}

class _CachedLyricsEntry {
  _CachedLyricsEntry({
    required this.lrc,
    this.tlyrics,
    this.rlyrics,
    this.parsed,
  });

  final String lrc;
  final String? tlyrics;
  final String? rlyrics;
  List<LyricLine>? parsed;

  List<LyricLine> ensureParsed() {
    return parsed ??= parseLrcLyrics(lrc: lrc, tlyrics: tlyrics, rlyrics: rlyrics);
  }

  Map<String, dynamic> toJson() => {
        'lrc': lrc,
        if (tlyrics != null) 'tlrc': tlyrics,
        if (rlyrics != null) 'rlrc': rlyrics,
      };
}

/// 系统级后台音频处理器（对接 Android Media3 通知栏 / 蓝牙车机 & iOS 锁屏 NowPlaying）
class _FuckMusicAudioHandler extends BaseAudioHandler with SeekHandler {
  _FuckMusicAudioHandler({
    required this.player,
    required this.onSkipNext,
    required this.onSkipPrevious,
  }) {
    player.playbackEventStream.listen(_broadcastState);
  }

  final AudioPlayer player;
  final Future<void> Function() onSkipNext;
  final Future<void> Function() onSkipPrevious;

  void updateCurrentMediaItem(MediaItem item) {
    mediaItem.add(item);
  }

  void _broadcastState(PlaybackEvent event) {
    final playing = player.playing;
    playbackState.add(
      playbackState.value.copyWith(
        controls: [
          MediaControl.skipToPrevious,
          if (playing) MediaControl.pause else MediaControl.play,
          MediaControl.skipToNext,
        ],
        systemActions: const {
          MediaAction.seek,
          MediaAction.seekForward,
          MediaAction.seekBackward,
        },
        androidCompactActionIndices: const [0, 1, 2],
        processingState: const {
          ProcessingState.idle: AudioProcessingState.idle,
          ProcessingState.loading: AudioProcessingState.loading,
          ProcessingState.buffering: AudioProcessingState.buffering,
          ProcessingState.ready: AudioProcessingState.ready,
          ProcessingState.completed: AudioProcessingState.completed,
        }[player.processingState]!,
        playing: playing,
        updatePosition: player.position,
        bufferedPosition: player.bufferedPosition,
        speed: player.speed,
      ),
    );
  }

  @override
  Future<void> play() => player.play();

  @override
  Future<void> pause() => player.pause();

  @override
  Future<void> seek(Duration position) => player.seek(position);

  @override
  Future<void> skipToNext() => onSkipNext();

  @override
  Future<void> skipToPrevious() => onSkipPrevious();
}
