import Cocoa
import FlutterMacOS

class MainFlutterWindow: NSWindow, NSWindowDelegate {
  private var statusBarLyrics: StatusBarLyricsController?

  override func awakeFromNib() {
    let flutterViewController = FlutterViewController()
    let desiredFrame = NSRect(x: 0, y: 0, width: 1240, height: 820)
    self.contentViewController = flutterViewController
    self.setFrame(desiredFrame, display: true)
    self.center()
    self.minSize = NSSize(width: 400, height: 640)

    // 沉浸式透明融合标题栏：内容直通红绿灯区域，呈现现代 macOS 音频工作室质感
    self.titleVisibility = .hidden
    self.titlebarAppearsTransparent = true
    self.styleMask.insert(.fullSizeContentView)
    self.isMovableByWindowBackground = false
    self.backgroundColor = NSColor(calibratedRed: 0.04, green: 0.04, blue: 0.06, alpha: 1.0)
    self.isReleasedWhenClosed = false
    self.delegate = self

    RegisterGeneratedPlugins(registry: flutterViewController)

    // 注册原生 macOS 顶部菜单栏状态栏歌词与托盘常驻控制器
    self.statusBarLyrics = StatusBarLyricsController(
      messenger: flutterViewController.engine.binaryMessenger,
      window: self
    )

    super.awakeFromNib()
  }

  /// 点击左上角红色关闭按钮时：收起到顶部系统导航栏（后台保持播放），不直接退出软件
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    statusBarLyrics?.onWindowHiddenToMenuBar()
    if sender.styleMask.contains(.fullScreen) {
      sender.toggleFullScreen(nil)
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.65) {
        sender.orderOut(nil)
      }
    } else {
      sender.orderOut(nil)
    }
    return false
  }

  /// 从顶部菜单栏或 Dock 恢复主窗口
  func restoreFromMenuBar() {
    NSApp.activate(ignoringOtherApps: true)
    if self.isMiniaturized {
      self.deminiaturize(nil)
    }
    self.makeKeyAndOrderFront(nil)
    statusBarLyrics?.onWindowRestored()
  }
}

/// macOS 原生状态栏歌词引擎（NSStatusItem + 快捷播控下拉菜单）：
/// - 仅在歌词行/切歌/播放态变化时刷新，CPU 占用趋近于 0%；
/// - 智能按像素宽度裁切，不挤压 MacBook 刘海屏右侧系统图标；
/// - 点击弹出原生菜单：查看完整当前句与译文、播放/暂停、上一首/下一首、唤起主窗口、一键隐藏。
private final class StatusBarLyricsController: NSObject {
  private let channel: FlutterMethodChannel
  private weak var window: NSWindow?
  private var statusItem: NSStatusItem?

  private var isEnabled: Bool = false
  private var isWindowHiddenToMenuBar: Bool = false
  private var hasTrack: Bool = false
  private var isPlaying: Bool = false
  private var currentTitle: String = ""
  private var currentArtist: String = ""
  private var currentLyric: String = ""
  private var currentTranslation: String = ""
  private var showTranslation: Bool = false

  // 刘海屏安全最大显示宽度（像素 pt，适配 MacBook Pro 刘海屏右侧系统图标空间）
  private let maxTextWidth: CGFloat = 220.0

  init(messenger: FlutterBinaryMessenger, window: NSWindow) {
    self.channel = FlutterMethodChannel(
      name: "xyz.fuckmusic.fuck_music/native_bridge",
      binaryMessenger: messenger
    )
    self.window = window
    super.init()

    channel.setMethodCallHandler { [weak self] call, result in
      guard let self = self else {
        result(nil)
        return
      }
      switch call.method {
      case "updateStatusBarLyrics":
        let args = call.arguments as? [String: Any] ?? [:]
        DispatchQueue.main.async {
          self.applyUpdate(args)
          result(true)
        }
      case "getAppVersion":
        let info = Bundle.main.infoDictionary ?? [:]
        let version = (info["CFBundleShortVersionString"] as? String) ?? "1.0.0"
        let buildStr = (info["CFBundleVersion"] as? String) ?? "1"
        let buildNumber = Int(buildStr) ?? 1
        result([
          "version": version,
          "buildNumber": buildNumber,
          "bundlePath": Bundle.main.bundlePath,
        ])
      case "installMacUpdate":
        let args = call.arguments as? [String: Any] ?? [:]
        guard let archivePath = args["archivePath"] as? String, !archivePath.isEmpty else {
          result(FlutterError(code: "INVALID_ARGS", message: "缺少更新包路径", details: nil))
          return
        }
        self.performMacSelfUpdate(archivePath: archivePath, result: result)
      default:
        result(FlutterMethodNotImplemented)
      }
    }
  }

