import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:fuck_music/data/repositories/app_config_repository.dart';
import 'package:fuck_music/data/repositories/download_repository.dart';
import 'package:fuck_music/data/repositories/history_repository.dart';
import 'package:fuck_music/data/repositories/library_repository.dart';
import 'package:fuck_music/data/repositories/player_controller.dart';
import 'package:fuck_music/data/services/app_update_service.dart';
import 'package:fuck_music/domain/models/app_theme_mode.dart';
import 'package:fuck_music/domain/models/music_models.dart';
import 'package:fuck_music/ui/core/depth_lyrics_view.dart';
import 'package:fuck_music/ui/core/history_sheet.dart';
import 'package:fuck_music/ui/core/liquid_glass.dart';
import 'package:fuck_music/ui/core/liquid_glass_kit.dart';
import 'package:fuck_music/ui/core/liquid_glass_physics.dart';
import 'package:fuck_music/ui/core/lyric_style_sheet.dart';
import 'package:fuck_music/ui/core/motion_physics.dart';
import 'package:fuck_music/ui/core/track_artwork.dart';
import 'package:fuck_music/ui/core/vinyl_turntable.dart';
import 'package:fuck_music/ui/core/waveform_scrubber.dart';
import 'package:fuck_music/ui/features/aurora/aurora_shell.dart';
import 'package:fuck_music/ui/features/aurora/library_page.dart';
import 'package:fuck_music/ui/features/auth/auth_gate_screen.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('Lyrics & Models', () {
    test('parseLrcLyrics parses main lines and aligns translations', () {
      const lrc = '''
[00:01.20]Hello world
[00:05.50]Second line
''';
      const tlrc = '''
[00:01.25]你好世界
[00:05.50]第二行
''';

      final parsed = parseLrcLyrics(lrc: lrc, tlyrics: tlrc);
      expect(parsed.length, 2);
      expect(parsed[0].text, 'Hello world');
      expect(parsed[0].translation, '你好世界');
      expect(parsed[0].words.length, 2);
      expect(parsed[1].time, const Duration(milliseconds: 5500));
      expect(parsed[1].translation, '第二行');
    });

    test('parseLrcLyrics supports enhanced word timestamps and offset', () {
      const enhanced = '''
[offset:-200]
[00:02.00]<00:02.00>Take <00:02.60>my <00:03.10>hand
[00:06.00]再见昨天
''';
      final parsed = parseLrcLyrics(lrc: enhanced);
      expect(parsed.length, 2);
      expect(parsed[0].time, const Duration(milliseconds: 2200));
      expect(parsed[0].text, 'Take my hand');
      expect(parsed[0].words.length, 3);
      expect(parsed[0].words.first.startTime, const Duration(milliseconds: 2200));
      expect(parsed[1].words.length, 4);
    });

    test('PlaylistRecord effectiveCover falls back to latest track cover', () {
      const pl = PlaylistRecord(
        id: '1',
        platform: 'local',
        name: 'Test',
        localKey: 'local:1',
        savedAt: 1,
        updatedAt: 1,
        tracks: [
          Track(id: 'a', platform: 'netease', title: 'A', artists: ['X'], cover: 'https://img/1.jpg'),
          Track(id: 'b', platform: 'netease', title: 'B', artists: ['Y'], cover: 'https://img/2.jpg'),
        ],
      );
      expect(pl.effectiveCover, 'https://img/2.jpg');
    });

    test('formatDuration and formatBytes format accurately', () {
      expect(formatDuration(const Duration(minutes: 3, seconds: 7)), '03:07');
      expect(formatBytes(1536), '1.5 KB');
      expect(formatBytes(5 * 1024 * 1024), '5.0 MB');
    });

    test('SongCommentsPage parses Netease hot/latest comments and compact counts', () {
      final page = SongCommentsPage.fromJson({
        'neteaseSongId': '186016',
        'matchedTrack': {
          'id': '186016',
          'title': '晴天',
          'artists': ['周杰伦'],
        },
        'total': 1969756,
        'hasMoreHot': true,
        'hasMoreLatest': true,
        'nextBeforeTime': 1700000000000,
        'hotComments': [
          {
            'id': '4956438',
            'userName': '蛋蛋是圆D',
            'content': '高一听的',
            'time': 1413530574252,
            'timeStr': '2014-10-17',
            'likedCount': 823337,
            'ipLocation': '北京',
            'isHot': true,
            'beReplied': {'userName': '某网友', 'content': '原评论'},
          },
        ],
        'comments': const [],
      });

      expect(page.neteaseSongId, '186016');
      expect(page.matchedTrack?.title, '晴天');
      expect(page.hotComments.length, 1);
      expect(page.hotComments.first.beReplied?.userName, '某网友');
      expect(formatCompactCount(823337), '82.3w');
      expect(formatCompactCount(1969756), '197.0w');
      expect(formatCompactCount(980), '980');
    });

    test('PlayerVisualTheme resolves all 6 palettes and parses ids safely', () {
      expect(PlayerVisualTheme.values.length, 6);
      expect(LyricVisualStyle.values.length, 10);

      const cover = DynamicPalette(
        primary: Color(0xFF441122),
        secondary: Color(0xFF882244),
        tertiary: Color(0xFF221133),
        quaternary: Color(0xFF0A0A0D),
        accent: Color(0xFFFA2D48),
      );

      for (final t in PlayerVisualTheme.values) {
        expect(PlayerVisualTheme.fromId(t.id), t);
        final resolved = t.resolvePalette(cover);
        if (t.usesCoverAccent) {
          expect(resolved.accent, cover.accent);
        } else {
          expect(resolved.accent, isNot(cover.accent));
        }
      }
      expect(PlayerVisualTheme.fromId('non_existent'), PlayerVisualTheme.auroraAdaptive);
      expect(PlayerVisualTheme.oledPureInk.scaffoldColor, const Color(0xFF000000));
      expect(PlayerVisualTheme.oledPureInk.darkenOverlay, 0.0);
    });

    test('PerformanceTier auto-adapts for low-end Android and normalizes CDN thumbnails', () async {
      SharedPreferences.setMockInitialValues({});
      final cfg = AppConfigRepository();
      await cfg.init();

      // 模拟低端 3GB RAM / 4 核安卓手机
      cfg.applyDeviceHardwareProfile(
        totalRamMb: 3072,
        cpuCores: 4,
        isLowRamDevice: true,
        sdkInt: 28,
      );
      expect(cfg.deviceIsLowEnd, isTrue);
      expect(cfg.effectiveLowPower, isTrue);
      expect(cfg.allowLiveBackdropBlur, isFalse);
      expect(cfg.allowFullscreenShader, isFalse);
      expect(cfg.allowLyricBlur, isFalse);
      expect(cfg.lyricTickIntervalMs, 50);

      // 手动切旗舰全效可显式覆写
      await cfg.setPerformanceTier(PerformanceTier.flagship);
      expect(cfg.effectiveLowPower, isFalse);
      expect(cfg.allowFullscreenShader, isTrue);
      expect(cfg.lyricTickIntervalMs, 16);

      // 验证多平台缩略图 CDN 按需降分辨
      expect(
        normalizeArtworkUrl('http://p1.music.126.net/abc.jpg', targetPx: 140),
        'https://p1.music.126.net/abc.jpg?param=140y140',
      );
      expect(
        normalizeArtworkUrl('https://y.gtimg.cn/music/photo_new/T002R800x800M000xyz.jpg', targetPx: 160),
        'https://y.gtimg.cn/music/photo_new/T002R300x300M000xyz.jpg',
      );
      expect(
        normalizeArtworkUrl('https://i0.hdslb.com/bfs/archive/abc.jpg', targetPx: 160),
        'https://i0.hdslb.com/bfs/archive/abc.jpg@160w_160h_1c.webp',
      );
    });

    test('LibraryRepository O(1) favorite lookup & cached playlist list handle 1500+ tracks instantaneously', () async {
      final tmpDir = Directory.systemTemp.createTempSync('fm_perf_test_');
      const pathProviderChannel = MethodChannel('plugins.flutter.io/path_provider');
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
        pathProviderChannel,
        (call) async => tmpDir.path,
      );
      addTearDown(() {
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(pathProviderChannel, null);
        if (tmpDir.existsSync()) tmpDir.deleteSync(recursive: true);
      });

      SharedPreferences.setMockInitialValues({});
      final cfg = AppConfigRepository();
      final lib = LibraryRepository(config: cfg);

      final bigTracks = List.generate(
        1500,
        (i) => Track(id: 'id_$i', platform: 'netease', title: 'Track $i', artists: ['Artist $i']),
      );
      await lib.saveImportedPlaylist(
        PlaylistRecord(
          id: 'favorites',
          platform: 'local',
          name: '我喜欢的音乐',
          localKey: LibraryRepository.favoritesKey,
          tracks: bigTracks,
          savedAt: 1,
          updatedAt: 1,
        ),
      );

      final sw = Stopwatch()..start();
      int hits = 0;
      for (int round = 0; round < 10; round++) {
        for (final t in bigTracks) {
          if (lib.isFavorite(t)) hits++;
        }
      }
      sw.stop();

      expect(hits, 15000);
      // 15,000 次 O(1) 查表必须在 50ms 内完成（优化前 O(N) 需 2250 万次扫描）
      expect(sw.elapsedMilliseconds, lessThan(50));
      // 连续读取 playlists 直接返回同一缓存列表实例（零重复排序分配）
      expect(identical(lib.playlists, lib.playlists), isTrue);
    });

    test('HistoryRepository records, deduplicates, counts replays, removes and formats relative time', () async {
      final tmpDir = Directory.systemTemp.createTempSync('fm_hist_test_');
      const pathProviderChannel = MethodChannel('plugins.flutter.io/path_provider');
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
        pathProviderChannel,
        (call) async => tmpDir.path,
      );
      addTearDown(() {
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(pathProviderChannel, null);
        if (tmpDir.existsSync()) tmpDir.deleteSync(recursive: true);
      });

      final hist = HistoryRepository();
      addTearDown(hist.dispose);
      const t1 = Track(id: '1', platform: 'netease', title: '小半', artists: ['陈粒']);
      const t2 = Track(id: '2', platform: 'netease', title: '晴天', artists: ['周杰伦']);

      hist.recordPlay(t1);
      hist.recordPlay(t2);
      hist.recordPlay(t1); // 重播置顶 + 计数递增

      expect(hist.count, 2);
      expect(hist.totalPlayCount, 3);
      expect(hist.entries.first.trackKey, t1.key);
      expect(hist.entries.first.playCount, 2);

      await hist.removeEntry(t2.key);
      expect(hist.count, 1);

      await hist.clearAll();
      expect(hist.isEmpty, isTrue);

      final now = DateTime(2026, 12, 28, 16, 0);
      expect(formatRelativeTime(now.subtract(const Duration(seconds: 20)).millisecondsSinceEpoch, now: now), '刚刚');
      expect(formatRelativeTime(now.subtract(const Duration(minutes: 5)).millisecondsSinceEpoch, now: now), '5分钟前');
      expect(formatRelativeTime(now.subtract(const Duration(hours: 2)).millisecondsSinceEpoch, now: now), '2小时前');
    });
  });

  group('Core Interactive Components', () {
    testWidgets('WaveformScrubber renders and responds to tap and drag seek without dropping', (tester) async {
      Duration? sought;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(
              child: SizedBox(
                width: 300,
                child: WaveformScrubber(
                  seedKey: 'netease:186016',
                  position: const Duration(seconds: 30),
                  duration: const Duration(seconds: 120),
                  onSeek: (d) => sought = d,
                ),
              ),
            ),
          ),
        ),
      );

      // 1. 单点跳转
      final box = tester.getRect(find.byType(WaveformScrubber));
      await tester.tapAt(Offset(box.left + 210, box.center.dy));
      await tester.pump();
      expect(sought, isNotNull);
      expect(sought!.inSeconds, closeTo(84, 4));

      // 2. 带微弱纵向抖动的拖拽也能精准提交，不被误取消
      sought = null;
      await tester.dragFrom(
        Offset(box.left + 60, box.center.dy),
        const Offset(180, 12),
      );
      await tester.pump();
      expect(sought, isNotNull);
      expect(sought!.inSeconds, greaterThan(80));
    });

    testWidgets('DepthLyricsView renders all 10 styles (EN & CJK, full & compact), loading shimmer, vinyl and seek', (
      tester,
    ) async {
      Duration? jumped;
      final lines = parseLrcLyrics(
        lrc: '[00:01.00]Line One\n[00:05.00]Line Two\n[00:10.00]Line Three',
        tlyrics: '[00:01.00]第一行\n[00:05.00]第二行\n[00:10.00]第三行',
      );
      final cjkLines = parseLrcLyrics(
        lrc: '[00:01.00]不敢回看 左顾右盼不自然的暗自喜欢\n[00:06.00]偷偷搭讪 总没完地坐立难安\n[00:11.00]试探说晚安 多空泛又心酸',
        tlyrics: '[00:01.00]Hesitating to look back quietly\n[00:06.00]Restless in secret longing\n[00:11.00]Whispering goodnight softly',
      );
      final posNotifier = ValueNotifier<Duration>(const Duration(seconds: 6));
      addTearDown(posNotifier.dispose);

      // 1. 验证加载中骨架屏不会误报暂无歌词
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            backgroundColor: Colors.black,
            body: DepthLyricsView(
              lyrics: const [],
              position: Duration.zero,
              activeIndex: -1,
              isLoading: true,
              onSeek: (_) {},
            ),
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.text('纯音乐或暂无滚动歌词'), findsNothing);

      // 2. 遍历全部 10 套风格（英文全屏 + 中文宽窄/compact），验证渲染零异常、零溢出
      for (final style in LyricVisualStyle.values) {
        for (final compact in [false, true]) {
          await tester.pumpWidget(
            MaterialApp(
              home: Scaffold(
                backgroundColor: Colors.black,
                body: SizedBox(
                  width: compact ? 320 : 480,
                  height: compact ? 240 : 620,
                  child: DepthLyricsView(
                    lyrics: compact ? cjkLines : lines,
                    position: posNotifier.value,
                    positionListenable: posNotifier,
                    activeIndex: 1,
                    style: style,
                    compact: compact,
                    isPlaying: true,
                    showInlineVinyl: style == LyricVisualStyle.vinylRecord,
                    trackTitle: compact ? '小半' : 'Are You Gonna Be My Girl',
                    trackArtist: compact ? '陈粒' : 'Jet',
                    lowPower: true,
                    onSeek: (d) => jumped = d,
                  ),
                ),
              ),
            ),
          );
          await tester.pump(const Duration(milliseconds: 120));
          if (style == LyricVisualStyle.vinylRecord) {
            expect(find.byType(VinylTurntableWidget), findsOneWidget);
          }
        }
      }

      // 3. 验证点击任意歌词行精准跳转
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            backgroundColor: Colors.black,
            body: DepthLyricsView(
              lyrics: lines,
              position: const Duration(seconds: 6),
              activeIndex: 1,
              style: LyricVisualStyle.amllFluid,
              lowPower: true,
              onSeek: (d) => jumped = d,
            ),
          ),
        ),
      );
      await tester.pump();
      await tester.tap(find.text('Line Three'));
      await tester.pump();
      expect(jumped, const Duration(seconds: 10));
    });

    testWidgets('DepthLyricsView stays locked on active line after repeated style switches on long song', (
      tester,
    ) async {
      final buf = StringBuffer();
      final tbuf = StringBuffer();
      for (int i = 0; i < 45; i++) {
        final sec = i * 5;
        final mm = (sec ~/ 60).toString().padLeft(2, '0');
        final ss = (sec % 60).toString().padLeft(2, '0');
        buf.writeln('[$mm:$ss.00]Lyric verse line number $i with enough length to wrap cleanly');
        tbuf.writeln('[$mm:$ss.00]这是第 $i 行中文双语译文内容');
      }
      final longLyrics = parseLrcLyrics(lrc: buf.toString(), tlyrics: tbuf.toString());
      final posNotifier = ValueNotifier<Duration>(const Duration(seconds: 131));
      addTearDown(posNotifier.dispose);

      Widget buildWithStyle(LyricVisualStyle style) => MaterialApp(
            home: Scaffold(
              backgroundColor: Colors.black,
              body: SizedBox(
                width: 520,
                height: 540,
                child: DepthLyricsView(
                  lyrics: longLyrics,
                  position: posNotifier.value,
                  positionListenable: posNotifier,
                  activeIndex: 26,
                  style: style,
                  lowPower: true,
                  onSeek: (_) {},
                ),
              ),
            ),
          );

      for (final s in [
        LyricVisualStyle.amllFluid,
        LyricVisualStyle.cinemaSubtitle,
        LyricVisualStyle.neonGlow,
        LyricVisualStyle.zenVertical,
        LyricVisualStyle.glassCardFlow,
        LyricVisualStyle.kineticStage,
        LyricVisualStyle.vinylRecord,
        LyricVisualStyle.editorialPoster,
        LyricVisualStyle.studioTimecode,
        LyricVisualStyle.amllFluid,
      ]) {
        await tester.pumpWidget(buildWithStyle(s));
        for (int f = 0; f < 6; f++) {
          await tester.pump(const Duration(milliseconds: 20));
        }
      }

      final activeFinder = find.text('这是第 26 行中文双语译文内容');
      expect(activeFinder, findsOneWidget);
      final y = tester.getCenter(activeFinder).dy;
      expect(y, inInclusiveRange(120, 320));
    });

    testWidgets('Lyric Style Studio modal switches persisted lyric style live', (tester) async {
      SharedPreferences.setMockInitialValues({});
      final config = AppConfigRepository();

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            backgroundColor: Colors.black,
            body: Builder(
              builder: (ctx) => Center(
                child: ElevatedButton(
                  onPressed: () => showLyricStyleStudio(
                    ctx,
                    config: config,
                    accentColor: const Color(0xFFFA2D48),
                  ),
                  child: const Text('打开样式'),
                ),
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.text('打开样式'));
      await tester.pumpAndSettle();
      expect(find.text('歌词舞台工坊'), findsOneWidget);
      expect(find.text('10 套可实时切换的视觉引擎 · 点选即刻生效'), findsOneWidget);
      expect(find.text('黑胶唱片同步'), findsOneWidget);

      await tester.tap(find.text('黑胶唱片同步'));
      await tester.pumpAndSettle();
      expect(config.lyricStyle, LyricVisualStyle.vinylRecord);

      await tester.scrollUntilVisible(find.text('东方诗笺竖排'), 200, scrollable: find.byType(Scrollable).last);
      await tester.tap(find.text('东方诗笺竖排'));
      await tester.pumpAndSettle();
      expect(config.lyricStyle, LyricVisualStyle.zenVertical);
    });

    testWidgets('Micro-interactions: AnimatedPlayPauseIcon, CoverDoubleTapHeartOverlay & PlayHistorySheet', (
      tester,
    ) async {
      final tmpDir = Directory.systemTemp.createTempSync('fm_ui_hist_');
      const pathProviderChannel = MethodChannel('plugins.flutter.io/path_provider');
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        pathProviderChannel,
        (call) async => tmpDir.path,
      );
      addTearDown(() {
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(pathProviderChannel, null);
        if (tmpDir.existsSync()) tmpDir.deleteSync(recursive: true);
      });

      SharedPreferences.setMockInitialValues({'fm_low_power_mode': true});
      final config = AppConfigRepository();
      final downloads = DownloadRepository(config: config);
      final library = LibraryRepository(config: config);
      final history = HistoryRepository();
      addTearDown(history.dispose);
      final player = PlayerController(config: config, downloads: downloads, history: history);

      history.recordPlay(const Track(id: '421423806', platform: 'netease', title: '小半', artists: ['陈粒']));

      bool likedByDoubleTap = false;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            backgroundColor: Colors.black,
            body: Builder(
              builder: (ctx) => Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  CoverDoubleTapHeartOverlay(
                    onDoubleTapLike: () => likedByDoubleTap = true,
                    child: const SizedBox(width: 140, height: 140, child: ColoredBox(color: Colors.red)),
                  ),
                  const AnimatedPlayPauseIcon(isPlaying: true, size: 28, color: Colors.white),
                  ElevatedButton(
                    onPressed: () => showPlayHistorySheet(
                      ctx,
                      history: history,
                      config: config,
                      player: player,
                      library: library,
                      downloads: downloads,
                    ),
                    child: const Text('打开历史'),
                  ),
                ],
              ),
            ),
          ),
        ),
      );

      // 双击封面触发飘心收藏回调
      final coverCenter = tester.getCenter(find.byType(CoverDoubleTapHeartOverlay));
      await tester.tapAt(coverCenter);
      await tester.pump(const Duration(milliseconds: 40));
      await tester.tapAt(coverCenter);
      await tester.pump(const Duration(milliseconds: 250));
      expect(likedByDoubleTap, isTrue);

      // 打开播放历史抽屉并验证记录展示与零溢出
      await tester.tap(find.text('打开历史'));
      await tester.pumpAndSettle();
      expect(find.text('最近播放'), findsOneWidget);
      expect(find.text('小半'), findsOneWidget);
      expect(find.text('全部播放'), findsOneWidget);
    });
  });

  group('Multi-Viewport Shell Layouts (Zero Overflow & Zero iPod)', () {
    Future<(AppConfigRepository, LibraryRepository, DownloadRepository, PlayerController)> makeDeps() async {
      SharedPreferences.setMockInitialValues({'fm_low_power_mode': true});
      final config = AppConfigRepository();
      final downloads = DownloadRepository(config: config);
      final library = LibraryRepository(config: config);
      final player = PlayerController(config: config, downloads: downloads);
      return (config, library, downloads, player);
    }

    testWidgets('AuthGateScreen renders cleanly on mobile viewport', (tester) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);

      final (config, _, _, _) = await makeDeps();
      await tester.pumpWidget(MaterialApp(home: AuthGateScreen(config: config)));
      await tester.pump();
      expect(find.text('Fuck Music'), findsOneWidget);
      expect(find.text('验证并进入'), findsOneWidget);
    });

    testWidgets('AuroraShell mobile & desktop render without overflow and have zero iPod UI', (tester) async {
      final tmpDir = Directory.systemTemp.createTempSync('fm_test_');
      const pathProviderChannel = MethodChannel('plugins.flutter.io/path_provider');
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        pathProviderChannel,
        (call) async => tmpDir.path,
      );
      addTearDown(() {
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(pathProviderChannel, null);
        if (tmpDir.existsSync()) tmpDir.deleteSync(recursive: true);
      });

      final (config, library, downloads, player) = await makeDeps();
      final history = HistoryRepository();
      addTearDown(history.dispose);
      history.recordPlay(const Track(id: '421423806', platform: 'netease', title: '小半', artists: ['陈粒']));
      await tester.runAsync(() => library.createPlaylist('摇滚精选'));

      // 移动端竖屏 390x844
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);

      await tester.pumpWidget(
        MaterialApp(
          home: AuroraShell(
            config: config,
            player: player,
            library: library,
            downloads: downloads,
            history: history,
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 300));

      // 零 iPod 残留
      expect(find.textContaining('iPod'), findsNothing);
      // 等宽 4 项底部导航全部带文字清晰呈现
      expect(find.text('发现'), findsOneWidget);
      expect(find.text('歌单'), findsOneWidget);
      expect(find.text('离线'), findsOneWidget);
      expect(find.text('设置'), findsOneWidget);
      // 移动端进入「歌单」默认处于 2 列网格，而非直接进入详情页
      expect(find.text('我的歌单'), findsOneWidget);
      expect(find.text('摇滚精选'), findsOneWidget);

      // 点击「设置」页验证主题工坊实时切换、无 iPod 选项、零溢出
      await tester.tap(find.text('设置'));
      await tester.pump(const Duration(milliseconds: 300));
      expect(find.text('播放器视觉主题工坊'), findsOneWidget);
      expect(find.text('赛博脉冲'), findsOneWidget);
      await tester.tap(find.text('赛博脉冲'));
      await tester.pump(const Duration(milliseconds: 250));
      expect(config.visualTheme, PlayerVisualTheme.cyberNeon);
      expect(find.textContaining('iPod'), findsNothing);

      // 桌面端宽屏 1280x820（验证侧边栏「最近播放」入口清晰呈现）
      tester.view.physicalSize = const Size(1280, 820);
      await tester.pump(const Duration(milliseconds: 300));
      expect(find.text('发现音乐'), findsWidgets);
      expect(find.text('最近播放'), findsOneWidget);
      expect(find.text('我的歌单'), findsOneWidget);
      expect(find.textContaining('iPod'), findsNothing);
    });

    testWidgets('PlaylistHeroStage virtualizes 1500 tracks via SliverFixedExtentList with zero overflow', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);

      final (config, library, downloads, player) = await makeDeps();
      final bigTracks = List.generate(
        1500,
        (i) => Track(
          id: 't_$i',
          platform: 'netease',
          title: '歌曲编号 $i',
          artists: ['歌手 $i'],
          durationMs: 215000,
        ),
      );
      final bigPl = PlaylistRecord(
        id: 'big',
        platform: 'netease',
        name: '千首极限性能测试歌单',
        localKey: 'netease:big',
        tracks: bigTracks,
        savedAt: 1,
        updatedAt: 1,
      );

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            backgroundColor: Colors.black,
            body: PlaylistHeroStage(
              playlist: bigPl,
              showBack: true,
              config: config,
              player: player,
              library: library,
              downloads: downloads,
            ),
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 120));
      expect(find.text('千首极限性能测试歌单'), findsOneWidget);
      expect(find.byType(SliverFixedExtentList), findsOneWidget);

      // 快速猛滑模拟用户高速拖拉千首歌单
      await tester.fling(find.byType(CustomScrollView), const Offset(0, -1800), 3000);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
    });

    testWidgets('DepthLyricsView neonGlow dual-layer sweep renders cleanly mid-word and defers interlude dots', (
      tester,
    ) async {
      final lyrics = parseLrcLyrics(
        lrc: '[00:22.00]City of stars\n'
            "[00:24.00]There's so much that I can't see\n"
            '[00:34.00]Who knows?',
        tlyrics: '[00:22.00]星光之城啊\n'
            '[00:24.00]世间有太多不可明了\n'
            '[00:34.00]谁又能明了',
      );
      // 处于 "see" 扫光中段（26.9s），此时人声尚未结束，间奏三点不应提前挤出
      final pos = ValueNotifier<Duration>(const Duration(milliseconds: 26900));
      addTearDown(pos.dispose);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            backgroundColor: const Color(0xFF100C1E),
            body: DepthLyricsView(
              lyrics: lyrics,
              position: pos.value,
              positionListenable: pos,
              activeIndex: 1,
              isPlaying: false,
              style: LyricVisualStyle.neonGlow,
              accentColor: const Color(0xFF7B61FF),
              onSeek: (_) {},
            ),
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 120));
      expect(tester.takeException(), isNull);
      expect(find.text('世间有太多不可明了'), findsOneWidget);

      // 推进至长间奏静音段（30.5s）：当前句已 100% 亮完，间奏呼吸点平滑出现
      pos.value = const Duration(milliseconds: 30500);
      await tester.pump(const Duration(milliseconds: 200));
      expect(tester.takeException(), isNull);
    });
  });

  group('Auto-Update Engine', () {
    test('isRemoteNewer compares semver and buildNumber accurately', () {
      expect(
        AppUpdateService.isRemoteNewer(
          currentVersion: '1.0.0',
          currentBuild: 1,
          remoteVersion: '1.0.1',
          remoteBuild: 1,
        ),
        isTrue,
      );
      expect(
        AppUpdateService.isRemoteNewer(
          currentVersion: '1.0.1',
          currentBuild: 2,
          remoteVersion: '1.0.1',
          remoteBuild: 3,
        ),
        isTrue,
      );
      expect(
        AppUpdateService.isRemoteNewer(
          currentVersion: '1.0.1',
          currentBuild: 2,
          remoteVersion: '1.0.1',
          remoteBuild: 2,
        ),
        isFalse,
      );
      expect(
        AppUpdateService.isRemoteNewer(
          currentVersion: '1.2.0',
          currentBuild: 10,
          remoteVersion: '1.1.9',
          remoteBuild: 99,
        ),
        isFalse,
      );
      expect(
        AppUpdateService.isRemoteNewer(
          currentVersion: '1.0.9',
          currentBuild: 1,
          remoteVersion: '1.0.10',
          remoteBuild: 1,
        ),
        isTrue,
      );
    });

    test('parseGithubReleaseJson prefers macOS zip for 1-click self-update and parses manifest sha256', () {
      final githubJson = {
        'tag_name': 'v1.0.1',
        'body': '支持自动更新',
        'published_at': '2026-12-28T10:00:00Z',
        'html_url': 'https://github.com/88slash/fuck-music/releases/tag/v1.0.1',
        'assets': [
          {
            'name': 'FuckMusic-macOS-arm64.dmg',
            'size': 11000000,
            'browser_download_url': 'https://github.com/88slash/fuck-music/releases/download/v1.0.1/FuckMusic-macOS-arm64.dmg',
          },
          {
            'name': 'FuckMusic-macOS-arm64.zip',
            'size': 10500000,
            'browser_download_url': 'https://github.com/88slash/fuck-music/releases/download/v1.0.1/FuckMusic-macOS-arm64.zip',
          },
          {
            'name': 'FuckMusic-Android-release.apk',
            'size': 56000000,
            'browser_download_url': 'https://github.com/88slash/fuck-music/releases/download/v1.0.1/FuckMusic-Android-release.apk',
          },
        ],
      };

      final manifestJson = {
        'version': '1.0.1',
        'buildNumber': 2,
        'notes': '自动更新日志',
        'force': false,
        'platforms': {
          'macos': {
            'fileName': 'FuckMusic-macOS-arm64.zip',
            'sha256': 'abcdef123456',
            'kind': 'zip',
          },
          'android': {
            'fileName': 'FuckMusic-Android-release.apk',
            'sha256': '112233445566',
            'kind': 'apk',
          },
        },
      };

      final mac = AppUpdateService.parseGithubReleaseJson(
        githubJson,
        platform: 'macos',
        manifestJson: manifestJson,
      );
      expect(mac, isNotNull);
      expect(mac!.version, '1.0.1');
      expect(mac.buildNumber, 2);
      expect(mac.asset?.name, 'FuckMusic-macOS-arm64.zip');
      expect(mac.asset?.kind, 'zip');
      expect(mac.asset?.sha256, 'abcdef123456');

      // 无 manifest 降级时也应优先选择 .zip 而非 .dmg
      final macFallback = AppUpdateService.parseGithubReleaseJson(githubJson, platform: 'macos');
      expect(macFallback?.asset?.name, 'FuckMusic-macOS-arm64.zip');

      final android = AppUpdateService.parseGithubReleaseJson(
        githubJson,
        platform: 'android',
        manifestJson: manifestJson,
      );
      expect(android?.asset?.name, 'FuckMusic-Android-release.apk');
      expect(android?.asset?.sha256, '112233445566');
    });

    test('parseServerUpdatePayload handles hasRelease true and false cleanly', () {
      expect(AppUpdateService.parseServerUpdatePayload({'hasRelease': false}), isNull);
      final parsed = AppUpdateService.parseServerUpdatePayload({
        'hasRelease': true,
        'repo': '88slash/fuck-music',
        'tag': 'v1.0.1',
        'version': '1.0.1',
        'buildNumber': 2,
        'notes': 'test notes',
        'force': false,
        'platform': 'macos',
        'asset': {
          'name': 'FuckMusic-macOS-arm64.zip',
          'downloadUrl': 'https://github.com/88slash/fuck-music/releases/download/v1.0.1/FuckMusic-macOS-arm64.zip',
          'proxyUrl': '/api/app/update/proxy?asset=FuckMusic-macOS-arm64.zip',
          'size': 12345678,
          'sha256': 'deadbeef',
          'kind': 'zip',
        },
      });
      expect(parsed, isNotNull);
      expect(parsed!.asset?.proxyUrl, '/api/app/update/proxy?asset=FuckMusic-macOS-arm64.zip');
      expect(AppUpdateService.formatBytes(10 * 1024 * 1024), '10.0 MB');
    });
  });

  group('Liquid Glass UI System (onemorethink.dev port)', () {
    test('GlassSpringState converges cleanly and GlassTabBarMotion tracks drag & release', () {
      final s = GlassSpringState(0.0);
      bool moving = true;
      for (int i = 0; i < 240 && moving; i++) {
        moving = stepGlassSpring(s, 1.0, LiquidGlassSprings.dropletIn, 1 / 60);
      }
      expect(moving, isFalse);
      expect(s.x, closeTo(1.0, 0.001));

      final motion = GlassTabBarMotion(
        barWidth: 320,
        barHeight: 58,
        selectedIndex: 0,
        slots: const [
          GlassTabSlot(centerX: 44, width: 76),
          GlassTabSlot(centerX: 120, width: 76),
          GlassTabSlot(centerX: 196, width: 76),
          GlassTabSlot(centerX: 272, width: 76),
        ],
      );
      motion.press(44, 29);
      motion.move(272, 29);
      for (int i = 0; i < 20; i++) {
        motion.step(1 / 60);
      }
      expect(motion.lensUp, greaterThan(0.5));
      expect(motion.hoveredIndex, 3);
      final chosen = motion.release(commit: true);
      expect(chosen, 3);
      expect(motion.selectedIndex, 3);
    });

    testWidgets('GlassActionButton melts droplet on pending, draws check on success & recovers on error', (
      tester,
    ) async {
      bool shouldFail = false;
      int calls = 0;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            backgroundColor: const Color(0xFF0A0B12),
            body: Center(
              child: GlassActionButton(
                label: '部署',
                pendingLabel: '部署中',
                successLabel: '已完成',
                errorLabel: '重试部署',
                resetAfter: const Duration(milliseconds: 800),
                onAction: () async {
                  calls++;
                  await Future<void>.delayed(const Duration(milliseconds: 120));
                  if (shouldFail) throw StateError('boom');
                },
                onActionError: (_) {},
              ),
            ),
          ),
        ),
      );

      expect(find.text('部署'), findsOneWidget);
      await tester.tap(find.text('部署'));
      await tester.pump(const Duration(milliseconds: 40));
      expect(calls, 1);

      // Complete async action -> enters success state with check icon & success label
      await tester.pump(const Duration(milliseconds: 160));
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.byType(GlassCheckDrawIcon), findsOneWidget);

      // Wait for resetAfter -> returns to idle
      await tester.pump(const Duration(milliseconds: 1200));
      await tester.pumpAndSettle();
      expect(find.text('部署'), findsOneWidget);

      // Trigger failure -> shows errorLabel and stays tappable
      shouldFail = true;
      await tester.tap(find.text('部署'));
      await tester.pump(const Duration(milliseconds: 220));
      await tester.pumpAndSettle();
      expect(calls, 2);
      expect(find.text('重试部署'), findsOneWidget);
    });

    testWidgets('GlassTabBar, GlassTabs, GlassSwitch, GlassSlider & GlassSearchBar interact cleanly', (
      tester,
    ) async {
      int navIdx = 0;
      String segVal = 'a';
      bool toggled = false;
      double sliderVal = 0.3;
      String platform = 'netease';
      final searchCtrl = TextEditingController();
      addTearDown(searchCtrl.dispose);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            backgroundColor: const Color(0xFF0A0B12),
            body: StatefulBuilder(
              builder: (context, setLocal) => SingleChildScrollView(
                padding: const EdgeInsets.all(20),
                child: Column(
                  children: [
                    GlassSearchBar(
                      controller: searchCtrl,
                      selectedPlatformId: platform,
                      accent: const Color(0xFFFA2D48),
                      wide: true,
                      lowPower: true,
                      platforms: const [
                        GlassSearchPlatformItem(
                          id: 'netease',
                          name: '网易云',
                          shortLabel: '网易',
                          color: Color(0xFFE63946),
                          audioLabel: '直连',
                        ),
                        GlassSearchPlatformItem(
                          id: 'qq',
                          name: 'QQ音乐',
                          shortLabel: 'QQ',
                          color: Color(0xFF22C55E),
                          audioLabel: '直连',
                        ),
                      ],
                      onPlatformChanged: (id) => setLocal(() => platform = id),
                      onSubmit: () {},
                      onClear: () => searchCtrl.clear(),
                    ),
                    const SizedBox(height: 16),
                    GlassTabs<String>(
                      value: segVal,
                      accent: const Color(0xFFFA2D48),
                      onChanged: (v) => setLocal(() => segVal = v),
                      options: const [
                        GlassTabOption(value: 'a', label: '单曲'),
                        GlassTabOption(value: 'b', label: '歌单'),
                      ],
                    ),
                    const SizedBox(height: 16),
                    GlassSwitch(
                      value: toggled,
                      accent: const Color(0xFF3291FF),
                      onChanged: (v) => setLocal(() => toggled = v),
                    ),
                    const SizedBox(height: 16),
                    SizedBox(
                      width: 240,
                      child: GlassSlider(
                        value: sliderVal,
                        accent: const Color(0xFFFA2D48),
                        onChanged: (v) => setLocal(() => sliderVal = v),
                      ),
                    ),
                    const SizedBox(height: 16),
                    GlassTabBar(
                      selectedIndex: navIdx,
                      accent: const Color(0xFFFA2D48),
                      lowPower: true,
                      onSelected: (i) => setLocal(() => navIdx = i),
                      items: const [
                        GlassTabBarItemData(icon: Icons.explore_rounded, label: '发现'),
                        GlassTabBarItemData(icon: Icons.library_music_rounded, label: '歌单'),
                        GlassTabBarItemData(icon: Icons.tune_rounded, label: '设置'),
                      ],
                    ),
                    const SizedBox(height: 12),
                    GlassButton(
                      label: '弹提示',
                      style: GlassSurfaceStyle.tinted,
                      onTap: () => showLiquidGlassToast(context, '液态玻璃已生效'),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      );

      // GlassTabs tap
      await tester.tap(find.text('歌单').first);
      await tester.pumpAndSettle();
      expect(segVal, 'b');

      // GlassSwitch tap
      await tester.tap(find.byType(GlassSwitch));
      await tester.pumpAndSettle();
      expect(toggled, isTrue);

      // GlassSlider tap near right end
      final sliderRect = tester.getRect(find.byType(GlassSlider));
      await tester.tapAt(Offset(sliderRect.left + sliderRect.width * 0.85, sliderRect.center.dy));
      await tester.pumpAndSettle();
      expect(sliderVal, greaterThan(0.7));

      // GlassTabBar tap & drag
      await tester.tap(find.text('设置'));
      await tester.pumpAndSettle();
      expect(navIdx, 2);

      // GlassSearchBar budding droplets toggle
      await tester.tap(find.byIcon(Icons.bubble_chart_rounded));
      await tester.pumpAndSettle();
      await tester.tap(find.text('QQ'));
      await tester.pumpAndSettle();
      expect(platform, 'qq');

      // Floating Liquid Glass Toast
      await tester.tap(find.text('弹提示'));
      await tester.pump(const Duration(milliseconds: 250));
      expect(find.text('液态玻璃已生效'), findsOneWidget);
      await tester.pump(const Duration(milliseconds: 2500));
      await tester.pumpAndSettle();
    });

    testWidgets('GlassPlayOrb & GlassOptionChip respond to taps and loading state cleanly', (
      tester,
    ) async {
      bool playing = false;
      bool loading = false;
      String genre = '热门';

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            backgroundColor: const Color(0xFF0A0B12),
            body: StatefulBuilder(
              builder: (_, setLocal) => Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    GlassPlayOrb(
                      isPlaying: playing,
                      isLoading: loading,
                      size: 64,
                      accent: const Color(0xFFFA2D48),
                      onTap: () => setLocal(() => playing = !playing),
                    ),
                    const SizedBox(height: 16),
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        for (final item in const ['热门', '摇滚', '爵士'])
                          Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 4),
                            child: GlassOptionChip(
                              label: item,
                              active: genre == item,
                              accent: const Color(0xFFFA2D48),
                              compact: true,
                              onTap: () => setLocal(() => genre = item),
                            ),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      );

      expect(find.byType(GlassPlayOrb), findsOneWidget);
      await tester.tap(find.byType(GlassPlayOrb));
      await tester.pumpAndSettle();
      expect(playing, isTrue);

      await tester.tap(find.text('摇滚'));
      await tester.pumpAndSettle();
      expect(genre, '摇滚');

      // Loading spinner state renders cleanly without exception
      loading = true;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            backgroundColor: const Color(0xFF0A0B12),
            body: Center(
              child: GlassPlayOrb(
                isPlaying: false,
                isLoading: loading,
                size: 44,
                accent: const Color(0xFF00F0FF),
                onTap: () {},
              ),
            ),
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 80));
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });
}
