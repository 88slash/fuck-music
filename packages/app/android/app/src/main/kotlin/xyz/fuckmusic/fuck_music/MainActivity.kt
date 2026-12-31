package xyz.fuckmusic.fuck_music

import android.app.ActivityManager
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import androidx.core.content.FileProvider
import com.ryanheise.audioservice.AudioServiceActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import xyz.fuckmusic.fuck_music.widget.MusicWidgetUpdater
import xyz.fuckmusic.fuck_music.widget.NativeBridgeHolder
import xyz.fuckmusic.fuck_music.widget.WidgetPlaybackState
import xyz.fuckmusic.fuck_music.widget.WidgetStateStore
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class MainActivity : AudioServiceActivity() {
    companion object {
        private const val MEDIA_CHANNEL = "xyz.fuckmusic.fuck_music/media_store"
        private const val NATIVE_BRIDGE_CHANNEL = "xyz.fuckmusic.fuck_music/native_bridge"
    }

    private var nativeBridgeChannel: MethodChannel? = null
    // 独立低优先级后台线程处理桌面小组件持久化与 Bitmap 绘制，主线程 0ms 阻塞
    private val widgetExecutor = Executors.newSingleThreadExecutor()
    private val pendingWidgetState = AtomicReference<WidgetPlaybackState?>(null)
    private val widgetWorkerScheduled = AtomicBoolean(false)

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, MEDIA_CHANNEL)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "saveToPublicMusic" -> {
                        val sourcePath = call.argument<String>("sourcePath")
                        val displayName = call.argument<String>("displayName")
                        val mimeType = call.argument<String>("mimeType") ?: "audio/mpeg"
                        val subDir = call.argument<String>("subDir") ?: ""

                        if (sourcePath.isNullOrBlank() || displayName.isNullOrBlank()) {
                            result.error("INVALID_ARGS", "sourcePath and displayName required", null)
                            return@setMethodCallHandler
                        }

                        Thread {
                            try {
                                val savedPath = saveAudioToPublicMusic(sourcePath, displayName, mimeType, subDir)
                                runOnUiThread { result.success(savedPath) }
                            } catch (e: Exception) {
                                runOnUiThread { result.error("SAVE_FAILED", e.message, null) }
                            }
                        }.start()
                    }
                    else -> result.notImplemented()
                }
            }

        // Android 桌面小组件实时状态同步与一键固定到桌面通道
        val bridge = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, NATIVE_BRIDGE_CHANNEL)
        nativeBridgeChannel = bridge
        NativeBridgeHolder.attach(bridge)
        bridge.setMethodCallHandler { call, result ->
            when (call.method) {
                "getAppVersion" -> {
                    try {
                        val pkgInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            packageManager.getPackageInfo(
                                packageName,
                                PackageManager.PackageInfoFlags.of(0),
                            )
                        } else {
                            @Suppress("DEPRECATION")
                            packageManager.getPackageInfo(packageName, 0)
                        }
                        val buildNum = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                            pkgInfo.longVersionCode
                        } else {
                            @Suppress("DEPRECATION")
                            pkgInfo.versionCode.toLong()
                        }
                        result.success(
                            mapOf(
                                "version" to (pkgInfo.versionName ?: "1.0.0"),
                                "buildNumber" to buildNum.toInt(),
                            ),
                        )
                    } catch (e: Exception) {
                        result.error("VERSION_ERROR", e.message, null)
                    }
                }
                "installAndroidApk" -> {
                    val filePath = call.argument<String>("filePath")
                    if (filePath.isNullOrBlank()) {
                        result.error("INVALID_ARGS", "缺少安装包路径", null)
                        return@setMethodCallHandler
                    }
                    val apkFile = File(filePath)
                    if (!apkFile.exists()) {
                        result.error("NOT_FOUND", "安装包文件不存在：$filePath", null)
                        return@setMethodCallHandler
                    }
                    try {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                            !packageManager.canRequestPackageInstalls()
                        ) {
                            val permIntent = Intent(
                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:$packageName"),
                            ).apply {
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            startActivity(permIntent)
                            result.success(mapOf("status" to "needs_permission"))
                            return@setMethodCallHandler
                        }

                        val contentUri = FileProvider.getUriForFile(
                            this,
                            "$packageName.fileprovider",
                            apkFile,
                        )
                        val installIntent = Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(contentUri, "application/vnd.android.package-archive")
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        startActivity(installIntent)
                        result.success(mapOf("status" to "launched"))
                    } catch (e: Exception) {
                        result.error("INSTALL_FAILED", e.message ?: "拉起系统安装器失败", null)
                    }
                }
                "getDevicePerformanceInfo" -> {
                    try {
                        val am = getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
                        val memInfo = ActivityManager.MemoryInfo()
                        am?.getMemoryInfo(memInfo)
                        val totalRamMb = (memInfo.totalMem / (1024L * 1024L)).toInt()
                        val isLowRam = am?.isLowRamDevice == true
                        val cpuCores = Runtime.getRuntime().availableProcessors()
                        result.success(
                            mapOf(
                                "totalRamMb" to totalRamMb,
                                "cpuCores" to cpuCores,
                                "isLowRamDevice" to isLowRam,
                                "sdkInt" to Build.VERSION.SDK_INT,
                            ),
                        )
                    } catch (_: Exception) {
                        result.success(emptyMap<String, Any>())
                    }
                }
                "updateAndroidWidgets" -> {
                    val state = WidgetPlaybackState(
                        hasTrack = call.argument<Boolean>("hasTrack") ?: false,
                        isPlaying = call.argument<Boolean>("isPlaying") ?: false,
                        title = call.argument<String>("title") ?: "Fuck Music",
                        artist = call.argument<String>("artist") ?: "点按打开音乐工作室",
                        coverUrl = call.argument<String>("coverUrl") ?: "",
                        lyric = call.argument<String>("lyric") ?: "",
                        nextLyric = call.argument<String>("nextLyric") ?: "",
                        translation = call.argument<String>("translation") ?: "",
                        accentColor = (call.argument<Number>("accentColor")?.toInt())
                            ?: Color.parseColor("#FA2D48"),
                        progress = (call.argument<Number>("progress")?.toInt() ?: 0).coerceIn(0, 100),
                    )
                    // 合并高频更新并在后台单线程刷新小组件，彻底释放 UI 主线程
                    pendingWidgetState.set(state)
                    if (widgetWorkerScheduled.compareAndSet(false, true)) {
                        val appCtx = applicationContext
                        widgetExecutor.execute {
                            try {
                                while (true) {
                                    val latest = pendingWidgetState.getAndSet(null) ?: break
                                    WidgetStateStore.save(appCtx, latest)
                                    MusicWidgetUpdater.refreshAll(appCtx)
                                }
                            } finally {
                                widgetWorkerScheduled.set(false)
                                if (pendingWidgetState.get() != null &&
                                    widgetWorkerScheduled.compareAndSet(false, true)
                                ) {
                                    widgetExecutor.execute {
                                        try {
                                            val again = pendingWidgetState.getAndSet(null)
                                            if (again != null) {
                                                WidgetStateStore.save(appCtx, again)
                                                MusicWidgetUpdater.refreshAll(appCtx)
                                            }
                                        } finally {
                                            widgetWorkerScheduled.set(false)
                                        }
                                    }
                                }
                            }
                        }
                    }
                    result.success(true)
                }
                "pinAndroidWidget" -> {
                    val widgetType = call.argument<String>("widgetType") ?: ""
                    val cls = MusicWidgetUpdater.providerClassForType(widgetType)
                    if (cls == null) {
                        result.success(false)
                        return@setMethodCallHandler
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        val mgr = AppWidgetManager.getInstance(this)
                        if (mgr.isRequestPinAppWidgetSupported) {
                            val ok = mgr.requestPinAppWidget(ComponentName(this, cls), null, null)
                            result.success(ok)
                            return@setMethodCallHandler
                        }
                    }
                    result.success(false)
                }
                else -> result.notImplemented()
            }
        }
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        nativeBridgeChannel?.let { NativeBridgeHolder.detach(it) }
        nativeBridgeChannel = null
        super.cleanUpFlutterEngine(flutterEngine)
    }

    private fun saveAudioToPublicMusic(
        sourcePath: String,
        displayName: String,
        mimeType: String,
        subDir: String,
    ): String {
        val src = File(sourcePath)
        if (!src.exists()) {
            throw IllegalArgumentException("Source file does not exist: $sourcePath")
        }

        val cleanSub = subDir.trim().replace(Regex("[/\\\\:*?\"<>|]"), "_")
        val relDir = if (cleanSub.isNotEmpty()) {
            "${Environment.DIRECTORY_MUSIC}/fuck-music/$cleanSub"
        } else {
            "${Environment.DIRECTORY_MUSIC}/fuck-music"
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resolver = applicationContext.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.Audio.Media.DISPLAY_NAME, displayName)
                put(MediaStore.Audio.Media.MIME_TYPE, mimeType)
                put(MediaStore.Audio.Media.RELATIVE_PATH, relDir)
                put(MediaStore.Audio.Media.IS_PENDING, 1)
            }

            val collection = MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            val uri = resolver.insert(collection, values)
                ?: throw IllegalStateException("MediaStore insert returned null")

            try {
                resolver.openOutputStream(uri)?.use { out ->
                    FileInputStream(src).use { input ->
                        input.copyTo(out, bufferSize = 64 * 1024)
                    }
                } ?: throw IllegalStateException("Failed to open MediaStore output stream")

                val done = ContentValues().apply {
                    put(MediaStore.Audio.Media.IS_PENDING, 0)
                }
                resolver.update(uri, done, null, null)
            } catch (e: Exception) {
                resolver.delete(uri, null, null)
                throw e
            }

            return "$relDir/$displayName"
        } else {
            @Suppress("DEPRECATION")
            val musicRoot = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC)
            val targetDir = if (cleanSub.isNotEmpty()) {
                File(File(musicRoot, "fuck-music"), cleanSub)
            } else {
                File(musicRoot, "fuck-music")
            }
            if (!targetDir.exists()) targetDir.mkdirs()

            val targetFile = File(targetDir, displayName)
            FileInputStream(src).use { input ->
                FileOutputStream(targetFile).use { out ->
                    input.copyTo(out, bufferSize = 64 * 1024)
                }
            }
            MediaScannerConnection.scanFile(
                applicationContext,
                arrayOf(targetFile.absolutePath),
                arrayOf(mimeType),
                null,
            )
            return targetFile.absolutePath
        }
    }
}