  deinit {
    removeStatusItem()
  }

  private func applyUpdate(_ args: [String: Any]) {
    let enabled = (args["enabled"] as? Bool) ?? false
    self.isEnabled = enabled
    self.hasTrack = (args["hasTrack"] as? Bool) ?? false
    self.isPlaying = (args["isPlaying"] as? Bool) ?? false
    self.currentTitle = (args["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    self.currentArtist = (args["artist"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    self.currentLyric = (args["lyric"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    self.currentTranslation = (args["translation"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    self.showTranslation = (args["showTranslation"] as? Bool) ?? false

    if !enabled && !isWindowHiddenToMenuBar {
      removeStatusItem()
      return
    }

    ensureStatusItem()
    renderStatusButton()
    rebuildMenu()
  }

  /// 主窗口点击红色关闭按钮收起到菜单栏时，确保顶部状态栏图标始终常驻（即使关闭了状态栏歌词也可一键唤回）
  func onWindowHiddenToMenuBar() {
    isWindowHiddenToMenuBar = true
    ensureStatusItem()
    renderStatusButton()
    rebuildMenu()
  }

  /// 主窗口重新显示后，若用户未开启状态栏歌词则收起临时常驻图标
  func onWindowRestored() {
    isWindowHiddenToMenuBar = false
    if !isEnabled {
      removeStatusItem()
    } else {
      renderStatusButton()
      rebuildMenu()
    }
  }

  private func ensureStatusItem() {
    if statusItem != nil { return }
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    item.isVisible = true
    self.statusItem = item
  }

  private func removeStatusItem() {
    if let item = statusItem {
      NSStatusBar.system.removeStatusItem(item)
      statusItem = nil
    }
  }

  private func renderStatusButton() {
    guard let button = statusItem?.button else { return }

    // 图标：播放态音符 / 暂停态暂停标 / 空闲态音符，使用 template 自动适配浅色与深色菜单栏
    let symbolName: String
    if !hasTrack {
      symbolName = "music.note"
    } else {
      symbolName = isPlaying ? "music.note" : "pause.fill"
    }
    if #available(macOS 11.0, *) {
      let config = NSImage.SymbolConfiguration(pointSize: 12.5, weight: .semibold)
      if let img = NSImage(systemSymbolName: symbolName, accessibilityDescription: "Fuck Music")?.withSymbolConfiguration(config) {
        img.isTemplate = true
        button.image = img
        button.imagePosition = .imageLeading
      }
    }

    let rawText: String
    if !isEnabled {
      // 用户关闭了状态栏歌词、仅因收起窗口常驻菜单栏时，保持极简纯图标（不占刘海屏宽度）
      rawText = ""
    } else if !hasTrack {
      rawText = "Fuck Music"
    } else if !currentLyric.isEmpty {
      if showTranslation && !currentTranslation.isEmpty {
        rawText = "\(currentLyric) · \(currentTranslation)"
      } else {
        rawText = currentLyric
      }
    } else if !currentTitle.isEmpty {
      rawText = currentArtist.isEmpty ? currentTitle : "\(currentTitle) - \(currentArtist)"
    } else {
      rawText = "Fuck Music"
    }

    if rawText.isEmpty {
      button.attributedTitle = NSAttributedString(string: "")
      button.imagePosition = .imageOnly
    } else {
      let font = NSFont.systemFont(ofSize: 13.0, weight: .medium)
      let fitted = truncateToWidth(rawText, font: font, maxWidth: maxTextWidth)
      let attrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .baselineOffset: -0.5,
      ]
      button.attributedTitle = NSAttributedString(string: " \(fitted)", attributes: attrs)
    }
    button.toolTip = hasTrack
      ? "\(currentTitle)\(currentArtist.isEmpty ? "" : " - \(currentArtist)")\n\(currentLyric)"
      : "Fuck Music 状态栏歌词"
  }

