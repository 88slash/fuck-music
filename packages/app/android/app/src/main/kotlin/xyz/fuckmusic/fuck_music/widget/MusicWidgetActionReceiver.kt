package xyz.fuckmusic.fuck_music.widget

import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import io.flutter.plugin.common.MethodChannel
import xyz.fuckmusic.fuck_music.MainActivity

/**
 * 保持活跃的 Flutter MethodChannel 弱引用，供桌面小组件零延迟直接驱动播放控制器。
 */
object NativeBridgeHolder {
    @Volatile
    private var channel: MethodChannel? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    fun attach(methodChannel: MethodChannel) {
        channel = methodChannel
    }

    fun detach(methodChannel: MethodChannel) {
        if (channel === methodChannel) {
            channel = null
        }
    }

    fun dispatchControl(action: String): Boolean {
        val ch = channel ?: return false
        mainHandler.post {
            try {
                ch.invokeMethod("nativeControl", mapOf("action" to action))
            } catch (_: Exception) {
            }
        }
        return true
    }
}

/**
 * Android 桌面小组件按钮广播接收器：
 * 1. 优先直连正在运行的 Flutter 音频引擎；
 * 2. 若 App 处于纯后台服务状态，转发标准 MEDIA_BUTTON 给 AudioService；
 * 3. 若进程尚未启动，优雅唤起主界面。
 */
class MusicWidgetActionReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_TOGGLE_PLAY = "xyz.fuckmusic.fuck_music.WIDGET_TOGGLE_PLAY"
        const val ACTION_NEXT = "xyz.fuckmusic.fuck_music.WIDGET_NEXT"
        const val ACTION_PREV = "xyz.fuckmusic.fuck_music.WIDGET_PREV"
    }

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        val controlName = when (action) {
            ACTION_TOGGLE_PLAY -> "togglePlayPause"
            ACTION_NEXT -> "next"
            ACTION_PREV -> "previous"
            else -> return
        }

        // 1. 直接派发至存活的 Flutter 引擎
        if (NativeBridgeHolder.dispatchControl(controlName)) {
            return
        }

        // 2. 兜底派发标准媒体按键至前台音频服务 MediaButtonReceiver
        val keyCode = when (action) {
            ACTION_TOGGLE_PLAY -> KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
            ACTION_NEXT -> KeyEvent.KEYCODE_MEDIA_NEXT
            ACTION_PREV -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
            else -> return
        }
        try {
            val mediaIntent = Intent(Intent.ACTION_MEDIA_BUTTON).apply {
                component = ComponentName(context, "com.ryanheise.audioservice.MediaButtonReceiver")
                putExtra(Intent.EXTRA_KEY_EVENT, KeyEvent(KeyEvent.ACTION_DOWN, keyCode))
            }
            context.sendBroadcast(mediaIntent)
        } catch (_: Exception) {
            // 3. 若服务未启动则打开主界面
            val launch = Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            }
            context.startActivity(launch)
        }
    }
}
