package xyz.fuckmusic.fuck_music.widget

import android.content.Context
import android.graphics.Color

data class WidgetPlaybackState(
    val hasTrack: Boolean,
    val isPlaying: Boolean,
    val title: String,
    val artist: String,
    val coverUrl: String,
    val lyric: String,
    val nextLyric: String,
    val translation: String,
    val accentColor: Int,
    val progress: Int,
)

object WidgetStateStore {
    private const val PREF_NAME = "fm_widget_state"

    fun save(context: Context, state: WidgetPlaybackState) {
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE).edit()
            .putBoolean("hasTrack", state.hasTrack)
            .putBoolean("isPlaying", state.isPlaying)
            .putString("title", state.title)
            .putString("artist", state.artist)
            .putString("coverUrl", state.coverUrl)
            .putString("lyric", state.lyric)
            .putString("nextLyric", state.nextLyric)
            .putString("translation", state.translation)
            .putInt("accentColor", state.accentColor)
            .putInt("progress", state.progress)
            .apply()
    }

    fun load(context: Context): WidgetPlaybackState {
        val prefs = context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
        return WidgetPlaybackState(
            hasTrack = prefs.getBoolean("hasTrack", false),
            isPlaying = prefs.getBoolean("isPlaying", false),
            title = prefs.getString("title", "Fuck Music") ?: "Fuck Music",
            artist = prefs.getString("artist", "点按打开音乐工作室") ?: "点按打开音乐工作室",
            coverUrl = prefs.getString("coverUrl", "") ?: "",
            lyric = prefs.getString("lyric", "") ?: "",
            nextLyric = prefs.getString("nextLyric", "") ?: "",
            translation = prefs.getString("translation", "") ?: "",
            accentColor = prefs.getInt("accentColor", Color.parseColor("#FA2D48")),
            progress = prefs.getInt("progress", 0).coerceIn(0, 100),
        )
    }
}