  private func truncateToWidth(_ text: String, font: NSFont, maxWidth: CGFloat) -> String {
    let attrs: [NSAttributedString.Key: Any] = [.font: font]
    if (text as NSString).size(withAttributes: attrs).width <= maxWidth {
      return text
    }
    let ellipsis = "…"
    let chars = Array(text)
    var low = 0
    var high = chars.count
    var best = 0
    while low <= high {
      let mid = (low + high) / 2
      let candidate = String(chars.prefix(mid)) + ellipsis
      if (candidate as NSString).size(withAttributes: attrs).width <= maxWidth {
        best = mid
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    return String(chars.prefix(best)) + ellipsis
  }

  private func rebuildMenu() {
    let menu = NSMenu()
    menu.autoenablesItems = false

    // 歌曲标题信息头
    let headerText = hasTrack
      ? "\(currentTitle)\(currentArtist.isEmpty ? "" : " — \(currentArtist)")"
      : "Fuck Music · 未在播放"
    let headerItem = NSMenuItem(title: headerText, action: nil, keyEquivalent: "")
    headerItem.isEnabled = false
    menu.addItem(headerItem)

    if hasTrack && !currentLyric.isEmpty {
      let lrcItem = NSMenuItem(title: "「\(currentLyric)」", action: nil, keyEquivalent: "")
      lrcItem.isEnabled = false
      menu.addItem(lrcItem)
      if !currentTranslation.isEmpty {
        let transItem = NSMenuItem(title: "  \(currentTranslation)", action: nil, keyEquivalent: "")
        transItem.isEnabled = false
        menu.addItem(transItem)
      }
    }

    menu.addItem(NSMenuItem.separator())

    if isWindowHiddenToMenuBar {
      let showTop = NSMenuItem(title: "显示 Fuck Music 主窗口", action: #selector(onShowMainWindow), keyEquivalent: "")
      showTop.target = self
      menu.addItem(showTop)
      menu.addItem(NSMenuItem.separator())
    }

    let playPause = NSMenuItem(
      title: isPlaying ? "暂停播放" : "继续播放",
      action: #selector(onTogglePlayPause),
      keyEquivalent: ""
    )
    playPause.target = self
    playPause.isEnabled = hasTrack
    menu.addItem(playPause)

    let prevItem = NSMenuItem(title: "上一首", action: #selector(onPrevious), keyEquivalent: "")
    prevItem.target = self
    prevItem.isEnabled = hasTrack
    menu.addItem(prevItem)

    let nextItem = NSMenuItem(title: "下一首", action: #selector(onNext), keyEquivalent: "")
    nextItem.target = self
    nextItem.isEnabled = hasTrack
    menu.addItem(nextItem)

    menu.addItem(NSMenuItem.separator())

    if !isWindowHiddenToMenuBar {
      let showWin = NSMenuItem(title: "显示 Fuck Music 主窗口", action: #selector(onShowMainWindow), keyEquivalent: "")
      showWin.target = self
      menu.addItem(showWin)
    }

    let transToggle = NSMenuItem(
      title: "状态栏附带双语译文",
      action: #selector(onToggleTranslation),
      keyEquivalent: ""
    )
    transToggle.target = self
    transToggle.state = showTranslation ? .on : .off
    menu.addItem(transToggle)

    let hideItem = NSMenuItem(title: "隐藏状态栏歌词", action: #selector(onDisableLyrics), keyEquivalent: "")
    hideItem.target = self
    hideItem.isEnabled = isEnabled
    menu.addItem(hideItem)

    menu.addItem(NSMenuItem.separator())

    let quitItem = NSMenuItem(title: "退出 Fuck Music", action: #selector(onQuitApp), keyEquivalent: "q")
    quitItem.target = self
    menu.addItem(quitItem)

    statusItem?.menu = menu
  }

  @objc private func onToggleTranslation() {
    channel.invokeMethod("nativeControl", arguments: ["action": "toggleStatusBarTranslation"])
  }

  @objc private func onTogglePlayPause() {
    channel.invokeMethod("nativeControl", arguments: ["action": "togglePlayPause"])
  }

  @objc private func onPrevious() {
    channel.invokeMethod("nativeControl", arguments: ["action": "previous"])
  }

  @objc private func onNext() {
    channel.invokeMethod("nativeControl", arguments: ["action": "next"])
  }

  @objc private func onShowMainWindow() {
    if let mainWin = window as? MainFlutterWindow {
      mainWin.restoreFromMenuBar()
    } else {
      NSApp.activate(ignoringOtherApps: true)
      if let win = window {
        if win.isMiniaturized {
          win.deminiaturize(nil)
        }
        win.makeKeyAndOrderFront(nil)
      }
      onWindowRestored()
    }
  }

  @objc private func onDisableLyrics() {
    channel.invokeMethod("nativeControl", arguments: ["action": "disableStatusBarLyrics"])
  }

  @objc private func onQuitApp() {
    NSApp.terminate(nil)
  }

  /// macOS 免沙盒一键原地替换重启更新：
  /// 1. 用 ditto 完整解压 .zip（保留符号链接、可执行权限与嵌套 Frameworks）；
  /// 2. 校验解压出的 .app 结构完整并确认目标安装目录可写；
  /// 3. 启动独立脱离进程脚本等待当前进程退出、原子替换（失败自动回滚）、清除隔离属性并重启新版。
  private func performMacSelfUpdate(archivePath: String, result: @escaping FlutterResult) {
    DispatchQueue.global(qos: .userInitiated).async {
      let fm = FileManager.default
      guard fm.fileExists(atPath: archivePath) else {
        DispatchQueue.main.async {
          result(FlutterError(code: "NOT_FOUND", message: "更新包文件不存在", details: nil))
        }
        return
      }

      let stageDir = (NSTemporaryDirectory() as NSString)
        .appendingPathComponent("fm-update-\(UUID().uuidString)")
      do {
        try fm.createDirectory(atPath: stageDir, withIntermediateDirectories: true)
      } catch {
        DispatchQueue.main.async {
          result(FlutterError(code: "STAGE_FAILED", message: "创建临时解压目录失败：\(error.localizedDescription)", details: nil))
        }
        return
      }

      let ditto = Process()
      ditto.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
      ditto.arguments = ["-x", "-k", archivePath, stageDir]
      let errPipe = Pipe()
      ditto.standardError = errPipe
      do {
        try ditto.run()
        ditto.waitUntilExit()
      } catch {
        try? fm.removeItem(atPath: stageDir)
        DispatchQueue.main.async {
          result(FlutterError(code: "UNZIP_FAILED", message: "解压更新包失败：\(error.localizedDescription)", details: nil))
        }
        return
      }

      guard ditto.terminationStatus == 0 else {
        let errText = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        try? fm.removeItem(atPath: stageDir)
        DispatchQueue.main.async {
          result(FlutterError(code: "UNZIP_FAILED", message: "更新包解压异常：\(errText.trimmingCharacters(in: .whitespacesAndNewlines))", details: nil))
        }
        return
      }

      guard let extractedApp = Self.findAppBundle(in: stageDir, fm: fm) else {
        try? fm.removeItem(atPath: stageDir)
        DispatchQueue.main.async {
          result(FlutterError(code: "INVALID_ARCHIVE", message: "更新包内未找到有效的 .app 应用本体", details: nil))
        }
        return
      }

      var targetApp = Bundle.main.bundlePath
      if !targetApp.hasSuffix(".app") || targetApp.hasPrefix("/Volumes/") {
        targetApp = "/Applications/Fuck Music.app"
      }
      var parentDir = (targetApp as NSString).deletingLastPathComponent
      if !fm.isWritableFile(atPath: parentDir) {
        if fm.isWritableFile(atPath: "/Applications") {
          targetApp = "/Applications/Fuck Music.app"
          parentDir = "/Applications"
        } else {
          try? fm.removeItem(atPath: stageDir)
          DispatchQueue.main.async {
            result(FlutterError(code: "NOT_WRITABLE", message: "目标目录无写入权限（\(parentDir)），请手动替换更新", details: nil))
          }
          return
        }
      }

      let scriptPath = (stageDir as NSString).appendingPathComponent("apply_update.sh")
      let scriptContent = """
      #!/bin/sh
      PID="$1"
      NEW_APP="$2"
      TARGET_APP="$3"
      STAGE_DIR="$4"
      ARCHIVE_PATH="$5"
      BACKUP_APP="${TARGET_APP}.old.$$"

      COUNT=0
      while kill -0 "$PID" 2>/dev/null; do
        sleep 0.2
        COUNT=$((COUNT + 1))
        if [ "$COUNT" -ge 75 ]; then
          kill -TERM "$PID" 2>/dev/null || true
          sleep 0.5
          break
        fi
      done

      if [ -d "$TARGET_APP" ]; then
        if ! mv "$TARGET_APP" "$BACKUP_APP"; then
          rm -rf "$STAGE_DIR"
          exit 1
        fi
      fi

      if mv "$NEW_APP" "$TARGET_APP"; then
        xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true
        rm -rf "$BACKUP_APP" "$STAGE_DIR" "$ARCHIVE_PATH"
        open -n "$TARGET_APP"
      else
        if [ -d "$BACKUP_APP" ]; then
          mv "$BACKUP_APP" "$TARGET_APP" 2>/dev/null || true
        fi
        rm -rf "$STAGE_DIR"
        exit 1
      fi
      """

      do {
        try scriptContent.write(toFile: scriptPath, atomically: true, encoding: .utf8)
        try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: scriptPath)
      } catch {
        try? fm.removeItem(atPath: stageDir)
        DispatchQueue.main.async {
          result(FlutterError(code: "SCRIPT_FAILED", message: "准备更新脚本失败：\(error.localizedDescription)", details: nil))
        }
        return
      }

      let updater = Process()
      updater.executableURL = URL(fileURLWithPath: "/usr/bin/nohup")
      updater.arguments = [
        "/bin/sh",
        scriptPath,
        String(ProcessInfo.processInfo.processIdentifier),
        extractedApp,
        targetApp,
        stageDir,
        archivePath,
      ]
      updater.standardInput = FileHandle.nullDevice
      updater.standardOutput = FileHandle.nullDevice
      updater.standardError = FileHandle.nullDevice

      do {
        try updater.run()
      } catch {
        try? fm.removeItem(atPath: stageDir)
        DispatchQueue.main.async {
          result(FlutterError(code: "LAUNCH_FAILED", message: "启动更新替换进程失败：\(error.localizedDescription)", details: nil))
        }
        return
      }

      DispatchQueue.main.async {
        result([
          "status": "restarting",
          "targetPath": targetApp,
        ])
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
          NSApp.terminate(nil)
        }
      }
    }
  }

  private static func findAppBundle(in dir: String, fm: FileManager) -> String? {
    guard let entries = try? fm.contentsOfDirectory(atPath: dir) else { return nil }
    for name in entries where name.hasSuffix(".app") {
      let full = (dir as NSString).appendingPathComponent(name)
      let plist = (full as NSString).appendingPathComponent("Contents/Info.plist")
      let macosDir = (full as NSString).appendingPathComponent("Contents/MacOS")
      if fm.fileExists(atPath: plist) && fm.fileExists(atPath: macosDir) {
        return full
      }
    }
    for name in entries {
      let sub = (dir as NSString).appendingPathComponent(name)
      var isDir: ObjCBool = false
      if fm.fileExists(atPath: sub, isDirectory: &isDir), isDir.boolValue, !name.hasPrefix("__MACOSX") {
        if let found = findAppBundle(in: sub, fm: fm) {
          return found
        }
      }
    }
    return nil
  }
}
