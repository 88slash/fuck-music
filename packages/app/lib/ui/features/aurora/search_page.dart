import 'package:dio/dio.dart';
import 'package:flutter/material.dart';

import '../../../data/repositories/app_config_repository.dart';
import '../../../data/repositories/download_repository.dart';
import '../../../data/repositories/history_repository.dart';
import '../../../data/repositories/library_repository.dart';
import '../../../data/repositories/player_controller.dart';
import '../../../domain/models/music_models.dart';
import '../../core/comments_sheet.dart';
import '../../core/history_sheet.dart';
import '../../core/liquid_glass.dart';
import '../../core/liquid_glass_kit.dart';
import '../../core/motion_physics.dart';
import '../../core/track_artwork.dart';
import 'library_page.dart';

/// 发现与多平台聚合搜索页：
/// - 顶部整合液态玻璃搜索框 + 下拉式音乐平台选择器；
/// - 首页直接从线上实时拉取真实热门歌单推荐（1:1 封面卡片，移动端严格 2 列，桌面端响应式多列）；
/// - 支持一键返回推荐流、点击歌单预览抽屉（独立两行排版不挤压标题）试听或导入。
class SearchPage extends StatefulWidget {
  const SearchPage({
    super.key,
    required this.config,
    required this.player,
    required this.library,
    required this.downloads,
    this.history,
    this.focusNode,
  });

  final AppConfigRepository config;
  final PlayerController player;
  final LibraryRepository library;
  final DownloadRepository downloads;
  final HistoryRepository? history;
  final FocusNode? focusNode;

  @override
  State<SearchPage> createState() => SearchPageState();
}

class SearchPageState extends State<SearchPage> {
  final TextEditingController _keywordCtrl = TextEditingController();
  CancelToken? _searchCancel;
  CancelToken? _discoverCancel;

  String _platform = 'netease';
  String _searchType = 'track';
  bool _loading = false;
  bool _openingCollection = false;
  String? _error;
  SearchResultData? _result;

  // 真实推荐歌单状态（带内存缓存，切页瞬时复用）
  static final Map<String, List<CollectionSummary>> _discoverCache = {};
  int _categoryIndex = 0;
  int _discoverPage = 1;
  bool _discoverLoading = false;
  String? _discoverError;
  List<CollectionSummary> _recommendedPlaylists = const [];

  static const _typeLabels = <String, String>{
    'track': '单曲',
    'playlist': '歌单',
    'album': '专辑',
    'artist': '歌手',
  };

