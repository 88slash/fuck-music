# Flutter 核心与引擎反射保留
-keep class io.flutter.app.** { *; }
-keep class io.flutter.plugin.** { *; }
-keep class io.flutter.util.** { *; }
-keep class io.flutter.view.** { *; }
-keep class io.flutter.** { *; }
-keep class io.flutter.plugins.** { *; }
-dontwarn io.flutter.embedding.**

# 本应用 Activity、小组件与广播接收器完整保留
-keep class xyz.fuckmusic.fuck_music.** { *; }

# audio_service / just_audio / ExoPlayer / Media3 后台播控与锁屏通知栏保留
-keep class com.ryanheise.** { *; }
-keep class androidx.media.** { *; }
-keep class androidx.media3.** { *; }
-keep class com.google.android.exoplayer2.** { *; }
-keep class android.support.v4.media.** { *; }
-dontwarn com.google.android.exoplayer2.**
-dontwarn androidx.media3.**

# Flutter 常用插件反射保留（file_picker / share_plus / path_provider / shared_preferences）
-keep class com.mr.flutter.plugin.filepicker.** { *; }
-keep class dev.fluttercommunity.plus.** { *; }
-keep class com.baseflow.** { *; }
-dontwarn org.slf4j.**
-dontwarn com.google.errorprone.**
-dontwarn javax.annotation.**
