import 'package:flutter/foundation.dart';

/// 平台元信息
@immutable
class PlatformMeta {
  const PlatformMeta({
    required this.id,
    required this.name,
    required this.short,
    required this.colorHex,
    required this.canSearch,
    required this.canImportPlaylist,
    required this.canResolveAudio,
    required this.audioSupport,
    this.note,
    this.searchTypes = const ['track'],
  });

  final String id;
  final String name;
  final String short;
  final String colorHex;
  final bool canSearch;
  final bool canImportPlaylist;
  final bool canResolveAudio;
  final String audioSupport;
  final String? note;
  final List<String> searchTypes;

  factory PlatformMeta.fromJson(Map<String, dynamic> json) {
    return PlatformMeta(
      id: (json['id'] ?? 'netease').toString(),
      name: (json['name'] ?? json['id'] ?? '').toString(),
      short: (json['short'] ?? '').toString(),
      colorHex: (json['color'] ?? '#7C8CFF').toString(),
      canSearch: json['canSearch'] == true,
      canImportPlaylist: json['canImportPlaylist'] == true,
      canResolveAudio: json['canResolveAudio'] == true,
      audioSupport: (json['audioSupport'] ?? 'plugin').toString(),
      note: json['note']?.toString(),
      searchTypes: (json['searchTypes'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          const ['track'],
    );
  }

  static const List<PlatformMeta> fallbackList = [
    PlatformMeta(
      id: 'netease',
      name: '网易云音乐',
      short: '网易',
      colorHex: '#E63946',
      canSearch: true,
      canImportPlaylist: true,
      canResolveAudio: true,
      audioSupport: 'builtin',
      searchTypes: ['track', 'album', 'artist', 'playlist'],
    ),
    PlatformMeta(
      id: 'qq',
      name: 'QQ 音乐',
      short: 'QQ',
      colorHex: '#2ECC71',
      canSearch: true,
      canImportPlaylist: true,
      canResolveAudio: true,
      audioSupport: 'cookie',
      searchTypes: ['track', 'album', 'artist', 'playlist'],
    ),
    PlatformMeta(
      id: 'bilibili',
      name: '哔哩哔哩',
      short: 'B站',
      colorHex: '#FB7299',
      canSearch: true,
      canImportPlaylist: true,
      canResolveAudio: true,
      audioSupport: 'builtin',
      searchTypes: ['track', 'playlist'],
    ),
    PlatformMeta(
      id: 'kuwo',
      name: '酷我音乐',
      short: '酷我',
      colorHex: '#F4A261',
      canSearch: true,
      canImportPlaylist: true,
      canResolveAudio: true,
      audioSupport: 'cookie',
      searchTypes: ['track', 'album', 'artist', 'playlist'],
    ),
    PlatformMeta(
      id: 'kugou',
      name: '酷狗音乐',
      short: '酷狗',
      colorHex: '#3B82F6',
      canSearch: true,
      canImportPlaylist: true,
      canResolveAudio: false,
      audioSupport: 'plugin',
      searchTypes: ['track', 'album', 'playlist'],
    ),
    PlatformMeta(
      id: 'migu',
      name: '咪咕音乐',
      short: '咪咕',
      colorHex: '#EC4899',
      canSearch: true,
      canImportPlaylist: false,
      canResolveAudio: false,
      audioSupport: 'plugin',
      searchTypes: ['track'],
    ),
    PlatformMeta(
      id: 'applemusic',
      name: 'Apple Music',
      short: 'AM',
      colorHex: '#FA2D48',
      canSearch: true,
      canImportPlaylist: true,
      canResolveAudio: false,
      audioSupport: 'none',
      searchTypes: ['track', 'album', 'artist'],
    ),
  ];
}

/// 统一歌曲实体（与 @fm/shared Track 完全对齐）
@immutable
class Track {
  const Track({
    required this.id,
    required this.platform,
    required this.title,
    required this.artists,
    this.album,
    this.durationMs,
    this.cover,
    this.webUrl,
    this.vip,
    this.unavailable,
    this.extra,
  });

  final String id;
  final String platform;
  final String title;
  final List<String> artists;
  final String? album;
  final int? durationMs;
  final String? cover;
  final String? webUrl;
  final bool? vip;
  final bool? unavailable;
  final Map<String, dynamic>? extra;

  String get key => '$platform:$id';

  String get artistText => artists.isEmpty ? '群星' : artists.join(' / ');

  Duration get duration => Duration(milliseconds: durationMs ?? 0);

  factory Track.fromJson(Map<String, dynamic> json) {
    final rawArtists = json['artists'];
    final artists = rawArtists is List
        ? rawArtists.map((e) => e.toString()).where((s) => s.isNotEmpty).toList()
        : <String>[];
    final rawExtra = json['extra'];
    return Track(
      id: (json['id'] ?? '').toString(),
      platform: (json['platform'] ?? 'local').toString(),
      title: (json['title'] ?? '未知歌曲').toString(),
      artists: artists,
      album: json['album']?.toString(),
      durationMs: (json['durationMs'] as num?)?.toInt(),
      cover: json['cover']?.toString(),
      webUrl: json['webUrl']?.toString(),
      vip: json['vip'] is bool ? json['vip'] as bool : null,
      unavailable: json['unavailable'] is bool ? json['unavailable'] as bool : null,
      extra: rawExtra is Map<String, dynamic> ? Map<String, dynamic>.from(rawExtra) : null,
    );
  }

  Map<String, dynamic> toJson() {
    return {
      'id': id,
      'platform': platform,
      'title': title,
      'artists': artists,
      if (album != null) 'album': album,
      if (durationMs != null) 'durationMs': durationMs,
      if (cover != null) 'cover': cover,
      if (webUrl != null) 'webUrl': webUrl,
      if (vip != null) 'vip': vip,
      if (unavailable != null) 'unavailable': unavailable,
      if (extra != null) 'extra': extra,
    };
  }
}

/// 搜索专辑 / 歌手 / 歌单摘要
@immutable
class CollectionSummary {
  const CollectionSummary({
    required this.id,
    required this.platform,
    required this.type,
    required this.name,
    this.subtitle,
    this.cover,
    this.trackCount,
  });

  final String id;
  final String platform;
  final String type; // playlist / album / artist
  final String name;
  final String? subtitle;
  final String? cover;
  final int? trackCount;
}

/// 搜索结果
@immutable
class SearchResultData {
  const SearchResultData({
    required this.platform,
    required this.type,
    required this.keyword,
    required this.page,
    required this.hasMore,
    this.tracks = const [],
    this.collections = const [],
  });

  final String platform;
  final String type;
  final String keyword;
  final int page;
  final bool hasMore;
  final List<Track> tracks;
  final List<CollectionSummary> collections;

  factory SearchResultData.fromJson(Map<String, dynamic> json) {
    final platform = (json['platform'] ?? 'netease').toString();
    final type = (json['type'] ?? 'track').toString();
    final tracks = (json['tracks'] as List<dynamic>?)
            ?.whereType<Map<String, dynamic>>()
            .map(Track.fromJson)
            .toList() ??
        const <Track>[];

    final collections = <CollectionSummary>[];
    if (json['playlists'] is List) {
      for (final item in (json['playlists'] as List).whereType<Map<String, dynamic>>()) {
        collections.add(CollectionSummary(
          id: (item['id'] ?? '').toString(),
          platform: (item['platform'] ?? platform).toString(),
          type: 'playlist',
          name: (item['name'] ?? '').toString(),
          subtitle: item['creator']?.toString(),
          cover: item['cover']?.toString(),
          trackCount: (item['trackCount'] as num?)?.toInt(),
        ));
      }
    }
    if (json['albums'] is List) {
      for (final item in (json['albums'] as List).whereType<Map<String, dynamic>>()) {
        final artists = (item['artists'] as List?)?.map((e) => e.toString()).join(' / ');
        collections.add(CollectionSummary(
          id: (item['id'] ?? '').toString(),
          platform: (item['platform'] ?? platform).toString(),
          type: 'album',
          name: (item['name'] ?? '').toString(),
          subtitle: artists,
          cover: item['cover']?.toString(),
          trackCount: (item['trackCount'] as num?)?.toInt(),
        ));
      }
    }
    if (json['artists'] is List) {
      for (final item in (json['artists'] as List).whereType<Map<String, dynamic>>()) {
        collections.add(CollectionSummary(
          id: (item['id'] ?? '').toString(),
          platform: (item['platform'] ?? platform).toString(),
          type: 'artist',
          name: (item['name'] ?? '').toString(),
          cover: item['avatar']?.toString(),
          trackCount: (item['trackCount'] as num?)?.toInt(),
        ));
      }
    }

    return SearchResultData(
      platform: platform,
      type: type,
      keyword: (json['keyword'] ?? '').toString(),
      page: (json['page'] as num?)?.toInt() ?? 1,
      hasMore: json['hasMore'] == true,
      tracks: tracks,
      collections: collections,
    );
  }
}

/// 歌单同步记录（与后端 SyncPlaylistRecord 完全对齐）
@immutable
class PlaylistRecord {
  const PlaylistRecord({
    required this.id,
    required this.platform,
    required this.name,
    required this.localKey,
    required this.tracks,
    required this.savedAt,
    required this.updatedAt,
    this.sourceKind = 'manual',
    this.sourceDetail,
    this.cover,
    this.creator,
    this.description,
    this.webUrl,
    this.deletedAt,
    this.rev,
  });

  final String id;
  final String platform;
  final String name;
  final String localKey;
  final List<Track> tracks;
  final int savedAt;
  final int updatedAt;
  final String sourceKind;
  final String? sourceDetail;
  final String? cover;
  final String? creator;
  final String? description;
  final String? webUrl;
  final int? deletedAt;
  final int? rev;

  bool get isDeleted => deletedAt != null && deletedAt! > 0;

  String? get effectiveCover {
    for (int i = tracks.length - 1; i >= 0; i--) {
      final c = tracks[i].cover?.trim();
      if (c != null && c.isNotEmpty) return c;
    }
    return cover;
  }

  PlaylistRecord copyWith({
    String? name,
    List<Track>? tracks,
    int? updatedAt,
    String? cover,
    int? deletedAt,
    bool clearDeletedAt = false,
    int? rev,
  }) {
    return PlaylistRecord(
      id: id,
      platform: platform,
      name: name ?? this.name,
      localKey: localKey,
      tracks: tracks ?? this.tracks,
      savedAt: savedAt,
      updatedAt: updatedAt ?? this.updatedAt,
      sourceKind: sourceKind,
      sourceDetail: sourceDetail,
      cover: cover ?? this.cover,
      creator: creator,
      description: description,
      webUrl: webUrl,
      deletedAt: clearDeletedAt ? null : (deletedAt ?? this.deletedAt),
      rev: rev ?? this.rev,
    );
  }

  factory PlaylistRecord.fromJson(Map<String, dynamic> json) {
    final platform = (json['platform'] ?? 'local').toString();
    final id = (json['id'] ?? '').toString();
    final localKey = (json['localKey'] ?? '$platform:$id').toString();
    final tracks = (json['tracks'] as List<dynamic>?)
            ?.whereType<Map<String, dynamic>>()
            .map(Track.fromJson)
            .toList() ??
        const <Track>[];
    final now = DateTime.now().millisecondsSinceEpoch;
    return PlaylistRecord(
      id: id,
      platform: platform,
      name: (json['name'] ?? '未命名歌单').toString(),
      localKey: localKey,
      tracks: tracks,
      savedAt: (json['savedAt'] as num?)?.toInt() ?? now,
      updatedAt: (json['updatedAt'] as num?)?.toInt() ?? now,
      sourceKind: (json['sourceKind'] ?? 'manual').toString(),
      sourceDetail: json['sourceDetail']?.toString(),
      cover: json['cover']?.toString(),
      creator: json['creator']?.toString(),
      description: json['description']?.toString(),
      webUrl: json['webUrl']?.toString(),
      deletedAt: (json['deletedAt'] as num?)?.toInt(),
      rev: (json['rev'] as num?)?.toInt(),
    );
  }

  Map<String, dynamic> toJson() {
    return {
      'id': id,
      'platform': platform,
      'name': name,
      'localKey': localKey,
      'tracks': tracks.map((t) => t.toJson()).toList(),
      'trackCount': tracks.length,
      'savedAt': savedAt,
      'updatedAt': updatedAt,
      'sourceKind': sourceKind,
      if (sourceDetail != null) 'sourceDetail': sourceDetail,
      if (effectiveCover != null) 'cover': effectiveCover,
      if (creator != null) 'creator': creator,
      if (description != null) 'description': description,
      if (webUrl != null) 'webUrl': webUrl,
      if (deletedAt != null) 'deletedAt': deletedAt,
      if (rev != null) 'rev': rev,
    };
  }
}

/// 转码预设
@immutable
class ConvertProfileItem {
  const ConvertProfileItem({
    required this.id,
    required this.name,
    required this.description,
    required this.format,
    this.summary,
  });

  final String id;
  final String name;
  final String description;
  final String format;
  final String? summary;

  factory ConvertProfileItem.fromJson(Map<String, dynamic> json) {
    return ConvertProfileItem(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
      description: (json['description'] ?? '').toString(),
      format: (json['format'] ?? 'mp3').toString(),
      summary: json['summary']?.toString(),
    );
  }
}

/// 音源解析结果
@immutable
class ResolvedPlayResult {
  const ResolvedPlayResult({
    required this.streamUrl,
    required this.quality,
    required this.format,
    required this.resolvedBy,
    this.directUrl,
    this.directPlayable = false,
    this.matchedPlatform,
    this.matchedScore,
    this.trail = const [],
  });

  final String streamUrl;
  final String? directUrl;
  final bool directPlayable;
  final String quality;
  final String format;
  final String resolvedBy;
  final String? matchedPlatform;
  final double? matchedScore;
  final List<String> trail;
}

/// 播放历史记录条目（按曲目去重，记录最近播放时间与累计播放次数）
@immutable
class HistoryEntry {
  const HistoryEntry({
    required this.track,
    required this.playedAt,
    this.playCount = 1,
  });

  final Track track;
  final int playedAt;
  final int playCount;

  String get trackKey => track.key;

  HistoryEntry copyWith({
    Track? track,
    int? playedAt,
    int? playCount,
  }) {
    return HistoryEntry(
      track: track ?? this.track,
      playedAt: playedAt ?? this.playedAt,
      playCount: playCount ?? this.playCount,
    );
  }

  factory HistoryEntry.fromJson(Map<String, dynamic> json) {
    return HistoryEntry(
      track: Track.fromJson(json['track'] as Map<String, dynamic>),
      playedAt: (json['playedAt'] as num?)?.toInt() ?? 0,
      playCount: ((json['playCount'] as num?)?.toInt() ?? 1).clamp(1, 999999),
    );
  }

  Map<String, dynamic> toJson() => {
        'track': track.toJson(),
        'playedAt': playedAt,
        'playCount': playCount,
      };
}

/// 友好相对时间格式化（用于播放历史列表）
String formatRelativeTime(int epochMs, {DateTime? now}) {
  if (epochMs <= 0) return '';
  final ref = now ?? DateTime.now();
  final dt = DateTime.fromMillisecondsSinceEpoch(epochMs);
  final diff = ref.difference(dt);
  if (diff.inSeconds < 60) return '刚刚';
  if (diff.inMinutes < 60) return '${diff.inMinutes}分钟前';
  if (diff.inHours < 24 && dt.day == ref.day) return '${diff.inHours}小时前';
  final yesterday = ref.subtract(const Duration(days: 1));
  if (dt.year == yesterday.year && dt.month == yesterday.month && dt.day == yesterday.day) {
    return '昨天 ${dt.hour.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}';
  }
  if (dt.year == ref.year) {
    return '${dt.month}月${dt.day}日';
  }
  return '${dt.year}/${dt.month}/${dt.day}';
}

/// 两步式下载准备结果
@immutable
class PreparedDownload {
  const PreparedDownload({
    required this.downloadId,
    required this.downloadUrl,
    required this.filename,
    required this.format,
    required this.sizeBytes,
    required this.quality,
    required this.resolvedBy,
    this.lyrics,
    this.coverUrl,
  });

  final String downloadId;
  final String downloadUrl;
  final String filename;
  final String format;
  final int sizeBytes;
  final String quality;
  final String resolvedBy;
  final String? lyrics;
  final String? coverUrl;

  factory PreparedDownload.fromJson(Map<String, dynamic> json) {
    return PreparedDownload(
      downloadId: (json['downloadId'] ?? '').toString(),
      downloadUrl: (json['downloadUrl'] ?? '').toString(),
      filename: (json['filename'] ?? 'music.mp3').toString(),
      format: (json['format'] ?? 'mp3').toString(),
      sizeBytes: (json['sizeBytes'] as num?)?.toInt() ?? 0,
      quality: (json['quality'] ?? '320k').toString(),
      resolvedBy: (json['resolvedBy'] ?? '').toString(),
      lyrics: json['lyrics']?.toString(),
      coverUrl: json['coverUrl']?.toString(),
    );
  }
}

/// 本机已下载歌曲索引（支持离线播放与文件管理）
@immutable
class DownloadedTrack {
  const DownloadedTrack({
    required this.track,
    required this.localPath,
    required this.filename,
    required this.format,
    required this.quality,
    required this.sizeBytes,
    required this.downloadedAt,
    this.publicDisplayPath,
    this.playlistName,
    this.lyrics,
  });

  final Track track;
  final String localPath;
  final String filename;
  final String format;
  final String quality;
  final int sizeBytes;
  final int downloadedAt;
  /// Android MediaStore 公共路径或 iOS 文件App展示路径
  final String? publicDisplayPath;
  final String? playlistName;
  final String? lyrics;

  String get trackKey => track.key;

  factory DownloadedTrack.fromJson(Map<String, dynamic> json) {
    return DownloadedTrack(
      track: Track.fromJson(json['track'] as Map<String, dynamic>),
      localPath: (json['localPath'] ?? '').toString(),
      filename: (json['filename'] ?? '').toString(),
      format: (json['format'] ?? 'mp3').toString(),
      quality: (json['quality'] ?? '320k').toString(),
      sizeBytes: (json['sizeBytes'] as num?)?.toInt() ?? 0,
      downloadedAt: (json['downloadedAt'] as num?)?.toInt() ?? 0,
      publicDisplayPath: json['publicDisplayPath']?.toString(),
      playlistName: json['playlistName']?.toString(),
      lyrics: json['lyrics']?.toString(),
    );
  }

  Map<String, dynamic> toJson() {
    return {
      'track': track.toJson(),
      'localPath': localPath,
      'filename': filename,
      'format': format,
      'quality': quality,
      'sizeBytes': sizeBytes,
      'downloadedAt': downloadedAt,
      if (publicDisplayPath != null) 'publicDisplayPath': publicDisplayPath,
      if (playlistName != null) 'playlistName': playlistName,
      if (lyrics != null) 'lyrics': lyrics,
    };
  }
}

/// 逐字/逐词时间戳片段（支持增强 LRC <mm:ss.xx> 与智能分词合成）
@immutable
class LyricWord {
  const LyricWord({
    required this.text,
    required this.startFraction,
    required this.endFraction,
    this.startTime,
    this.endTime,
  });

  final String text;
  final double startFraction;
  final double endFraction;
  final Duration? startTime;
  final Duration? endTime;
}

/// 歌词时间轴行（支持原文 + 翻译 + 罗马音 + 逐词扫光分段）
@immutable
class LyricLine {
  const LyricLine({
    required this.time,
    required this.text,
    this.translation,
    this.romaji,
    this.words = const [],
  });

  final Duration time;
  final String text;
  final String? translation;
  final String? romaji;
  final List<LyricWord> words;
}

/// 将单行文本切分为自然的逐词/逐字单元，并按视觉发音权重分配 [0, 1] 区间
List<LyricWord> buildSmartLyricWords(String text) {
  final trimmed = text.trim();
  if (trimmed.isEmpty) return const [];

  // 英文单词/标点 + 中日韩单字分别切分，保留空格
  final tokenReg = RegExp(r"[A-Za-z0-9'’-]+\s*|\s+|[^\sA-Za-z0-9]");
  final rawTokens = tokenReg.allMatches(trimmed).map((m) => m.group(0)!).toList();
  if (rawTokens.isEmpty) {
    return [LyricWord(text: trimmed, startFraction: 0.0, endFraction: 1.0)];
  }

  // 合并孤立标点与前一个词，减少过度碎片化
  final tokens = <String>[];
  final punctReg = RegExp(r'^[,.;:!?，。！？、；：）》】"”]+$');
  for (final tok in rawTokens) {
    if (tokens.isNotEmpty && punctReg.hasMatch(tok.trim())) {
      tokens[tokens.length - 1] = '${tokens.last}$tok';
    } else if (tok.trim().isEmpty && tokens.isNotEmpty) {
      tokens[tokens.length - 1] = '${tokens.last}$tok';
    } else {
      tokens.add(tok);
    }
  }

  double totalWeight = 0;
  final weights = <double>[];
  for (final tok in tokens) {
    final clean = tok.trim();
    if (clean.isEmpty) {
      weights.add(0.25);
    } else if (RegExp(r'^[A-Za-z0-9]').hasMatch(clean)) {
      // 英文单词按音节/字母长度加权
      weights.add((clean.length * 0.45).clamp(0.85, 3.6));
    } else {
      // 中日韩单字近似等时
      weights.add(1.15);
    }
    totalWeight += weights.last;
  }

  if (totalWeight <= 0) totalWeight = 1;
  final out = <LyricWord>[];
  double acc = 0;
  for (int i = 0; i < tokens.length; i++) {
    final start = acc / totalWeight;
    acc += weights[i];
    final end = (i == tokens.length - 1) ? 1.0 : (acc / totalWeight);
    out.add(LyricWord(text: tokens[i], startFraction: start, endFraction: end));
  }
  return out;
}

/// 解析 LRC 歌词文本（支持标准 LRC、增强逐字 <mm:ss.xx>、[offset:ms] 及双语翻译/罗马音按时间戳对齐）
List<LyricLine> parseLrcLyrics({
  String? lrc,
  String? tlyrics,
  String? rlyrics,
}) {
  if (lrc == null || lrc.trim().isEmpty) return const [];

  int parseTimeMs(String minStr, String secStr, String? fracStr) {
    final min = int.tryParse(minStr) ?? 0;
    final sec = int.tryParse(secStr) ?? 0;
    final fracRaw = fracStr ?? '0';
    final ms = fracRaw.length >= 3
        ? int.tryParse(fracRaw.substring(0, 3)) ?? 0
        : fracRaw.length == 2
            ? (int.tryParse(fracRaw) ?? 0) * 10
            : (int.tryParse(fracRaw) ?? 0) * 100;
    return min * 60000 + sec * 1000 + ms;
  }

  int lrcOffsetMs = 0;
  final offsetMatch = RegExp(r'\[offset:\s*([+-]?\d+)\s*\]', caseSensitive: false).firstMatch(lrc);
  if (offsetMatch != null) {
    lrcOffsetMs = int.tryParse(offsetMatch.group(1) ?? '0') ?? 0;
  }

  final lineTimeReg = RegExp(r'\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]');
  final wordTimeReg = RegExp(r'<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>');

  Map<int, ({String text, List<LyricWord>? explicitWords})> parseRaw(String raw, int offset) {
    final map = <int, ({String text, List<LyricWord>? explicitWords})>{};
    for (final line in raw.split('\n')) {
      final matches = lineTimeReg.allMatches(line).toList();
      if (matches.isEmpty) continue;
      final body = line.replaceAll(lineTimeReg, '').trim();
      if (body.isEmpty) continue;

      // 检测是否包含增强 LRC 逐字标签 <mm:ss.xx>
      final wordMatches = wordTimeReg.allMatches(body).toList();
      String plainText = body;
      List<({int ms, String seg})>? rawWords;
      if (wordMatches.isNotEmpty) {
        final buf = StringBuffer();
        rawWords = [];
        final prefix = body.substring(0, wordMatches.first.start);
        if (prefix.isNotEmpty) {
          buf.write(prefix);
        }
        for (int i = 0; i < wordMatches.length; i++) {
          final m = wordMatches[i];
          final nextStart = (i + 1 < wordMatches.length) ? wordMatches[i + 1].start : body.length;
          final seg = body.substring(m.end, nextStart);
          if (seg.isEmpty) continue;
          buf.write(seg);
          final wMs = parseTimeMs(m.group(1)!, m.group(2)!, m.group(3)) - offset;
          rawWords.add((ms: wMs < 0 ? 0 : wMs, seg: seg));
        }
        plainText = buf.toString().trim();
      }
      if (plainText.isEmpty) continue;

      for (final m in matches) {
        final totalMs = (parseTimeMs(m.group(1)!, m.group(2)!, m.group(3)) - offset);
        final clampedMs = totalMs < 0 ? 0 : totalMs;

        List<LyricWord>? explicit;
        if (rawWords != null && rawWords.isNotEmpty) {
          final lineStart = clampedMs;
          final lastMs = rawWords.last.ms;
          final span = (lastMs - lineStart + 450).clamp(400, 15000);
          explicit = [];
          for (int i = 0; i < rawWords.length; i++) {
            final cur = rawWords[i];
            final nextMs = (i + 1 < rawWords.length) ? rawWords[i + 1].ms : cur.ms + 450;
            explicit.add(
              LyricWord(
                text: cur.seg,
                startFraction: ((cur.ms - lineStart) / span).clamp(0.0, 1.0),
                endFraction: ((nextMs - lineStart) / span).clamp(0.0, 1.0),
                startTime: Duration(milliseconds: cur.ms),
                endTime: Duration(milliseconds: nextMs),
              ),
            );
          }
        }
        map[clampedMs] = (text: plainText, explicitWords: explicit);
      }
    }
    return map;
  }

  final mainMap = parseRaw(lrc, lrcOffsetMs);
  if (mainMap.isEmpty) return const [];

  final transMap =
      tlyrics != null && tlyrics.trim().isNotEmpty ? parseRaw(tlyrics, 0) : const <int, ({String text, List<LyricWord>? explicitWords})>{};
  final romaMap =
      rlyrics != null && rlyrics.trim().isNotEmpty ? parseRaw(rlyrics, 0) : const <int, ({String text, List<LyricWord>? explicitWords})>{};

  String? findNearest(Map<int, ({String text, List<LyricWord>? explicitWords})> map, int ms) {
    if (map.isEmpty) return null;
    if (map.containsKey(ms)) return map[ms]!.text;
    String? best;
    int bestDiff = 600;
    for (final entry in map.entries) {
      final diff = (entry.key - ms).abs();
      if (diff < bestDiff) {
        bestDiff = diff;
        best = entry.value.text;
      }
    }
    return best;
  }

  final sortedKeys = mainMap.keys.toList()..sort();
  return sortedKeys.map((ms) {
    final entry = mainMap[ms]!;
    return LyricLine(
      time: Duration(milliseconds: ms),
      text: entry.text,
      translation: findNearest(transMap, ms),
      romaji: findNearest(romaMap, ms),
      words: entry.explicitWords ?? buildSmartLyricWords(entry.text),
    );
  }).toList();
}

/// 网易云被回复的原评论摘要
@immutable
class RepliedComment {
  const RepliedComment({
    required this.userName,
    required this.content,
  });

  final String userName;
  final String content;

  factory RepliedComment.fromJson(Map<String, dynamic> json) {
    return RepliedComment(
      userName: (json['userName'] ?? '网易云用户').toString(),
      content: (json['content'] ?? '').toString(),
    );
  }
}

/// 网易云单条评论实体
@immutable
class SongComment {
  const SongComment({
    required this.id,
    required this.userName,
    required this.content,
    required this.time,
    required this.timeStr,
    required this.likedCount,
    this.userAvatar,
    this.ipLocation,
    this.isHot = false,
    this.beReplied,
  });

  final String id;
  final String userName;
  final String? userAvatar;
  final String content;
  final int time;
  final String timeStr;
  final int likedCount;
  final String? ipLocation;
  final bool isHot;
  final RepliedComment? beReplied;

  factory SongComment.fromJson(Map<String, dynamic> json) {
    final rawReplied = json['beReplied'];
    return SongComment(
      id: (json['id'] ?? '').toString(),
      userName: (json['userName'] ?? '网易云用户').toString(),
      userAvatar: json['userAvatar']?.toString(),
      content: (json['content'] ?? '').toString(),
      time: (json['time'] as num?)?.toInt() ?? 0,
      timeStr: (json['timeStr'] ?? '').toString(),
      likedCount: (json['likedCount'] as num?)?.toInt() ?? 0,
      ipLocation: json['ipLocation']?.toString(),
      isHot: json['isHot'] == true,
      beReplied: rawReplied is Map<String, dynamic> ? RepliedComment.fromJson(rawReplied) : null,
    );
  }
}

/// 跨平台评论自动匹配到的网易云原曲信息
@immutable
class MatchedCommentTrack {
  const MatchedCommentTrack({
    required this.id,
    required this.title,
    required this.artists,
    this.cover,
  });

  final String id;
  final String title;
  final List<String> artists;
  final String? cover;

  String get artistText => artists.isEmpty ? '群星' : artists.join(' / ');

  factory MatchedCommentTrack.fromJson(Map<String, dynamic> json) {
    final rawArtists = json['artists'];
    return MatchedCommentTrack(
      id: (json['id'] ?? '').toString(),
      title: (json['title'] ?? '').toString(),
      artists: rawArtists is List ? rawArtists.map((e) => e.toString()).toList() : const [],
      cover: json['cover']?.toString(),
    );
  }
}

/// 歌曲评论分页结果
@immutable
class SongCommentsPage {
  const SongCommentsPage({
    required this.total,
    required this.hotComments,
    required this.comments,
    required this.hasMoreHot,
    required this.hasMoreLatest,
    this.neteaseSongId,
    this.matchedTrack,
    this.nextBeforeTime,
  });

  final String? neteaseSongId;
  final MatchedCommentTrack? matchedTrack;
  final int total;
  final List<SongComment> hotComments;
  final List<SongComment> comments;
  final bool hasMoreHot;
  final bool hasMoreLatest;
  final int? nextBeforeTime;

  factory SongCommentsPage.fromJson(Map<String, dynamic> json) {
    final rawMatched = json['matchedTrack'];
    return SongCommentsPage(
      neteaseSongId: json['neteaseSongId']?.toString(),
      matchedTrack: rawMatched is Map<String, dynamic> ? MatchedCommentTrack.fromJson(rawMatched) : null,
      total: (json['total'] as num?)?.toInt() ?? 0,
      hotComments: (json['hotComments'] as List<dynamic>?)
              ?.whereType<Map<String, dynamic>>()
              .map(SongComment.fromJson)
              .toList() ??
          const <SongComment>[],
      comments: (json['comments'] as List<dynamic>?)
              ?.whereType<Map<String, dynamic>>()
              .map(SongComment.fromJson)
              .toList() ??
          const <SongComment>[],
      hasMoreHot: json['hasMoreHot'] == true,
      hasMoreLatest: json['hasMoreLatest'] == true,
      nextBeforeTime: (json['nextBeforeTime'] as num?)?.toInt(),
    );
  }
}

/// 评论点赞数 / 总评论数友好格式化（如 823337 -> "82.3w"）
String formatCompactCount(int count) {
  if (count >= 100000000) {
    return '${(count / 100000000).toStringAsFixed(1)}亿';
  }
  if (count >= 10000) {
    return '${(count / 10000).toStringAsFixed(1)}w';
  }
  return '$count';
}
