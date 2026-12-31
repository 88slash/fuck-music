import 'dart:collection';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../data/repositories/app_config_repository.dart';
import '../../domain/models/music_models.dart';
import 'liquid_glass.dart';
import 'liquid_glass_kit.dart';
import 'track_artwork.dart';

/// 弹出液态玻璃「网易云评论区」抽屉（全平台每一首歌皆可查看热评与最新评论）
Future<void> showSongCommentsSheet(
  BuildContext context, {
  required Track track,
  required AppConfigRepository config,
  required Color accentColor,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    barrierColor: Colors.black.withValues(alpha: 0.52),
    builder: (ctx) => DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.80,
      maxChildSize: 0.94,
      minChildSize: 0.48,
      builder: (_, scrollCtrl) => Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 680),
          child: LiquidGlassSurface(
            borderRadius: const BorderRadius.vertical(top: Radius.circular(26)),
            blur: 34,
            tint: const Color(0xFF10121D),
            opacity: 0.82,
            borderOpacity: 0.24,
            lowPower: config.lowPowerMode,
            child: SafeArea(
              top: false,
              child: Column(
                children: [
                  const SizedBox(height: 10),
                  Container(
                    width: 38,
                    height: 4,
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(2),
                      color: Colors.white.withValues(alpha: 0.24),
                    ),
                  ),
                  Expanded(
                    child: SongCommentsPanel(
                      track: track,
                      config: config,
                      accentColor: accentColor,
                      scrollController: scrollCtrl,
                      showTrackHeader: true,
                      onClose: () => Navigator.of(ctx).pop(),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

class _CommentsCacheEntry {
  _CommentsCacheEntry({
    required this.total,
    required this.hotComments,
    required this.latestComments,
    required this.hasMoreHot,
    required this.hasMoreLatest,
    this.neteaseSongId,
    this.matchedTrack,
    this.hotPage = 1,
    this.latestPage = 1,
    this.latestBeforeTime,
  });

  final String? neteaseSongId;
  final MatchedCommentTrack? matchedTrack;
  final int total;
  final List<SongComment> hotComments;
  final List<SongComment> latestComments;
  final bool hasMoreHot;
  final bool hasMoreLatest;
  final int hotPage;
  final int latestPage;
  final int? latestBeforeTime;
}

/// 网易云评论区核心视图（可独立嵌入桌面全屏舞台，也可装入移动端底部抽屉）
class SongCommentsPanel extends StatefulWidget {
  const SongCommentsPanel({
    super.key,
    required this.track,
    required this.config,
    required this.accentColor,
    this.scrollController,
    this.showTrackHeader = false,
    this.onClose,
  });

  final Track track;
  final AppConfigRepository config;
  final Color accentColor;
  final ScrollController? scrollController;
  final bool showTrackHeader;
  final VoidCallback? onClose;

  @override
  State<SongCommentsPanel> createState() => _SongCommentsPanelState();
}

class _SongCommentsPanelState extends State<SongCommentsPanel> {
  static final LinkedHashMap<String, _CommentsCacheEntry> _cache = LinkedHashMap();
  static const _maxCacheSize = 40;

  CancelToken? _cancelToken;
  int _tab = 0; // 0: 精彩热评, 1: 最新评论
  bool _loading = true;
  bool _loadingMore = false;
  String? _error;

  String? _neteaseSongId;
  MatchedCommentTrack? _matchedTrack;
  int _total = 0;
  List<SongComment> _hotComments = const [];
  List<SongComment> _latestComments = const [];
  bool _hasMoreHot = false;
  bool _hasMoreLatest = false;
  int _hotPage = 1;
  int _latestPage = 1;
  int? _latestBeforeTime;

  @override
  void initState() {
    super.initState();
    _loadInitial();
  }

  @override
  void didUpdateWidget(covariant SongCommentsPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.track.key != widget.track.key) {
      _tab = 0;
      _loadInitial();
    }
  }

  @override
  void dispose() {
    _cancelToken?.cancel();
    super.dispose();
  }

  void _saveToCache() {
    final key = widget.track.key;
    _cache.remove(key);
    _cache[key] = _CommentsCacheEntry(
      neteaseSongId: _neteaseSongId,
      matchedTrack: _matchedTrack,
      total: _total,
      hotComments: List.of(_hotComments),
      latestComments: List.of(_latestComments),
      hasMoreHot: _hasMoreHot,
      hasMoreLatest: _hasMoreLatest,
      hotPage: _hotPage,
      latestPage: _latestPage,
      latestBeforeTime: _latestBeforeTime,
    );
    while (_cache.length > _maxCacheSize) {
      _cache.remove(_cache.keys.first);
    }
  }

  Future<void> _loadInitial({bool forceRefresh = false}) async {
    _cancelToken?.cancel();

    final cached = !forceRefresh ? _cache[widget.track.key] : null;
    if (cached != null) {
      setState(() {
        _neteaseSongId = cached.neteaseSongId;
        _matchedTrack = cached.matchedTrack;
        _total = cached.total;
        _hotComments = cached.hotComments;
        _latestComments = cached.latestComments;
        _hasMoreHot = cached.hasMoreHot;
        _hasMoreLatest = cached.hasMoreLatest;
        _hotPage = cached.hotPage;
        _latestPage = cached.latestPage;
        _latestBeforeTime = cached.latestBeforeTime;
        _loading = false;
        _loadingMore = false;
        _error = null;
        if (_hotComments.isEmpty && _latestComments.isNotEmpty) {
          _tab = 1;
        }
      });
      return;
    }

    _cancelToken = CancelToken();
    setState(() {
      _loading = true;
      _loadingMore = false;
      _error = null;
      _hotComments = const [];
      _latestComments = const [];
      _total = 0;
      _matchedTrack = null;
      _neteaseSongId = null;
      _hotPage = 1;
      _latestPage = 1;
      _latestBeforeTime = null;
    });

    try {
      final res = await widget.config.api.fetchSongComments(
        widget.track,
        type: 'all',
        page: 1,
        pageSize: 20,
        cancelToken: _cancelToken,
      );
      if (!mounted) return;
      setState(() {
        _neteaseSongId = res.neteaseSongId;
        _matchedTrack = res.matchedTrack;
        _total = res.total;
        _hotComments = res.hotComments;
        _latestComments = res.comments;
        _hasMoreHot = res.hasMoreHot;
        _hasMoreLatest = res.hasMoreLatest;
        _hotPage = 1;
        _latestPage = 1;
        _latestBeforeTime = res.nextBeforeTime;
        _loading = false;
        // 某些小众歌暂无热评但有最新评论，自动切到最新评论避免看到空页
        if (_hotComments.isEmpty && _latestComments.isNotEmpty) {
          _tab = 1;
        }
      });
      _saveToCache();
    } catch (e) {
      if (!mounted) return;
      if (e.toString().contains('取消')) return;
      setState(() {
        _loading = false;
        _error = e.toString();
      });
    }
  }

  Future<void> _loadMore() async {
    if (_loading || _loadingMore) return;
    final isHotTab = _tab == 0;
    if (isHotTab && !_hasMoreHot) return;
    if (!isHotTab && !_hasMoreLatest) return;

    setState(() => _loadingMore = true);
    final token = CancelToken();
    _cancelToken = token;

    try {
      if (isHotTab) {
        final nextPage = _hotPage + 1;
        final res = await widget.config.api.fetchSongComments(
          widget.track,
          type: 'hot',
          page: nextPage,
          pageSize: 20,
          cancelToken: token,
        );
        if (!mounted) return;
        final seen = _hotComments.map((c) => c.id).toSet();
        final merged = [
          ..._hotComments,
          ...res.hotComments.where((c) => seen.add(c.id)),
        ];
        setState(() {
          _hotComments = merged;
          _hotPage = nextPage;
          _hasMoreHot = res.hasMoreHot && res.hotComments.isNotEmpty;
          _loadingMore = false;
        });
      } else {
        final nextPage = _latestPage + 1;
        final res = await widget.config.api.fetchSongComments(
          widget.track,
          type: 'latest',
          page: nextPage,
          pageSize: 20,
          beforeTime: _latestBeforeTime,
          cancelToken: token,
        );
        if (!mounted) return;
        final seen = _latestComments.map((c) => c.id).toSet();
        final merged = [
          ..._latestComments,
          ...res.comments.where((c) => seen.add(c.id)),
        ];
        setState(() {
          _latestComments = merged;
          _latestPage = nextPage;
          _latestBeforeTime = res.nextBeforeTime ?? _latestBeforeTime;
          _hasMoreLatest = res.hasMoreLatest && res.comments.isNotEmpty;
          _loadingMore = false;
        });
      }
      _saveToCache();
    } catch (_) {
      if (mounted) setState(() => _loadingMore = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final activeList = _tab == 0 ? _hotComments : _latestComments;
    final hasMore = _tab == 0 ? _hasMoreHot : _hasMoreLatest;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        // 顶部歌曲与评论数信息（抽屉态显示完整封面头，嵌入态显示精简统计条）
        if (widget.showTrackHeader)
          Padding(
            padding: const EdgeInsets.fromLTRB(18, 12, 12, 10),
            child: Row(
              children: [
                TrackArtwork(
                  url: widget.track.cover ?? _matchedTrack?.cover,
                  size: 46,
                  borderRadius: 11,
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          const Text(
                            '网易云热评',
                            style: TextStyle(
                              color: Colors.white,
                              fontSize: 16.5,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -0.3,
                            ),
                          ),
                          if (_total > 0) ...[
                            const SizedBox(width: 8),
                            GlassBadge(
                              label: formatCompactCount(_total),
                              color: widget.accentColor,
                              compact: true,
                            ),
                          ],
                        ],
                      ),
                      const SizedBox(height: 2.5),
                      Text(
                        '${widget.track.title} · ${widget.track.artistText}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: Colors.white.withValues(alpha: 0.56), fontSize: 12),
                      ),
                    ],
                  ),
                ),
                if (widget.onClose != null)
                  IconButton(
                    tooltip: '关闭',
                    icon: const Icon(Icons.close_rounded, color: Colors.white60, size: 20),
                    onPressed: widget.onClose,
                  ),
              ],
            ),
          ),

        // 液态玻璃滑动透镜分段切换（精彩热评 / 最新评论）+ 刷新
        Padding(
          padding: EdgeInsets.fromLTRB(widget.showTrackHeader ? 18 : 4, 2, widget.showTrackHeader ? 16 : 4, 10),
          child: Row(
            children: [
              GlassTabs<int>(
                value: _tab,
                accent: widget.accentColor,
                height: 34,
                onChanged: (idx) => setState(() => _tab = idx),
                options: [
                  GlassTabOption(
                    value: 0,
                    label: _hotComments.isNotEmpty ? '精彩热评 (${_hotComments.length})' : '精彩热评',
                  ),
                  GlassTabOption(
                    value: 1,
                    label: _total > 0 ? '最新评论 (${formatCompactCount(_total)})' : '最新评论',
                  ),
                ],
              ),
              const Spacer(),
              GlassButton(
                tooltip: '刷新评论',
                icon: Icons.refresh_rounded,
                size: GlassButtonSize.sm,
                onTap: _loading ? null : () => _loadInitial(forceRefresh: true),
              ),
            ],
          ),
        ),

        // 若由非网易云歌曲自动匹配而来，给出一行克制溯源液态胶囊
        if (_matchedTrack != null)
          Padding(
            padding: EdgeInsets.fromLTRB(widget.showTrackHeader ? 18 : 4, 0, widget.showTrackHeader ? 18 : 4, 10),
            child: LiquidGlassSurface(
              borderRadius: BorderRadius.circular(12),
              style: GlassSurfaceStyle.hybrid,
              blur: 0,
              showShadow: false,
              opacity: 0.20,
              borderOpacity: 0.24,
              lowPower: widget.config.effectiveLowPower,
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.auto_awesome_rounded, size: 13, color: Color(0xFFE63946)),
                  const SizedBox(width: 6),
                  Flexible(
                    child: Text(
                      '已自动关联网易云原曲：${_matchedTrack!.title} - ${_matchedTrack!.artistText}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: Colors.white.withValues(alpha: 0.72), fontSize: 11.2),
                    ),
                  ),
                ],
              ),
            ),
          ),

        if (widget.showTrackHeader) Divider(height: 1, color: Colors.white.withValues(alpha: 0.07)),

        // 主体列表
        Expanded(
          child: _loading
              ? _buildSkeletonList()
              : _error != null
                  ? Center(
                      child: Padding(
                        padding: const EdgeInsets.all(24),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const Icon(Icons.cloud_off_rounded, size: 34, color: Colors.white30),
                            const SizedBox(height: 10),
                            Text(
                              _error!,
                              textAlign: TextAlign.center,
                              style: const TextStyle(color: Colors.white60, fontSize: 13),
                            ),
                            const SizedBox(height: 14),
                            GlassButton(
                              icon: Icons.refresh_rounded,
                              label: '重新加载',
                              size: GlassButtonSize.md,
                              style: GlassSurfaceStyle.hybrid,
                              onTap: () => _loadInitial(forceRefresh: true),
                            ),
                          ],
                        ),
                      ),
                    )
                  : activeList.isEmpty
                      ? Center(
                          child: Padding(
                            padding: const EdgeInsets.all(24),
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(
                                  Icons.chat_bubble_outline_rounded,
                                  size: 36,
                                  color: Colors.white.withValues(alpha: 0.22),
                                ),
                                const SizedBox(height: 10),
                                Text(
                                  _neteaseSongId == null
                                      ? '未在网易云匹配到这首歌的评论区'
                                      : (_tab == 0 ? '暂无精彩热评，切到最新评论看看吧' : '这首歌还没有评论'),
                                  textAlign: TextAlign.center,
                                  style: TextStyle(color: Colors.white.withValues(alpha: 0.52), fontSize: 13),
                                ),
                              ],
                            ),
                          ),
                        )
                      : NotificationListener<ScrollNotification>(
                          onNotification: (n) {
                            if (n.metrics.pixels >= n.metrics.maxScrollExtent - 260) {
                              _loadMore();
                            }
                            return false;
                          },
                          child: ListView.builder(
                            controller: widget.scrollController,
                            physics: const BouncingScrollPhysics(),
                            padding: EdgeInsets.fromLTRB(
                              widget.showTrackHeader ? 16 : 2,
                              10,
                              widget.showTrackHeader ? 16 : 2,
                              28,
                            ),
                            itemCount: activeList.length + 1,
                            itemBuilder: (context, idx) {
                              if (idx == activeList.length) {
                                if (_loadingMore) {
                                  return const Padding(
                                    padding: EdgeInsets.symmetric(vertical: 18),
                                    child: Center(
                                      child: SizedBox(
                                        width: 20,
                                        height: 20,
                                        child: CircularProgressIndicator(strokeWidth: 2),
                                      ),
                                    ),
                                  );
                                }
                                if (hasMore) {
                                  return Padding(
                                    padding: const EdgeInsets.symmetric(vertical: 12),
                                    child: Center(
                                      child: GlassButton(
                                        icon: Icons.expand_more_rounded,
                                        label: '加载更多评论',
                                        size: GlassButtonSize.sm,
                                        style: GlassSurfaceStyle.hybrid,
                                        onTap: _loadMore,
                                      ),
                                    ),
                                  );
                                }
                                return Padding(
                                  padding: const EdgeInsets.symmetric(vertical: 16),
                                  child: Center(
                                    child: Text(
                                      '— 已展示全部已加载评论 —',
                                      style: TextStyle(color: Colors.white.withValues(alpha: 0.30), fontSize: 11.5),
                                    ),
                                  ),
                                );
                              }
                              return _CommentCard(
                                comment: activeList[idx],
                                accent: widget.accentColor,
                                lowPower: widget.config.lowPowerMode,
                              );
                            },
                          ),
                        ),
        ),
      ],
    );
  }

  Widget _buildSkeletonList() {
    return ListView.builder(
      physics: const NeverScrollableScrollPhysics(),
      padding: EdgeInsets.fromLTRB(widget.showTrackHeader ? 16 : 2, 12, widget.showTrackHeader ? 16 : 2, 24),
      itemCount: 5,
      itemBuilder: (_, _) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(18),
            color: Colors.white.withValues(alpha: 0.045),
          ),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 34,
                height: 34,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: Colors.white.withValues(alpha: 0.08),
                ),
              ),
              const SizedBox(width: 11),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      width: 110,
                      height: 11,
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(6),
                        color: Colors.white.withValues(alpha: 0.09),
                      ),
                    ),
                    const SizedBox(height: 10),
                    Container(
                      width: double.infinity,
                      height: 12,
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(6),
                        color: Colors.white.withValues(alpha: 0.06),
                      ),
                    ),
                    const SizedBox(height: 7),
                    Container(
                      width: 210,
                      height: 12,
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(6),
                        color: Colors.white.withValues(alpha: 0.05),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _CommentCard extends StatelessWidget {
  const _CommentCard({
    required this.comment,
    required this.accent,
    required this.lowPower,
  });

  final SongComment comment;
  final Color accent;
  final bool lowPower;

  @override
  Widget build(BuildContext context) {
    final isMobile = !kIsWeb && (Platform.isAndroid || Platform.isIOS);
    final metaParts = <String>[
      if (comment.timeStr.isNotEmpty) comment.timeStr,
      if (comment.ipLocation != null && comment.ipLocation!.isNotEmpty) 'IP ${comment.ipLocation}',
    ];

    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: RepaintBoundary(
        child: GestureDetector(
          onLongPress: () {
            Clipboard.setData(ClipboardData(text: comment.content));
            HapticFeedback.lightImpact();
            showLiquidGlassToast(
              context,
              '已复制该条评论内容',
              icon: Icons.copy_rounded,
              accent: accent,
            );
          },
          child: LiquidGlassSurface(
            borderRadius: BorderRadius.circular(18),
            blur: 18,
            tint: const Color(0xFF171928),
            opacity: 0.34,
            borderOpacity: 0.16,
            enableBlur: !isMobile,
            showShadow: false,
            lowPower: lowPower,
            padding: const EdgeInsets.fromLTRB(14, 13, 14, 13),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                _CommentAvatar(url: comment.userAvatar, name: comment.userName),
                const SizedBox(width: 11),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      // 顶行：昵称 + 热评标签 + 右侧绝对右对齐赞数
                      Row(
                        children: [
                          Expanded(
                            child: Row(
                              children: [
                                Flexible(
                                  child: Text(
                                    comment.userName,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      color: Colors.white.withValues(alpha: 0.86),
                                      fontSize: 13,
                                      fontWeight: FontWeight.w700,
                                    ),
                                  ),
                                ),
                                if (comment.isHot) ...[
                                  const SizedBox(width: 6),
                                  const GlassBadge(
                                    label: '热评',
                                    color: Color(0xFFE63946),
                                    textColor: Color(0xFFFF8FA3),
                                    compact: true,
                                  ),
                                ],
                              ],
                            ),
                          ),
                          const SizedBox(width: 8),
                          Icon(
                            Icons.thumb_up_alt_outlined,
                            size: 12.5,
                            color: comment.likedCount >= 1000
                                ? accent.withValues(alpha: 0.9)
                                : Colors.white.withValues(alpha: 0.42),
                          ),
                          const SizedBox(width: 4),
                          Text(
                            formatCompactCount(comment.likedCount),
                            style: TextStyle(
                              color: comment.likedCount >= 1000
                                  ? Colors.white.withValues(alpha: 0.84)
                                  : Colors.white.withValues(alpha: 0.45),
                              fontSize: 11.2,
                              fontWeight: FontWeight.w600,
                              fontFeatures: const [FontFeature.tabularFigures()],
                            ),
                          ),
                        ],
                      ),
                      if (metaParts.isNotEmpty) ...[
                        const SizedBox(height: 2),
                        Text(
                          metaParts.join(' · '),
                          style: TextStyle(color: Colors.white.withValues(alpha: 0.36), fontSize: 10.8),
                        ),
                      ],
                      const SizedBox(height: 8),
                      // 评论正文
                      Text(
                        comment.content,
                        style: TextStyle(
                          color: Colors.white.withValues(alpha: 0.94),
                          fontSize: 13.8,
                          height: 1.52,
                          letterSpacing: 0.1,
                        ),
                      ),
                      // 被回复的楼层引用
                      if (comment.beReplied != null) ...[
                        const SizedBox(height: 9),
                        Container(
                          width: double.infinity,
                          padding: const EdgeInsets.fromLTRB(10, 7, 10, 7),
                          decoration: BoxDecoration(
                            borderRadius: BorderRadius.circular(10),
                            color: Colors.white.withValues(alpha: 0.055),
                            border: Border(
                              left: BorderSide(color: accent.withValues(alpha: 0.65), width: 2.2),
                            ),
                          ),
                          child: Text(
                            '@${comment.beReplied!.userName}：${comment.beReplied!.content}',
                            style: TextStyle(
                              color: Colors.white.withValues(alpha: 0.62),
                              fontSize: 12.2,
                              height: 1.4,
                            ),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _CommentAvatar extends StatelessWidget {
  const _CommentAvatar({required this.url, required this.name});

  final String? url;
  final String name;

  @override
  Widget build(BuildContext context) {
    final initial = name.trim().isNotEmpty ? name.trim().substring(0, 1) : '云';
    final fallback = Container(
      width: 34,
      height: 34,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: Colors.white.withValues(alpha: 0.10),
      ),
      alignment: Alignment.center,
      child: Text(
        initial,
        style: const TextStyle(color: Colors.white70, fontSize: 13, fontWeight: FontWeight.w700),
      ),
    );

    if (url == null || url!.isEmpty) return fallback;

    return ClipOval(
      child: SizedBox(
        width: 34,
        height: 34,
        child: Image.network(
          url!,
          width: 34,
          height: 34,
          fit: BoxFit.cover,
          cacheWidth: 96,
          frameBuilder: (context, child, frame, wasSynchronouslyLoaded) {
            if (wasSynchronouslyLoaded) return child;
            return Stack(
              fit: StackFit.expand,
              children: [
                if (frame == null) fallback,
                AnimatedOpacity(
                  opacity: frame == null ? 0.0 : 1.0,
                  duration: const Duration(milliseconds: 200),
                  child: child,
                ),
              ],
            );
          },
          errorBuilder: (_, _, _) => fallback,
        ),
      ),
    );
  }
}
