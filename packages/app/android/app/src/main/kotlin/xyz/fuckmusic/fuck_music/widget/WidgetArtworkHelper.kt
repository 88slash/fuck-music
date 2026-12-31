package xyz.fuckmusic.fuck_music.widget

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RadialGradient
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import kotlin.math.min

/**
 * 桌面小组件封面下载缓存 + 纯 Canvas 质感绘制工具：
 * - 严格控图尺寸（<=260px），彻底避免 RemoteViews Binder 1MB 溢出崩溃；
 * - 支持圆角专辑封面、带唱片沟槽与高光弧的圆形黑胶唱片、以及专辑主色漫反射液态玻璃海报底图。
 */
object WidgetArtworkHelper {
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val inFlightUrls = mutableSetOf<String>()

    fun cachedFileForUrl(context: Context, url: String): File? {
        if (url.isBlank()) return null
        val hash = md5(url)
        return File(context.cacheDir, "fm_widget_cover_$hash.jpg")
    }

    fun loadCachedBitmap(context: Context, url: String): Bitmap? {
        val file = cachedFileForUrl(context, url) ?: return null
        if (!file.exists() || file.length() <= 0) return null
        return try {
            BitmapFactory.decodeFile(file.absolutePath)
        } catch (_: Exception) {
            null
        }
    }

