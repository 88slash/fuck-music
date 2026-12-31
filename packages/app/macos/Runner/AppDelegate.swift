import Cocoa
import FlutterMacOS

@main
class AppDelegate: FlutterAppDelegate {
  /// 点击关闭按钮仅隐藏窗口至顶部菜单栏后台继续播放，不直接退出应用（⌘Q 或菜单栏「退出」才会真正退出）
  override func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    return false
  }

  /// 点击 Dock 图标或重新打开应用时，把隐藏到菜单栏的主窗口重新唤起并聚焦
  override func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if !flag {
      if let mainWin = mainFlutterWindow as? MainFlutterWindow {
        mainWin.restoreFromMenuBar()
      } else if let win = sender.windows.first(where: { $0.canBecomeMain }) {
        NSApp.activate(ignoringOtherApps: true)
        win.deminiaturize(nil)
        win.makeKeyAndOrderFront(nil)
      }
    }
    return true
  }

  override func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool {
    return true
  }
}
