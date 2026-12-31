package xyz.fuckmusic.fuck_music.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.widget.RemoteViews
import xyz.fuckmusic.fuck_music.MainActivity
import xyz.fuckmusic.fuck_music.R

/**
 * 四款 Android 桌面小组件统一渲染与调度器：
 * 1. CompactBarWidgetProvider  (4×1 极简播控条)
 * 2. LyricCardWidgetProvider   (4×2 唱片歌词卡)
 * 3. VinylSquareWidgetProvider (2×2 黑胶小方卡)
 * 4. PosterStageWidgetProvider (4×3 沉浸海报大卡)
 */
object MusicWidgetUpdater {
    private fun immutableFlags(): Int {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
    }

    private fun openAppIntent(context: Context, reqCode: Int): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        return PendingIntent.getActivity(context, reqCode, intent, immutableFlags())
    }

    private fun actionIntent(context: Context, action: String, reqCode: Int): PendingIntent {
        val intent = Intent(context, MusicWidgetActionReceiver::class.java).apply {
            this.action = action
        }
        return PendingIntent.getBroadcast(context, reqCode, intent, immutableFlags())
    }

    fun refreshAll(context: Context) {
        val appCtx = context.applicationContext
        val state = WidgetStateStore.load(appCtx)
        val mgr = AppWidgetManager.getInstance(appCtx)

        val compactIds = mgr.getAppWidgetIds(ComponentName(appCtx, CompactBarWidgetProvider::class.java))
        val lyricIds = mgr.getAppWidgetIds(ComponentName(appCtx, LyricCardWidgetProvider::class.java))
        val vinylIds = mgr.getAppWidgetIds(ComponentName(appCtx, VinylSquareWidgetProvider::class.java))
        val posterIds = mgr.getAppWidgetIds(ComponentName(appCtx, PosterStageWidgetProvider::class.java))

        if (compactIds.isEmpty() && lyricIds.isEmpty() && vinylIds.isEmpty() && posterIds.isEmpty()) {
            return
        }

        // 若封面尚未缓存，先用当前缓存/占位立刻渲染，再后台下载完无缝二次刷新
        val rawCover = WidgetArtworkHelper.loadCachedBitmap(appCtx, state.coverUrl)
        if (rawCover == null && state.coverUrl.isNotBlank()) {
            WidgetArtworkHelper.fetchAsyncIfNeeded(appCtx, state.coverUrl) {
                refreshAll(appCtx)
            }
        }

        val playIcon = if (state.isPlaying) R.drawable.ic_widget_pause else R.drawable.ic_widget_play
        val primaryLyric = when {
            state.lyric.isNotBlank() -> state.lyric
            state.hasTrack -> "${state.title} - ${state.artist}"
            else -> "点按打开 Fuck Music 开始听歌"
        }
        val secondaryLyric = when {
            state.translation.isNotBlank() -> state.translation
            state.nextLyric.isNotBlank() -> state.nextLyric
            state.hasTrack -> state.artist
            else -> "实时同步双语歌词与全网音源"
        }

        try {
            // 1. 极简播控条 (4×1)
            if (compactIds.isNotEmpty()) {
                val coverBmp = WidgetArtworkHelper.roundedSquare(rawCover, 144, 28f, state.accentColor)
                val views = RemoteViews(appCtx.packageName, R.layout.widget_compact_bar).apply {
                    setTextViewText(R.id.widget_title, state.title)
                    setTextViewText(
                        R.id.widget_subtitle,
                        if (state.lyric.isNotBlank()) state.lyric else state.artist,
                    )
                    setImageViewBitmap(R.id.widget_cover, coverBmp)
                    setImageViewResource(R.id.btn_play_pause, playIcon)
                    setOnClickPendingIntent(R.id.widget_root, openAppIntent(appCtx, 100))
                    setOnClickPendingIntent(
                        R.id.btn_prev,
                        actionIntent(appCtx, MusicWidgetActionReceiver.ACTION_PREV, 101),
                    )
                    setOnClickPendingIntent(
                        R.id.btn_play_pause,
                        actionIntent(appCtx, MusicWidgetActionReceiver.ACTION_TOGGLE_PLAY, 102),
                    )
                    setOnClickPendingIntent(
                        R.id.btn_next,
                        actionIntent(appCtx, MusicWidgetActionReceiver.ACTION_NEXT, 103),
                    )
                }
                compactIds.forEach { mgr.updateAppWidget(it, views) }
            }

            // 2. 唱片歌词卡 (4×2)
            if (lyricIds.isNotEmpty()) {
                val coverBmp = WidgetArtworkHelper.roundedSquare(rawCover, 168, 32f, state.accentColor)
                val bgBmp = WidgetArtworkHelper.ambientBackdrop(480, 260, state.accentColor, 42f)
                val views = RemoteViews(appCtx.packageName, R.layout.widget_lyric_card).apply {
                    setImageViewBitmap(R.id.widget_backdrop, bgBmp)
                    setImageViewBitmap(R.id.widget_cover, coverBmp)
                    setTextViewText(R.id.widget_title, state.title)
                    setTextViewText(R.id.widget_artist, state.artist)
                    setTextViewText(R.id.widget_lyric_primary, primaryLyric)
                    setTextViewText(R.id.widget_lyric_secondary, secondaryLyric)
                    setImageViewResource(R.id.btn_play_pause, playIcon)
                    setOnClickPendingIntent(R.id.widget_root, openAppIntent(appCtx, 200))
                    setOnClickPendingIntent(
                        R.id.btn_prev,
                        actionIntent(appCtx, MusicWidgetActionReceiver.ACTION_PREV, 201),
                    )
                    setOnClickPendingIntent(
                        R.id.btn_play_pause,
                        actionIntent(appCtx, MusicWidgetActionReceiver.ACTION_TOGGLE_PLAY, 202),
                    )
                    setOnClickPendingIntent(
                        R.id.btn_next,
                        actionIntent(appCtx, MusicWidgetActionReceiver.ACTION_NEXT, 203),
                    )
                }
                lyricIds.forEach { mgr.updateAppWidget(it, views) }
            }

            // 3. 黑胶小方卡 (2×2)
            if (vinylIds.isNotEmpty()) {
                val vinylBmp = WidgetArtworkHelper.vinylDisc(rawCover, 220, state.accentColor)
                val bgBmp = WidgetArtworkHelper.ambientBackdrop(280, 280, state.accentColor, 44f)
                val views = RemoteViews(appCtx.packageName, R.layout.widget_vinyl_square).apply {
                    setImageViewBitmap(R.id.widget_backdrop, bgBmp)
                    setImageViewBitmap(R.id.widget_vinyl, vinylBmp)
                    setTextViewText(R.id.widget_title, state.title)
                    setImageViewResource(R.id.btn_play_pause, playIcon)
                    setOnClickPendingIntent(R.id.widget_root, openAppIntent(appCtx, 300))
                    setOnClickPendingIntent(
                        R.id.btn_prev,
                        actionIntent(appCtx, MusicWidgetActionReceiver.ACTION_PREV, 301),
                    )
                    setOnClickPendingIntent(
                        R.id.btn_play_pause,
                        actionIntent(appCtx, MusicWidgetActionReceiver.ACTION_TOGGLE_PLAY, 302),
                    )
                    setOnClickPendingIntent(
                        R.id.btn_next,
                        actionIntent(appCtx, MusicWidgetActionReceiver.ACTION_NEXT, 303),
                    )
                }
                vinylIds.forEach { mgr.updateAppWidget(it, views) }
            }

            // 4. 沉浸海报大卡 (4×3)
            if (posterIds.isNotEmpty()) {
                val coverBmp = WidgetArtworkHelper.roundedSquare(rawCover, 220, 38f, state.accentColor)
                val bgBmp = WidgetArtworkHelper.ambientBackdrop(480, 380, state.accentColor, 44f)
                val views = RemoteViews(appCtx.packageName, R.layout.widget_poster_stage).apply {
                    setImageViewBitmap(R.id.widget_backdrop, bgBmp)
                    setImageViewBitmap(R.id.widget_cover, coverBmp)
                    setTextViewText(R.id.widget_title, state.title)
                    setTextViewText(R.id.widget_artist, state.artist)
                    setTextViewText(R.id.widget_lyric_primary, primaryLyric)
                    setTextViewText(R.id.widget_lyric_secondary, secondaryLyric)
                    setProgressBar(R.id.widget_progress, 100, state.progress, false)
                    setImageViewResource(R.id.btn_play_pause, playIcon)
                    setOnClickPendingIntent(R.id.widget_root, openAppIntent(appCtx, 400))
                    setOnClickPendingIntent(
                        R.id.btn_prev,
                        actionIntent(appCtx, MusicWidgetActionReceiver.ACTION_PREV, 401),
                    )
                    setOnClickPendingIntent(
                        R.id.btn_play_pause,
                        actionIntent(appCtx, MusicWidgetActionReceiver.ACTION_TOGGLE_PLAY, 402),
                    )
                    setOnClickPendingIntent(
                        R.id.btn_next,
                        actionIntent(appCtx, MusicWidgetActionReceiver.ACTION_NEXT, 403),
                    )
                }
                posterIds.forEach { mgr.updateAppWidget(it, views) }
            }
        } finally {
            rawCover?.recycle()
        }
    }

    fun providerClassForType(widgetType: String): Class<out AppWidgetProvider>? = when (widgetType) {
        "compact_bar" -> CompactBarWidgetProvider::class.java
        "lyric_card" -> LyricCardWidgetProvider::class.java
        "vinyl_square" -> VinylSquareWidgetProvider::class.java
        "poster_stage" -> PosterStageWidgetProvider::class.java
        else -> null
    }
}

class CompactBarWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        MusicWidgetUpdater.refreshAll(context)
    }
}

class LyricCardWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        MusicWidgetUpdater.refreshAll(context)
    }
}

class VinylSquareWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        MusicWidgetUpdater.refreshAll(context)
    }
}

class PosterStageWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        MusicWidgetUpdater.refreshAll(context)
    }
}