    fun fetchAsyncIfNeeded(context: Context, url: String, onReady: () -> Unit) {
        if (url.isBlank()) return
        val file = cachedFileForUrl(context, url) ?: return
        if (file.exists() && file.length() > 100) return

        synchronized(inFlightUrls) {
            if (!inFlightUrls.add(url)) return
        }

        val appCtx = context.applicationContext
        ioExecutor.execute {
            try {
                val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 8000
                    readTimeout = 8000
                    instanceFollowRedirects = true
                    setRequestProperty(
                        "User-Agent",
                        "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
                    )
                    when {
                        url.contains("qq.com") || url.contains("gtimg.cn") ->
                            setRequestProperty("Referer", "https://y.qq.com/")
                        url.contains("hdslb.com") || url.contains("bilibili.com") ->
                            setRequestProperty("Referer", "https://www.bilibili.com/")
                        url.contains("126.net") || url.contains("163.com") ->
                            setRequestProperty("Referer", "https://music.163.com/")
                    }
                }
                if (conn.responseCode in 200..299) {
                    val bytes = conn.inputStream.use { it.readBytes() }
                    val decoded = decodeSampled(bytes, 240)
                    if (decoded != null) {
                        val tmp = File(appCtx.cacheDir, "${file.name}.tmp")
                        FileOutputStream(tmp).use { out ->
                            decoded.compress(Bitmap.CompressFormat.JPEG, 88, out)
                        }
                        if (file.exists()) file.delete()
                        tmp.renameTo(file)
                        decoded.recycle()
                        trimOldCache(appCtx)
                        onReady()
                    }
                }
                conn.disconnect()
            } catch (_: Exception) {
                // 静默忽略封面网络波动，保留占位图
            } finally {
                synchronized(inFlightUrls) {
                    inFlightUrls.remove(url)
                }
            }
        }
    }

    private fun decodeSampled(bytes: ByteArray, reqSize: Int): Bitmap? {
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
        var sample = 1
        while (opts.outWidth / sample > reqSize * 2 && opts.outHeight / sample > reqSize * 2) {
            sample *= 2
        }
        val decOpts = BitmapFactory.Options().apply { inSampleSize = sample }
        val raw = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decOpts) ?: return null
        val side = min(raw.width, raw.height)
        val x = (raw.width - side) / 2
        val y = (raw.height - side) / 2
        val cropped = Bitmap.createBitmap(raw, x, y, side, side)
        if (cropped !== raw) raw.recycle()
        val scaled = Bitmap.createScaledBitmap(cropped, reqSize, reqSize, true)
        if (scaled !== cropped) cropped.recycle()
        return scaled
    }

    private fun trimOldCache(context: Context) {
        val files = context.cacheDir.listFiles { f -> f.name.startsWith("fm_widget_cover_") } ?: return
        if (files.size <= 16) return
        files.sortedBy { it.lastModified() }.take(files.size - 16).forEach { it.delete() }
    }

    fun roundedSquare(src: Bitmap?, sizePx: Int, radiusPx: Float, accentColor: Int): Bitmap {
        val out = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        val rect = RectF(0f, 0f, sizePx.toFloat(), sizePx.toFloat())
        val path = Path().apply { addRoundRect(rect, radiusPx, radiusPx, Path.Direction.CW) }
        canvas.clipPath(path)

        if (src != null) {
            canvas.drawBitmap(src, null, rect, Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG))
        } else {
            val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                shader = LinearGradient(
                    0f,
                    0f,
                    sizePx.toFloat(),
                    sizePx.toFloat(),
                    mixDark(accentColor, 0.35f),
                    Color.parseColor("#FF141624"),
                    Shader.TileMode.CLAMP,
                )
            }
            canvas.drawRect(rect, bgPaint)
            // 精致中心音符圆徽
            val notePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.argb(68, 255, 255, 255)
            }
            canvas.drawCircle(sizePx * 0.5f, sizePx * 0.5f, sizePx * 0.22f, notePaint)
        }

        // 1px 细腻玻璃高光描边
        val rimPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 2f
            color = Color.argb(42, 255, 255, 255)
        }
        canvas.drawRoundRect(
            RectF(1f, 1f, sizePx - 1f, sizePx - 1f),
            radiusPx,
            radiusPx,
            rimPaint,
        )
        return out
    }

    /** 绘制高质感拟物黑胶唱片（带同心纹理沟槽、高光反射带、圆心封面贴纸与主轴孔） */
    fun vinylDisc(src: Bitmap?, sizePx: Int, accentColor: Int): Bitmap {
        val out = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        val cx = sizePx / 2f
        val cy = sizePx / 2f
        val outerR = sizePx * 0.48f

        // 唱片黑胶基底
        val discPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = RadialGradient(
                cx,
                cy,
                outerR,
                intArrayOf(
                    Color.parseColor("#FF191B23"),
                    Color.parseColor("#FF0B0C11"),
                    Color.parseColor("#FF1D202A"),
                    Color.parseColor("#FF090A0E"),
                ),
                floatArrayOf(0.35f, 0.65f, 0.86f, 1.0f),
                Shader.TileMode.CLAMP,
            )
        }
        canvas.drawCircle(cx, cy, outerR, discPaint)

        // 同心音轨沟槽细线
        val groovePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 1.1f
            color = Color.argb(24, 255, 255, 255)
        }
        for (ratio in floatArrayOf(0.92f, 0.84f, 0.76f, 0.68f, 0.60f)) {
            canvas.drawCircle(cx, cy, outerR * ratio, groovePaint)
        }

        // 斜向唱片光学高光反光扇面
        val sheenPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = LinearGradient(
                0f,
                0f,
                sizePx.toFloat(),
                sizePx.toFloat(),
                intArrayOf(
                    Color.argb(46, 255, 255, 255),
                    Color.TRANSPARENT,
                    Color.TRANSPARENT,
                    Color.argb(32, 255, 255, 255),
                ),
                floatArrayOf(0f, 0.35f, 0.68f, 1f),
                Shader.TileMode.CLAMP,
            )
        }
        canvas.drawCircle(cx, cy, outerR, sheenPaint)

        // 唱片外圈细腻边缘
        val outerRim = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 1.6f
            color = Color.argb(58, 255, 255, 255)
        }
        canvas.drawCircle(cx, cy, outerR - 1f, outerRim)

        // 中央圆形封面贴纸
        val labelR = outerR * 0.56f
        val labelRect = RectF(cx - labelR, cy - labelR, cx + labelR, cy + labelR)
        val saveCount = canvas.save()
        val clipPath = Path().apply { addCircle(cx, cy, labelR, Path.Direction.CW) }
        canvas.clipPath(clipPath)
        if (src != null) {
            canvas.drawBitmap(src, null, labelRect, Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG))
        } else {
            val fallbackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                shader = LinearGradient(
                    labelRect.left,
                    labelRect.top,
                    labelRect.right,
                    labelRect.bottom,
                    accentColor,
                    mixDark(accentColor, 0.45f),
                    Shader.TileMode.CLAMP,
                )
            }
            canvas.drawCircle(cx, cy, labelR, fallbackPaint)
        }
        canvas.restoreToCount(saveCount)

        // 中心金属主轴孔
        val holeBorder = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(95, 255, 255, 255)
        }
        canvas.drawCircle(cx, cy, outerR * 0.105f, holeBorder)
        val holeInner = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#FF0B0C11")
        }
        canvas.drawCircle(cx, cy, outerR * 0.075f, holeInner)

        return out
    }

    /** 绘制专辑封面主色弥散液态玻璃氛围底图（纯 Canvas，兼容全版本 Android） */
    fun ambientBackdrop(widthPx: Int, heightPx: Int, accentColor: Int, radiusPx: Float): Bitmap {
        val out = Bitmap.createBitmap(widthPx, heightPx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        val rect = RectF(0f, 0f, widthPx.toFloat(), heightPx.toFloat())
        val path = Path().apply { addRoundRect(rect, radiusPx, radiusPx, Path.Direction.CW) }
        canvas.clipPath(path)

        // 深邃液态暗底
        val basePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = LinearGradient(
                0f,
                0f,
                widthPx.toFloat(),
                heightPx.toFloat(),
                Color.parseColor("#EB151929"),
                Color.parseColor("#F00A0C14"),
                Shader.TileMode.CLAMP,
            )
        }
        canvas.drawRect(rect, basePaint)

        // 左上角专辑主色柔光弥散
        val r = Color.red(accentColor)
        val g = Color.green(accentColor)
        val b = Color.blue(accentColor)
        val orb1 = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = RadialGradient(
                widthPx * 0.20f,
                heightPx * 0.16f,
                widthPx * 0.78f,
                intArrayOf(
                    Color.argb(115, r, g, b),
                    Color.argb(38, r, g, b),
                    Color.TRANSPARENT,
                ),
                floatArrayOf(0f, 0.52f, 1f),
                Shader.TileMode.CLAMP,
            )
        }
        canvas.drawRect(rect, orb1)

        // 右下角冷色补偿漫反射
        val orb2 = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = RadialGradient(
                widthPx * 0.88f,
                heightPx * 0.88f,
                widthPx * 0.65f,
                intArrayOf(
                    Color.argb(64, (r + 60).coerceAtMost(255), (g + 40).coerceAtMost(255), (b + 100).coerceAtMost(255)),
                    Color.TRANSPARENT,
                ),
                floatArrayOf(0f, 1f),
                Shader.TileMode.CLAMP,
            )
        }
        canvas.drawRect(rect, orb2)

        // 1px 苹果液态玻璃折射细边
        val rim = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 2f
            shader = LinearGradient(
                0f,
                0f,
                widthPx.toFloat(),
                heightPx.toFloat(),
                intArrayOf(
                    Color.argb(88, 255, 255, 255),
                    Color.argb(26, 255, 255, 255),
                    Color.argb(58, 255, 255, 255),
                ),
                floatArrayOf(0f, 0.5f, 1f),
                Shader.TileMode.CLAMP,
            )
        }
        canvas.drawRoundRect(
            RectF(1f, 1f, widthPx - 1f, heightPx - 1f),
            radiusPx,
            radiusPx,
            rim,
        )

        return out
    }

    private fun mixDark(color: Int, factor: Float): Int {
        val r = (Color.red(color) * factor).toInt().coerceIn(0, 255)
        val g = (Color.green(color) * factor).toInt().coerceIn(0, 255)
        val b = (Color.blue(color) * factor).toInt().coerceIn(0, 255)
        return Color.argb(255, r, g, b)
    }

    private fun md5(input: String): String {
        val md = MessageDigest.getInstance("MD5")
        return md.digest(input.toByteArray()).joinToString("") { "%02x".format(it) }
    }
}