  static const _discoverCategories = [
    (label: '热门', keyword: '热歌'),
    (label: '华语', keyword: '华语经典'),
    (label: '摇滚', keyword: '摇滚'),
    (label: '粤语', keyword: '粤语'),
    (label: 'R&B', keyword: 'R&B'),
    (label: '欧美', keyword: '欧美'),
    (label: '纯音', keyword: '纯音乐 钢琴'),
    (label: 'Live', keyword: 'Live 现场'),
  ];

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && widget.config.authenticated) {
        _loadDiscoverPlaylists();
      }
    });
  }

  @override
  void dispose() {
    _searchCancel?.cancel();
    _discoverCancel?.cancel();
    _keywordCtrl.dispose();
    super.dispose();
  }

  /// 供 Android 返回键与再次点击「发现」标签调用：若当前处于搜索结果态则退回推荐流
  bool clearSearchIfActive() {
    if (_result == null && _error == null && _keywordCtrl.text.isEmpty) {
      return false;
    }
    _searchCancel?.cancel();
    FocusManager.instance.primaryFocus?.unfocus();
    _keywordCtrl.clear();
    setState(() {
      _result = null;
      _error = null;
      _loading = false;
    });
    return true;
  }

  static const _discoverSupportedPlatforms = {'netease', 'qq', 'kuwo'};

  String get _effectiveDiscoverPlatform {
    if (_discoverSupportedPlatforms.contains(_platform)) {
      return _platform;
    }
    return 'netease';
  }

  Future<void> _loadDiscoverPlaylists({bool forceRefresh = false}) async {
    final cat = _discoverCategories[_categoryIndex];
    final plat = _effectiveDiscoverPlatform;
    final cacheKey = '$plat:${cat.keyword}:$_discoverPage';

    if (!forceRefresh && _discoverCache.containsKey(cacheKey)) {
      setState(() {
        _recommendedPlaylists = _discoverCache[cacheKey]!;
        _discoverLoading = false;
        _discoverError = null;
      });
      return;
    }

    _discoverCancel?.cancel();
    _discoverCancel = CancelToken();

    setState(() {
      _discoverLoading = true;
      _discoverError = null;
    });

    try {
      var res = await widget.config.api.search(
        keyword: cat.keyword,
        platform: plat,
        type: 'playlist',
        page: _discoverPage,
        pageSize: 12,
        cancelToken: _discoverCancel,
      );
      if (res.collections.isEmpty && plat != 'netease') {
        res = await widget.config.api.search(
          keyword: cat.keyword,
          platform: 'netease',
          type: 'playlist',
          page: _discoverPage,
          pageSize: 12,
          cancelToken: _discoverCancel,
        );
      }
      if (!mounted) return;
      final list = res.collections;
      if (list.isNotEmpty) {
        _discoverCache[cacheKey] = list;
      }
      setState(() {
        _recommendedPlaylists = list;
        _discoverLoading = false;
      });
    } catch (e) {
      if (!mounted) return;
      if (e.toString().contains('取消')) return;
      setState(() {
        _discoverLoading = false;
        _discoverError = '推荐歌单加载失败，请检查网络连接';
      });
    }
  }

  Future<void> _runSearch([String? overrideKeyword]) async {
    final kw = (overrideKeyword ?? _keywordCtrl.text).trim();
    if (kw.isEmpty) return;
    if (overrideKeyword != null) _keywordCtrl.text = kw;
    FocusManager.instance.primaryFocus?.unfocus();

    _searchCancel?.cancel();
    _searchCancel = CancelToken();

    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final res = await widget.config.api.search(
        keyword: kw,
        platform: _platform,
        type: _searchType,
        cancelToken: _searchCancel,
      );
      if (!mounted) return;
      setState(() => _result = res);
    } catch (e) {
      if (!mounted) return;
      if (e.toString().contains('取消')) return;
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _openCollection(CollectionSummary item) async {
    if (_openingCollection) return;
    _openingCollection = true;
    showGlassToast(
      context,
      '正在拉取「${item.name}」曲目…',
      icon: Icons.cloud_download_rounded,
      accent: _accent,
      duration: const Duration(seconds: 2),
    );
    try {
      final pl = await widget.config.api.importByRef(
        platform: item.platform,
        type: item.type,
        id: item.id,
      );
      if (!mounted) return;
      await showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        backgroundColor: Colors.transparent,
        builder: (ctx) => _CollectionSheet(
          playlist: pl,
          config: widget.config,
          player: widget.player,
          library: widget.library,
          downloads: widget.downloads,
          lowPower: widget.config.lowPowerMode,
        ),
      );
    } catch (e) {
      if (!mounted) return;
      showGlassToast(
        context,
        '拉取失败：$e',
        icon: Icons.error_outline_rounded,
        accent: const Color(0xFFFF6B81),
      );
    } finally {
      _openingCollection = false;
    }
  }

  Future<void> _inspectTrack(Track track) async {
    showDialog<void>(
      context: context,
      builder: (ctx) => _InspectTrackDialog(track: track, config: widget.config),
    );
  }

  Future<void> _pickAddToPlaylist(Track track) async {
    final playlists = widget.library.playlists;
    final selectedKey = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: Colors.transparent,
      barrierColor: Colors.black.withValues(alpha: 0.50),
      builder: (ctx) => LiquidGlassSurface(
        borderRadius: const BorderRadius.vertical(top: Radius.circular(28)),
        style: GlassSurfaceStyle.hybrid,
        blur: 30,
        opacity: 0.84,
        borderOpacity: 0.30,
        lowPower: widget.config.effectiveLowPower,
        child: SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(18, 12, 18, 18),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Center(
                  child: Container(
                    width: 38,
                    height: 4,
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(2),
                      color: Colors.white.withValues(alpha: 0.28),
                    ),
                  ),
                ),
                const SizedBox(height: 14),
                Text(
                  '将《${track.title}》加入歌单',
                  style: const TextStyle(color: Colors.white, fontSize: 16, fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 12),
                ConstrainedBox(
                  constraints: const BoxConstraints(maxHeight: 320),
                  child: ListView.builder(
                    shrinkWrap: true,
                    itemCount: playlists.length + 1,
                    itemBuilder: (_, i) {
                      if (i == 0) {
                        return ListTile(
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                          leading: Icon(Icons.add_rounded, color: _accent),
                          title: const Text('新建歌单并加入', style: TextStyle(color: Colors.white)),
                          onTap: () => Navigator.pop(ctx, '__new__'),
                        );
                      }
                      final p = playlists[i - 1];
                      return ListTile(
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                        leading: TrackArtwork(url: p.effectiveCover, size: 40, borderRadius: 8),
                        title: Text(p.name, style: const TextStyle(color: Colors.white)),
                        subtitle: Text(
                          '${p.tracks.length} 首',
                          style: TextStyle(color: Colors.white.withValues(alpha: 0.48), fontSize: 12),
                        ),
                        onTap: () => Navigator.pop(ctx, p.localKey),
                      );
                    },
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );

    if (selectedKey == null || !mounted) return;
    if (selectedKey == '__new__') {
      final created = await widget.library.createPlaylist('我的歌单', tracks: [track]);
      if (mounted) {
        showGlassToast(
          context,
          '已新建「${created.name}」并加入歌曲',
          icon: Icons.playlist_add_check_rounded,
          accent: _accent,
        );
      }
    } else {
      final added = await widget.library.addTracks(selectedKey, [track]);
      if (mounted) {
        showGlassToast(
          context,
          added > 0 ? '已加入歌单' : '歌曲已在该歌单中',
          icon: added > 0 ? Icons.playlist_add_check_rounded : Icons.info_outline_rounded,
          accent: _accent,
        );
      }
    }
  }

  double _listBottomPadding(BuildContext context, bool wide) {
    final bottomPad = MediaQuery.paddingOf(context).bottom;
    final hasTrack = widget.player.currentTrack != null;
    return wide ? 124.0 : (bottomPad + (hasTrack ? 156.0 : 96.0));
  }

  Color get _accent => widget.config.resolvePalette(widget.player.palette).accent;

  @override
  Widget build(BuildContext context) {
    final platforms = widget.config.platforms.where((p) => p.canSearch).toList();
    final activePlatform = platforms.firstWhere(
      (p) => p.id == _platform,
      orElse: () => platforms.first,
    );
    final allowedTypes = activePlatform.searchTypes;
    if (!allowedTypes.contains(_searchType) && allowedTypes.isNotEmpty) {
      _searchType = allowedTypes.first;
    }

    return LayoutBuilder(
      builder: (context, constraints) {
        final wide = constraints.maxWidth >= 680;
        final hPad = wide ? 34.0 : 16.0;

        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: EdgeInsets.fromLTRB(hPad, wide ? 24 : 6, hPad, wide ? 10 : 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (wide)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 14),
                      child: Row(
                        children: [
                          const Text(
                            '发现音乐',
                            style: TextStyle(
                              color: Colors.white,
                              fontSize: 30,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -0.8,
                            ),
                          ),
                          const Spacer(),
                          GlassButton(
                            icon: Icons.link_rounded,
                            label: '链接导入歌单',
                            size: GlassButtonSize.sm,
                            style: GlassSurfaceStyle.hybrid,
                            onTap: () => showImportPlaylistDialog(
                              context,
                              config: widget.config,
                              library: widget.library,
                            ),
                          ),
                        ],
                      ),
                    ),

                  // 旗舰一体式液态玻璃搜索胶囊（带平台液态水滴芽生快切）
                  GlassSearchBar(
                    controller: _keywordCtrl,
                    focusNode: widget.focusNode,
                    selectedPlatformId: _platform,
                    accent: _accent,
                    wide: wide,
                    lowPower: widget.config.effectiveLowPower,
                    platforms: platforms
                        .map(
                          (p) => GlassSearchPlatformItem(
                            id: p.id,
                            name: p.name,
                            shortLabel: p.short,
                            color: _parseHex(p.colorHex),
                            audioLabel: p.audioSupport == 'builtin' ? '直连' : '补源',
                          ),
                        )
                        .toList(growable: false),
                    onPlatformChanged: (id) {
                      setState(() {
                        _platform = id;
                        _discoverPage = 1;
                      });
                      if (_keywordCtrl.text.trim().isNotEmpty) {
                        _runSearch();
                      } else {
                        _loadDiscoverPlaylists();
                      }
                    },
                    onSubmit: _runSearch,
                    onClear: clearSearchIfActive,
                  ),

                  // 搜索结果态：左侧一键返回推荐 + 液态玻璃滑动透镜类型切换 + 右侧音源策略徽章
                  if (_result != null) ...[
                    const SizedBox(height: 10),
                    Row(
                      children: [
                        GlassButton(
                          icon: Icons.arrow_back_ios_new_rounded,
                          label: '推荐',
                          size: GlassButtonSize.sm,
                          style: GlassSurfaceStyle.hybrid,
                          onTap: clearSearchIfActive,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: SingleChildScrollView(
                            scrollDirection: Axis.horizontal,
                            child: GlassTabs<String>(
                              value: _searchType,
                              accent: _accent,
                              height: 32,
                              onChanged: (t) {
                                setState(() => _searchType = t);
                                if (_keywordCtrl.text.trim().isNotEmpty) _runSearch();
                              },
                              options: [
                                for (final t in allowedTypes)
                                  GlassTabOption(value: t, label: _typeLabels[t] ?? t),
                              ],
                            ),
                          ),
                        ),
                        if (wide) ...[
                          const SizedBox(width: 8),
                          GlassBadge(
                            label: activePlatform.audioSupport == 'builtin' ? '免登直连' : '跨平台补源',
                            color: activePlatform.audioSupport == 'builtin'
                                ? const Color(0xFF4ADE80)
                                : null,
                            compact: true,
                          ),
                        ],
                      ],
                    ),
                  ],
                ],
              ),
            ),
            Expanded(child: _buildBody(context, wide, hPad)),
          ],
        );
      },
    );
  }

  Widget _buildBody(BuildContext context, bool wide, double hPad) {
    final bottomPad = _listBottomPadding(context, wide);

    if (_loading) {
      return const Center(child: CircularProgressIndicator(strokeWidth: 2.2));
    }
    if (_error != null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 360),
            child: GlassCard(
              padding: const EdgeInsets.fromLTRB(24, 26, 24, 22),
              lowPower: widget.config.effectiveLowPower,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.cloud_off_rounded, size: 38, color: Colors.white38),
                  const SizedBox(height: 10),
                  Text(_error!, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white70)),
                  const SizedBox(height: 16),
                  GlassButton(
                    icon: Icons.refresh_rounded,
                    label: '重试',
                    size: GlassButtonSize.md,
                    style: GlassSurfaceStyle.hybrid,
                    onTap: _runSearch,
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    }

    final res = _result;
    if (res == null) {
      return _buildDiscoverFeed(context, wide, hPad, bottomPad);
    }

    if (res.type == 'track') {
      if (res.tracks.isEmpty) {
        return const Center(child: Text('没有搜到相关歌曲', style: TextStyle(color: Colors.white54)));
      }
      return ListenableBuilder(
        listenable: Listenable.merge([widget.player, widget.downloads, widget.library]),
        builder: (context, _) {
          return ListView.builder(
            physics: const BouncingScrollPhysics(),
            padding: EdgeInsets.fromLTRB(wide ? 30 : 12, 4, wide ? 30 : 12, bottomPad),
            itemExtent: wide ? 62 : 64,
            itemCount: res.tracks.length,
            itemBuilder: (_, idx) {
              final track = res.tracks[idx];
              final isCurrent = widget.player.currentTrack?.key == track.key;
              final dlTask = widget.downloads.activeTaskFor(track.key);
              return StudioTrackRow(
                index: idx + 1,
                track: track,
                tableMode: wide,
                isCurrent: isCurrent,
                isPlaying: isCurrent && widget.player.isPlaying,
                downloaded: widget.downloads.isDownloaded(track.key),
                downloadProgress: dlTask?.progress,
                liked: widget.library.isFavorite(track),
                accentColor: _accent,
                onTap: () => widget.player.playTrack(track, newQueue: res.tracks),
                onToggleLike: () => widget.library.toggleFavorite(track),
                onDownload: () {
                  widget.downloads.enqueueTracks([track]);
                  showGlassToast(
                    context,
                    '已加入下载队列：《${track.title}》',
                    icon: Icons.download_rounded,
                    accent: _accent,
                    duration: const Duration(seconds: 2),
                  );
                },
                onPlayNext: () {
                  widget.player.playNext(track);
                  showGlassToast(
                    context,
                    '已设为下一首播放：《${track.title}》',
                    icon: Icons.playlist_play_rounded,
                    accent: _accent,
                  );
                },
                onAddToPlaylist: () => _pickAddToPlaylist(track),
                onInspect: () => _inspectTrack(track),
                onShowComments: () => showSongCommentsSheet(
                  context,
                  track: track,
                  config: widget.config,
                  accentColor: _accent,
                ),
              );
            },
          );
        },
      );
    }

    if (res.collections.isEmpty) {
      return const Center(child: Text('没有搜到相关集合', style: TextStyle(color: Colors.white54)));
    }

    return GridView.builder(
      physics: const BouncingScrollPhysics(),
      padding: EdgeInsets.fromLTRB(hPad, 8, hPad, bottomPad),
      gridDelegate: wide
          ? const SliverGridDelegateWithMaxCrossAxisExtent(
              maxCrossAxisExtent: 205,
              childAspectRatio: 0.68,
              mainAxisSpacing: 16,
              crossAxisSpacing: 16,
            )
          : const SliverGridDelegateWithFixedCrossAxisCount(
              crossAxisCount: 2,
              childAspectRatio: 0.67,
              mainAxisSpacing: 16,
              crossAxisSpacing: 14,
            ),
      itemCount: res.collections.length,
      itemBuilder: (_, idx) => _buildPlaylistCard(res.collections[idx]),
    );
  }

  /// 极简真实在线推荐歌单流（单行流派标签 + 换一批按钮 + 1:1 高清封面网格）
  Widget _buildDiscoverFeed(BuildContext context, bool wide, double hPad, double bottomPad) {
    final accent = _accent;
    final gridDelegate = wide
        ? const SliverGridDelegateWithMaxCrossAxisExtent(
            maxCrossAxisExtent: 210,
            childAspectRatio: 0.68,
            mainAxisSpacing: 16,
            crossAxisSpacing: 16,
          )
        : const SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: 2,
            childAspectRatio: 0.67,
            mainAxisSpacing: 16,
            crossAxisSpacing: 14,
          );

    // 使用 CustomScrollView + SliverGrid 真正懒加载网格封面，彻底消除 shrinkWrap 一次性构建全部卡片的卡顿
    return CustomScrollView(
      physics: const BouncingScrollPhysics(),
      slivers: [
        // 「最近听过」横向快切栏（有播放历史时自然浮现，一点续播，零跳转门槛）
        if (widget.history != null)
          SliverToBoxAdapter(
            child: ListenableBuilder(
              listenable: widget.history!,
              builder: (context, _) {
                final recent = widget.history!.entries;
                if (recent.isEmpty) return const SizedBox.shrink();
                final preview = recent.take(10).toList(growable: false);
                final allRecentTracks = recent.map((e) => e.track).toList(growable: false);

                return Padding(
                  padding: EdgeInsets.fromLTRB(hPad, 0, hPad, 14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Icon(Icons.history_rounded, size: 15, color: accent),
                          const SizedBox(width: 6),
                          const Text(
                            '最近听过',
                            style: TextStyle(
                              color: Colors.white,
                              fontSize: 13.5,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -0.2,
                            ),
                          ),
                          const Spacer(),
                          TactilePress(
                            onTap: () => showPlayHistorySheet(
                              context,
                              history: widget.history!,
                              config: widget.config,
                              player: widget.player,
                              library: widget.library,
                              downloads: widget.downloads,
                            ),
                            child: Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Text(
                                    '全部 ${recent.length} 首',
                                    style: TextStyle(
                                      color: Colors.white.withValues(alpha: 0.56),
                                      fontSize: 11.5,
                                      fontWeight: FontWeight.w600,
                                    ),
                                  ),
                                  Icon(
                                    Icons.chevron_right_rounded,
                                    size: 15,
                                    color: Colors.white.withValues(alpha: 0.45),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      SizedBox(
                        height: 58,
                        child: ListView.separated(
                          scrollDirection: Axis.horizontal,
                          physics: const BouncingScrollPhysics(),
                          itemCount: preview.length,
                          separatorBuilder: (_, _) => const SizedBox(width: 9),
                          itemBuilder: (_, idx) {
                            final item = preview[idx];
                            final t = item.track;
                            final isCurrent = widget.player.currentTrack?.key == t.key;
                            return TactilePress(
                              pressedScale: 0.96,
                              onTap: () => widget.player.playTrack(t, newQueue: allRecentTracks),
                              child: SizedBox(
                                width: 180,
                                child: LiquidGlassSurface(
                                  borderRadius: BorderRadius.circular(15),
                                  style: isCurrent ? GlassSurfaceStyle.tinted : GlassSurfaceStyle.hybrid,
                                  tint: isCurrent ? accent : const Color(0xFF141826),
                                  opacity: isCurrent ? 0.22 : 0.24,
                                  borderOpacity: isCurrent ? 0.44 : 0.24,
                                  blur: 0,
                                  showShadow: false,
                                  lowPower: widget.config.effectiveLowPower,
                                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                                  child: Row(
                                    children: [
                                      TrackArtwork(url: t.cover, size: 42, borderRadius: 9),
                                      const SizedBox(width: 9),
                                      Expanded(
                                        child: Column(
                                          mainAxisAlignment: MainAxisAlignment.center,
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Text(
                                              t.title,
                                              maxLines: 1,
                                              overflow: TextOverflow.ellipsis,
                                              style: TextStyle(
                                                color: isCurrent ? accent : Colors.white,
                                                fontSize: 12.4,
                                                fontWeight: FontWeight.w700,
                                              ),
                                            ),
                                            const SizedBox(height: 2),
                                            Text(
                                              '${t.artistText} · ${formatRelativeTime(item.playedAt)}',
                                              maxLines: 1,
                                              overflow: TextOverflow.ellipsis,
                                              style: TextStyle(
                                                color: Colors.white.withValues(alpha: 0.50),
                                                fontSize: 10.6,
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
                          },
                        ),
                      ),
                    ],
                  ),
                );
              },
            ),
          ),
        SliverPadding(
          padding: EdgeInsets.fromLTRB(hPad, 2, hPad, 14),
          sliver: SliverToBoxAdapter(
            child: SizedBox(
              height: 36,
              child: Row(
                children: [
                  Expanded(
                    child: ListView.separated(
                      scrollDirection: Axis.horizontal,
                      itemCount: _discoverCategories.length,
                      separatorBuilder: (_, _) => const SizedBox(width: 8),
                      itemBuilder: (_, idx) {
                        final active = idx == _categoryIndex;
                        return Center(
                          child: GlassOptionChip(
                            label: _discoverCategories[idx].label,
                            active: active,
                            accent: accent,
                            compact: true,
                            onTap: () {
                              if (_categoryIndex == idx) return;
                              setState(() {
                                _categoryIndex = idx;
                                _discoverPage = 1;
                              });
                              _loadDiscoverPlaylists();
                            },
                          ),
                        );
                      },
                    ),
                  ),
                  const SizedBox(width: 8),
                  GlassButton(
                    tooltip: '换一批推荐歌单',
                    icon: Icons.refresh_rounded,
                    size: GlassButtonSize.sm,
                    style: GlassSurfaceStyle.hybrid,
                    onTap: _discoverLoading
                        ? null
                        : () {
                            setState(() => _discoverPage = (_discoverPage % 4) + 1);
                            _loadDiscoverPlaylists();
                          },
                  ),
                ],
              ),
            ),
          ),
        ),
        if (_discoverLoading)
          SliverPadding(
            padding: EdgeInsets.fromLTRB(hPad, 0, hPad, bottomPad),
            sliver: SliverGrid.builder(
              gridDelegate: gridDelegate,
              itemCount: 8,
              itemBuilder: (_, _) => Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  AspectRatio(
                    aspectRatio: 1,
                    child: Container(
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(15),
                        color: Colors.white.withValues(alpha: 0.05),
                      ),
                    ),
                  ),
                  const SizedBox(height: 9),
                  Container(
                    height: 12,
                    width: 110,
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(6),
                      color: Colors.white.withValues(alpha: 0.06),
                    ),
                  ),
                ],
              ),
            ),
          )
        else if (_discoverError != null)
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 42),
              child: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(Icons.wifi_off_rounded, size: 32, color: Colors.white30),
                    const SizedBox(height: 8),
                    Text(_discoverError!, style: const TextStyle(color: Colors.white54, fontSize: 13)),
                    const SizedBox(height: 14),
                    GlassButton(
                      icon: Icons.refresh_rounded,
                      label: '重新加载',
                      size: GlassButtonSize.md,
                      style: GlassSurfaceStyle.hybrid,
                      onTap: () => _loadDiscoverPlaylists(forceRefresh: true),
                    ),
                  ],
                ),
              ),
            ),
          )
        else if (_recommendedPlaylists.isEmpty)
          const SliverToBoxAdapter(
            child: Padding(
              padding: EdgeInsets.symmetric(vertical: 48),
              child: Center(
                child: Text('暂无推荐歌单，请尝试切换分类或搜索', style: TextStyle(color: Colors.white54)),
              ),
            ),
          )
        else
          SliverPadding(
            padding: EdgeInsets.fromLTRB(hPad, 0, hPad, bottomPad),
            sliver: SliverGrid.builder(
              gridDelegate: gridDelegate,
              itemCount: _recommendedPlaylists.length,
              itemBuilder: (_, idx) => _buildPlaylistCard(_recommendedPlaylists[idx]),
            ),
          ),
      ],
    );
  }

  Widget _buildPlaylistCard(CollectionSummary item) {
    return RepaintBoundary(
      child: TactilePress(
        onTap: () => _openCollection(item),
        pressedScale: 0.96,
        child: LiquidGlassSurface(
          borderRadius: BorderRadius.circular(18),
          style: GlassSurfaceStyle.hybrid,
          tint: const Color(0xFF141828),
          opacity: 0.22,
          borderOpacity: 0.22,
          blur: 0,
          showShadow: false,
          lowPower: widget.config.effectiveLowPower,
          padding: const EdgeInsets.all(7),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              AspectRatio(
                aspectRatio: 1,
                child: LayoutBuilder(
                  builder: (_, c) => Stack(
                    fit: StackFit.expand,
                    children: [
                      TrackArtwork(
                        url: item.cover,
                        size: c.maxWidth,
                        borderRadius: 13,
                        highRes: false,
                      ),
                      if (item.trackCount != null && item.trackCount! > 0)
                        Positioned(
                          top: 6,
                          right: 6,
                          child: GlassBadge(
                            label: '${item.trackCount}首',
                            compact: true,
                          ),
                        ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 7),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 2),
                child: Text(
                  item.name,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: Colors.white,
                    fontSize: 12.6,
                    height: 1.22,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
              if (item.subtitle != null && item.subtitle!.isNotEmpty) ...[
                const SizedBox(height: 2),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 2),
                  child: Text(
                    item.subtitle!,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: Colors.white.withValues(alpha: 0.46), fontSize: 10.8),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Color _parseHex(String hex) {
    final cleaned = hex.replaceFirst('#', '');
    final val = int.tryParse(cleaned.length == 6 ? 'FF$cleaned' : cleaned, radix: 16);
    return Color(val ?? 0xFFFA2D48);
  }
}

/// 推荐歌单预览抽屉（封面+完整标题独占首行，全宽等比按钮栏置于次行，移动端与桌面端均优雅从容）
class _CollectionSheet extends StatelessWidget {
  const _CollectionSheet({
    required this.playlist,
    required this.config,
    required this.player,
    required this.library,
    required this.downloads,
    required this.lowPower,
  });

  final PlaylistRecord playlist;
  final AppConfigRepository config;
  final PlayerController player;
  final LibraryRepository library;
  final DownloadRepository downloads;
  final bool lowPower;

  @override
  Widget build(BuildContext context) {
    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.78,
      maxChildSize: 0.92,
      minChildSize: 0.45,
      builder: (_, scrollCtrl) => LiquidGlassSurface(
        borderRadius: const BorderRadius.vertical(top: Radius.circular(26)),
        blur: 32,
        tint: const Color(0xFF121420),
        opacity: 0.78,
        borderOpacity: 0.22,
        lowPower: lowPower,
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
              Padding(
                padding: const EdgeInsets.fromLTRB(18, 14, 14, 14),
                child: Column(
                  children: [
                    // 首行：高清封面 + 完整标题/平台信息 + 关闭按钮
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        TrackArtwork(
                          url: playlist.effectiveCover,
                          size: 68,
                          borderRadius: 14,
                          highRes: true,
                        ),
                        const SizedBox(width: 14),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                playlist.name,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  color: Colors.white,
                                  fontSize: 17,
                                  fontWeight: FontWeight.w800,
                                  height: 1.2,
                                ),
                              ),
                              const SizedBox(height: 5),
                              Text(
                                '${playlist.tracks.length} 首曲目 · ${playlist.platform.toUpperCase()}',
                                style: const TextStyle(color: Colors.white54, fontSize: 12),
                              ),
                            ],
                          ),
                        ),
                        IconButton(
                          tooltip: '关闭',
                          icon: const Icon(Icons.close_rounded, color: Colors.white54, size: 20),
                          onPressed: () => Navigator.pop(context),
                        ),
                      ],
                    ),
                    const SizedBox(height: 14),
                    // 次行：全宽液态玻璃主操作栏（左侧播放全部 + 右侧水滴融合 GlassActionButton 导入歌单）
                    Row(
                      children: [
                        if (playlist.tracks.isNotEmpty) ...[
                          Expanded(
                            child: GlassButton(
                              icon: Icons.play_arrow_rounded,
                              label: '播放全部',
                              style: GlassSurfaceStyle.tinted,
                              tintColor: Colors.white,
                              foregroundColor: const Color(0xFF0B0C12),
                              size: GlassButtonSize.md,
                              fullWidth: true,
                              onTap: () {
                                player.playTrack(playlist.tracks.first, newQueue: playlist.tracks);
                                Navigator.pop(context);
                              },
                            ),
                          ),
                          const SizedBox(width: 10),
                        ],
                        Expanded(
                          child: GlassActionButton(
                            label: '导入到歌单',
                            pendingLabel: '导入中…',
                            successLabel: '已导入',
                            icon: Icons.library_add_rounded,
                            size: GlassActionSize.md,
                            style: GlassSurfaceStyle.hybrid,
                            fullWidth: true,
                            resetAfter: null,
                            onAction: () async {
                              await library.saveImportedPlaylist(playlist);
                              if (context.mounted) {
                                showGlassToast(
                                  context,
                                  '已导入歌单「${playlist.name}」',
                                  icon: Icons.library_add_check_rounded,
                                );
                              }
                            },
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              Divider(height: 1, color: Colors.white.withValues(alpha: 0.08)),
              Expanded(
                child: ListenableBuilder(
                  listenable: Listenable.merge([player, downloads, config]),
                  builder: (_, _) {
                    final sheetAccent = config.resolvePalette(player.palette).accent;
                    return ListView.builder(
                      controller: scrollCtrl,
                      padding: const EdgeInsets.symmetric(vertical: 6),
                      itemExtent: 58,
                      itemCount: playlist.tracks.length,
                      itemBuilder: (_, idx) {
                        final t = playlist.tracks[idx];
                        final isCurrent = player.currentTrack?.key == t.key;
                        final downloaded = downloads.isDownloaded(t.key);
                        return ListTile(
                          dense: true,
                          leading: TrackArtwork(url: t.cover, size: 42, borderRadius: 8),
                          title: Text(
                            t.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              color: isCurrent ? sheetAccent : Colors.white,
                              fontSize: 13.8,
                              fontWeight: isCurrent ? FontWeight.w700 : FontWeight.w600,
                            ),
                          ),
                          subtitle: Text(
                            t.artistText,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(color: Colors.white54, fontSize: 11.8),
                          ),
                          trailing: GlassButtonGroup(
                            height: 30,
                            children: [
                              GlassButtonGroupItem(
                                tooltip: '网易云热评',
                                icon: Icons.chat_bubble_outline_rounded,
                                onTap: () => showSongCommentsSheet(
                                  context,
                                  track: t,
                                  config: config,
                                  accentColor: sheetAccent,
                                ),
                              ),
                              const GlassButtonGroupSeparator(height: 12),
                              GlassButtonGroupItem(
                                tooltip: downloaded ? '已离线下载' : '下载到本机',
                                icon: downloaded ? Icons.download_done_rounded : Icons.download_rounded,
                                active: downloaded,
                                activeColor: const Color(0xFF4ADE80),
                                onTap: () {
                                  downloads.enqueueTracks([t], playlistName: playlist.name);
                                  showGlassToast(
                                    context,
                                    '已加入下载队列：《${t.title}》',
                                    icon: Icons.download_rounded,
                                    accent: sheetAccent,
                                  );
                                },
                              ),
                            ],
                          ),
                        onTap: () => player.playTrack(t, newQueue: playlist.tracks),
                      );
                    },
                  );
                  },
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _InspectTrackDialog extends StatefulWidget {
  const _InspectTrackDialog({required this.track, required this.config});

  final Track track;
  final AppConfigRepository config;

  @override
  State<_InspectTrackDialog> createState() => _InspectTrackDialogState();
}

class _InspectTrackDialogState extends State<_InspectTrackDialog> {
  bool _loading = true;
  bool _found = false;
  String? _summary;
  List<String> _trail = const [];
  String? _error;

  @override
  void initState() {
    super.initState();
    _run();
  }

  Future<void> _run() async {
    try {
      final res = await widget.config.api.previewResolve(
        widget.track,
        quality: widget.config.preferredQuality.code,
      );
      if (!mounted) return;
      setState(() {
        _found = res.found;
        _summary = res.summary;
        _trail = res.trail;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString();
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return GlassDialogFrame(
      maxWidth: 420,
      lowPower: widget.config.effectiveLowPower,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.radar_rounded, size: 19, color: Colors.white70),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  '音源诊断 · ${widget.track.title}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: Colors.white,
                    fontSize: 16,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 16),
          if (_loading)
            const Padding(
              padding: EdgeInsets.all(24),
              child: Center(child: CircularProgressIndicator(strokeWidth: 2)),
            )
          else if (_error != null)
            Text(_error!, style: const TextStyle(color: Color(0xFFFF6B81)))
          else
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 280),
              child: SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Icon(
                          _found ? Icons.check_circle_rounded : Icons.error_outline_rounded,
                          color: _found ? const Color(0xFF4ADE80) : const Color(0xFFFF6B81),
                          size: 19,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            _found ? (_summary ?? '解析成功') : '未找到可用完整音源',
                            style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    for (final step in _trail)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 5),
                        child: Text(
                          '• $step',
                          style: TextStyle(color: Colors.white.withValues(alpha: 0.72), fontSize: 12),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          const SizedBox(height: 18),
          Align(
            alignment: Alignment.centerRight,
            child: GlassButton(
              label: '关闭',
              size: GlassButtonSize.sm,
              onTap: () => Navigator.pop(context),
            ),
          ),
        ],
      ),
    );
  }
}
