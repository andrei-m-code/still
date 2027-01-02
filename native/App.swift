import AppKit
import IOKit.pwr_mgt
import UniformTypeIdentifiers
import UserNotifications
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate,
  WKScriptMessageHandler, WKScriptMessageHandlerWithReply, UNUserNotificationCenterDelegate
{
  var window: NSWindow!
  var web: WKWebView!
  let runs = Runs()
  let connect = Connect()
  var dragRects: [NSRect] = []
  var busyCount = 0
  /// What the question before quitting says, from the page: it knows the language and the number's plural.
  var busyWords: [String: String] = [:]
  lazy var titles: [String: String] = (try? Data(contentsOf: Paths.titles)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: String] } ?? [:]
  var pageReady = false
  var pendingOpen: String?
  /// An invite link opened before the page could take it.
  /// The new version, fetched and checked, that takes this app's place when it quits.
  var update: Update.Ready?

  // MARK: lifecycle

  func applicationDidFinishLaunching(_ n: Notification) {
    if Paths.custom == nil, let bid = Bundle.main.bundleIdentifier,
       let other = NSRunningApplication.runningApplications(withBundleIdentifier: bid)
         .first(where: { $0 != .current && $0.activationPolicy == .regular }) { // a hidden test copy doesn't count
      other.activate()
      exit(0) // not terminate: quitting ends every session on this Mac, and those are the other copy's
    }
    Env.shared.resolve()
    buildMenu()
    buildWindow()
    UNUserNotificationCenter.current().delegate = self
    runs.eval = { [weak self] js in self?.web.evaluateJavaScript(js, completionHandler: nil) }
    connect.event = { [weak self] host, name, json in self?.js("__still.remote(\(lit(host)),\(lit(name)),\(json))") }
    connect.frame = { [weak self] run, type, payload in self?.runs.remote(run, type, payload) }
    connect.serveEarly()
    connect.watchNetwork()
    let system = NSWorkspace.shared.notificationCenter
    system.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [weak self] _ in self?.connect.sleep() }
    // The screens waking says it as well: were the one missed, this Mac would stay offline.
    for woke in [NSWorkspace.didWakeNotification, NSWorkspace.screensDidWakeNotification] {
      system.addObserver(forName: woke, object: nil, queue: .main) { [weak self] _ in self?.connect.wake() }
    }

    if debug { installDebugHooks() }

    NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] e in
      guard let self, e.window === self.window, let v = self.window.contentView else { return e }
      let p = e.locationInWindow
      let css = NSPoint(x: p.x, y: v.bounds.height - p.y)
      if self.dragRects.contains(where: { $0.contains(css) }) {
        if e.clickCount == 2 {
          let action = UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") ?? "Maximize"
          if action == "Minimize" { self.window.performMiniaturize(nil) } else { self.window.performZoom(nil) }
        } else {
          self.window.performDrag(with: e)
        }
        return nil
      }
      return e
    }
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if hidden { return false }
    if !flag { window.makeKeyAndOrderFront(nil) }
    return true
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    // Quitting ends what Still runs on this Mac, and the next launch brings it back. An agent in the middle of
    // something is what loses by that, so it is what is asked about.
    if !hidden && busyCount > 0 && update?.unasked != true && !UserDefaults.standard.bool(forKey: "quitUnasked") {
      let a = NSAlert()
      a.messageText = busyWords["title"] ?? ""
      a.informativeText = busyWords["text"] ?? ""
      a.addButton(withTitle: busyWords["quit"] ?? "Quit")
      a.addButton(withTitle: busyWords["cancel"] ?? "Cancel")
      a.showsSuppressionButton = true
      if let again = busyWords["again"] { a.suppressionButton?.title = again }
      if a.runModal() != .alertFirstButtonReturn {
        update?.reopen = false
        return .terminateCancel
      }
      if a.suppressionButton?.state == .on { UserDefaults.standard.set(true, forKey: "quitUnasked") }
    }
    // The page saves a moment after a change, so the last one may still wait there. It is told to write it now, and
    // the sessions end once that is on disk, or half a second from now whatever became of it: quitting never waits
    // on the page.
    let until = DispatchTime.now() + 0.5
    var left = false
    let leave = { [self] in
      if left { return }
      left = true
      let landed = DispatchSemaphore(value: 0)
      saves.async { landed.signal() }  // behind the save the page sent, if it sent one
      _ = landed.wait(timeout: until)
      endSessions()
      NSApp.reply(toApplicationShouldTerminate: true)
    }
    web.evaluateJavaScript("window.__still.flush()") { _, _ in leave() }
    DispatchQueue.main.asyncAfter(deadline: until, execute: leave)
    return .terminateLater
  }

  func applicationWillTerminate(_ n: Notification) {
    Ask.stopAll()
    runs.detachAll()
    connect.closeAll()
    if let update { Update.install(update) }
  }

  /// Hangs up every run on this Mac and waits for them to end, killing what stays. The page hears nothing of it,
  /// so it still takes those runs for running, and brings them back at the next launch.
  func endSessions() {
    let left = DispatchGroup()  // what others started on this Mac ends at the same time
    DispatchQueue.global().async(group: left) { [self] in connect.server.leave(ending: true) }
    defer { left.wait() }
    runs.detachAll()
    var ids = runs.liveIds()
    for id in ids { runs.signal(id, SIGHUP); runs.signal(id, SIGTERM) }
    for _ in 0..<40 where !ids.isEmpty { usleep(50_000); ids = runs.liveIds() }
    for id in ids { runs.signal(id, SIGKILL) }
  }

  // MARK: window

  func buildWindow() {
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1320, height: 840),
                      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                      backing: .buffered, defer: false)
    window.titlebarAppearsTransparent = true
    window.titleVisibility = .hidden
    window.title = "Still"
    window.minSize = NSSize(width: 760, height: 460)
    window.isReleasedWhenClosed = false
    window.delegate = self
    window.tabbingMode = .disallowed
    window.backgroundColor = NSColor(name: nil) { ap in
      ap.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor(srgbRed: 0.09, green: 0.098, blue: 0.106, alpha: 1)
        : NSColor(srgbRed: 0.988, green: 0.988, blue: 0.98, alpha: 1)
    }
    // A hidden test copy shares the app's defaults: it starts where the user's window is, but never saves
    // its own frame over it.
    // AppKit restores a frame saved on another display onto the main one, also when the autosave name is
    // set. So the saved frame is read first and put back last, when its display is still there to show
    // the title bar.
    let saved = (UserDefaults.standard.string(forKey: "NSWindow Frame StillMain") ?? "").split(separator: " ").prefix(4).compactMap { Double($0) }
    if !window.setFrameUsingName("StillMain") { window.center() }
    if !hidden { window.setFrameAutosaveName("StillMain") }
    if saved.count == 4 {
      let r = NSRect(x: saved[0], y: saved[1], width: saved[2], height: saved[3])
      if r != window.frame, NSScreen.screens.contains(where: { $0.visibleFrame.contains(NSPoint(x: r.midX, y: r.maxY - 14)) }) {
        window.setFrame(r, display: false)
      }
    }

    let vibrancy = NSVisualEffectView()
    vibrancy.material = .sidebar
    vibrancy.blendingMode = .behindWindow
    vibrancy.state = .followsWindowActiveState
    window.contentView = vibrancy

    let ucc = WKUserContentController()
    ucc.addScriptMessageHandler(self, contentWorld: .page, name: "rpc")
    ucc.add(self, name: "still")
    ucc.addUserScript(WKUserScript(source: bootScript(), injectionTime: .atDocumentStart, forMainFrameOnly: true))
    // What is typed stays as typed, whatever System Settings says for other apps: a word corrected, a capital put in, a --
    // made a dash or a quote curled breaks a command. For this process alone, so nothing is written down.
    var said = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)
    for k in ["WebAutomaticSpellingCorrection", "WebAutomaticDashSubstitution", "WebAutomaticQuoteSubstitution", "NSAutomaticCapitalization", "NSAutomaticPeriodSubstitution"] { said[k + "Enabled"] = false }
    UserDefaults.standard.setVolatileDomain(said, forName: UserDefaults.argumentDomain)
    let cfg = WKWebViewConfiguration()
    cfg.userContentController = ucc
    cfg.setURLSchemeHandler(ImageScheme(), forURLScheme: "still-img")
    cfg.suppressesIncrementalRendering = true
    if debug { cfg.preferences.setValue(true, forKey: "developerExtrasEnabled") }
    let w = DropWebView(frame: vibrancy.bounds, configuration: cfg)
    // Files and folders dropped from Finder go to the page, which decides by what is under the pointer.
    w.onDrop = { [weak self] items, pt in
      guard let self = self, let data = try? JSONSerialization.data(withJSONObject: items), let json = String(data: data, encoding: .utf8) else { return }
      self.js("__still.drop(\(json), \(pt.x), \(pt.y))")
    }
    w.onOver = { [weak self] pt in self?.js("__still.over(\(pt?.x ?? -1), \(pt?.y ?? -1))") }
    w.onFirstClick = { [weak self] pt in self?.js("__still.clicked(\(pt.x), \(pt.y))") }
    web = w
    web.autoresizingMask = [.width, .height]
    web.setValue(false, forKey: "drawsBackground")
    if debug, #available(macOS 13.3, *) { web.isInspectable = true }
    web.navigationDelegate = self
    web.uiDelegate = self
    web.allowsMagnification = false
    vibrancy.addSubview(web)
    web.loadFileURL(Paths.ui.appendingPathComponent("index.html"), allowingReadAccessTo: Paths.ui)
    if hidden {
      // Transparent and click-through, but floating so it is never occluded: WebKit stops
      // rendering frames in covered windows.
      window.alphaValue = 0
      window.ignoresMouseEvents = true
      window.level = .floating
      window.collectionBehavior = [.transient, .ignoresCycle, .canJoinAllSpaces]
      window.orderFrontRegardless()
    } else {
      window.makeKeyAndOrderFront(nil)
    }
    placeTrafficLights()
  }

  func bootScript() -> String {
    // A file that isn't UTF-8 still goes to the page, as far as it reads: empty would say there is none, and the
    // page would save over it.
    let ws = (try? Data(contentsOf: Paths.workspace)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    var voice = false
    if #available(macOS 26, *) { voice = true }
    let boot: [String: Any] = [
      "ws": ws, "home": Paths.home, "worker": Paths.worker, "runs": Paths.runs.path, "shell": Env.shared.shell,
      "version": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0",
      "debug": debug, "langs": Locale.preferredLanguages, "voice": voice,
    ]
    let d = try! JSONSerialization.data(withJSONObject: boot)
    return "window.__STILL_BOOT__=\(String(decoding: d, as: UTF8.self));"
  }

  /// Centers the traffic lights in the 44 px sidebar header.
  func placeTrafficLights() {
    guard !window.styleMask.contains(.fullScreen),
          let close = window.standardWindowButton(.closeButton),
          let mini = window.standardWindowButton(.miniaturizeButton),
          let zoom = window.standardWindowButton(.zoomButton),
          let container = close.superview?.superview else { return }
    let bar: CGFloat = 44, h = close.frame.height
    let top = ((bar - h) / 2).rounded()
    var r = container.frame
    r.size.height = h + top
    r.origin.y = window.frame.height - r.size.height
    container.frame = r
    let gap = mini.frame.origin.x - close.frame.origin.x
    for (i, b) in [close, mini, zoom].enumerated() { b.setFrameOrigin(NSPoint(x: 18 + CGFloat(i) * gap, y: b.frame.origin.y)) }
  }

  // The red button closes Still altogether, sessions and all, as Quit does. Through terminate, so Cancel keeps
  // the window.
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    NSApp.terminate(nil)
    return false
  }
  func windowDidResize(_ n: Notification) { placeTrafficLights() }
  func windowDidEndLiveResize(_ n: Notification) { placeTrafficLights() }
  func windowDidEnterFullScreen(_ n: Notification) { js("__still.fullscreen(true)") }
  func windowDidExitFullScreen(_ n: Notification) { placeTrafficLights(); js("__still.fullscreen(false)") }
  func windowDidBecomeKey(_ n: Notification) { placeTrafficLights(); js("__still.focus(true)") }
  func windowDidResignKey(_ n: Notification) { js("__still.focus(false)") }

  func js(_ s: String) { if pageReady { web.evaluateJavaScript(s, completionHandler: nil) } }

  // MARK: menu

  /// The menu bar's titles, in the language the page speaks. It says them once it is up, and they are kept for the
  /// next launch, whose menu is there before the page.
  func buildMenu() {
    let main = NSMenu()
    func say(_ t: String) -> String { titles[t] ?? t }
    func sub(_ title: String, _ items: [NSMenuItem]) {
      let title = say(title)
      let it = NSMenuItem(title: title, action: nil, keyEquivalent: "")
      let m = NSMenu(title: title)
      items.forEach { m.addItem($0) }
      it.submenu = m
      main.addItem(it)
    }
    func item(_ t: String, _ a: Selector?, _ k: String = "", _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
      let i = NSMenuItem(title: say(t), action: a, keyEquivalent: k)
      i.keyEquivalentModifierMask = mods
      return i
    }
    func cmd(_ t: String, _ name: String) -> NSMenuItem {
      let i = NSMenuItem(title: say(t), action: #selector(menuCommand(_:)), keyEquivalent: "")
      i.representedObject = name
      i.target = self
      return i
    }
    sub("Still", [
      cmd("About Still", "about"),
      cmd("Check for Updates…", "checkUpdates"),
      .separator(),
      { let i = cmd("Settings…", "settings"); i.keyEquivalent = ","; return i }(),
      .separator(),
      item("Hide Still", #selector(NSApplication.hide(_:)), "h"),
      item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
      item("Show All", #selector(NSApplication.unhideAllApplications(_:))),
      .separator(),
      item("Quit Still", #selector(NSApplication.terminate(_:)), "q"),
    ])
    sub("File", [cmd("Open Workspace…", "openFolder"), .separator(), cmd("Quick Open File…", "quickOpen")])
    sub("Edit", [
      item("Undo", Selector(("undo:")), "z"), item("Redo", Selector(("redo:")), "z", [.command, .shift]), .separator(),
      item("Cut", #selector(NSText.cut(_:)), "x"), item("Copy", #selector(NSText.copy(_:)), "c"),
      item("Paste", #selector(NSText.paste(_:)), "v"), item("Select All", #selector(NSText.selectAll(_:)), "a"),
    ])
    sub("View", [cmd("Command Palette…", "palette"), cmd("Search or Ask…", "findSession"), .separator(),
                 cmd("Sessions", "modeSessions"), cmd("Files", "modeFiles"), cmd("Changes", "modeChanges"), .separator(),
                 cmd("Toggle Sidebar", "toggleSidebar"), .separator(),
                 item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])])
    let windowMenu: [NSMenuItem] = [item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
                                    item("Zoom", #selector(NSWindow.performZoom(_:))), .separator(),
                                    item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:)))]
    sub("Window", windowMenu)
    NSApp.mainMenu = main
    NSApp.windowsMenu = main.items.last?.submenu
  }

  @objc func menuCommand(_ sender: NSMenuItem) {
    guard let name = sender.representedObject as? String else { return }
    window.makeKeyAndOrderFront(nil)
    js("__still.menu(\(lit(name)))")
  }

  // MARK: navigation

  func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    if let u = a.request.url, u.isFileURL, u.path.hasPrefix(Paths.ui.path) { decisionHandler(.allow); return }
    if let u = a.request.url, ["http", "https"].contains(u.scheme?.lowercased() ?? "") { NSWorkspace.shared.open(u) }
    decisionHandler(.cancel)
  }

  func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
    pageReady = true
    if let sid = pendingOpen { pendingOpen = nil; js("__still.open(\(lit(sid)))") }
  }

  func webViewWebContentProcessDidTerminate(_ w: WKWebView) {
    // The renderer died; workers are untouched. Reload and reattach.
    pageReady = false
    runs.detachAll()
    connect.detachAll()
    // The new page takes Keep Awake for off until it says otherwise, so a hold of the old one's would never end.
    keepAwake(false, display: false, lid: false, linger: false)
    if #available(macOS 26, *) { Task { _ = try? await Voice.answer("voice.cancel", lang: "") { _ in } } }
    // The page starts from the workspace as it is saved now, not as it was when the app launched.
    let ucc = w.configuration.userContentController
    ucc.removeAllUserScripts()
    ucc.addUserScript(WKUserScript(source: bootScript(), injectionTime: .atDocumentStart, forMainFrameOnly: true))
    w.reload()
  }

  // MARK: notifications

  func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
    if let sid = r.notification.request.content.userInfo["sid"] as? String {
      NSApp.activate(ignoringOtherApps: true)
      window.makeKeyAndOrderFront(nil)
      if pageReady { js("__still.open(\(lit(sid)))") } else { pendingOpen = sid }
    }
    done()
  }

  func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification,
                              withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
    done(NSApp.isActive ? [] : [.banner, .sound])
  }

  // MARK: bridge: fire-and-forget

  func userContentController(_ ucc: WKUserContentController, didReceive m: WKScriptMessage) {
    guard let b = m.body as? [String: Any], let k = b["m"] as? String else { return }
    let a = b["a"] as? [String: Any] ?? [:]
    let id = a["id"] as? String ?? ""
    if connect.has(id) {  // a run on a server: the same messages, sent there
      switch k {
      case "w": if let s = a["d"] as? String { connect.send(id, "i", Data(s.utf8)) }
      case "wa": if let s = a["d"] as? String { connect.send(id, "a", Data(s.utf8)) }
      case "wb": if let s = a["d"] as? String { connect.send(id, "i", Data(s.unicodeScalars.map { UInt8(truncatingIfNeeded: $0.value) })) }
      case "resize": connect.send(id, "r", Runs.size(a["cols"] as? Int ?? 80, a["rows"] as? Int ?? 24))
      case "nudge": connect.send(id, "n")
      case "detach": connect.detach(id)
      default: break
      }
      return
    }
    switch k {
    case "w", "wa": if let s = a["d"] as? String { runs.write(id, Data(s.utf8)) }
    case "wb": if let s = a["d"] as? String { runs.write(id, Data(s.unicodeScalars.map { UInt8(truncatingIfNeeded: $0.value) })) }
    case "resize": runs.resize(id, cols: a["cols"] as? Int ?? 80, rows: a["rows"] as? Int ?? 24)
    case "nudge": runs.nudge(id)
    case "answer": runs.answer(id, a["ask"] as? String ?? "", code: a["code"] as? Int ?? 0, out: a["out"] as? String ?? "", err: a["err"] as? String ?? "")
    case "detach": runs.detach(id)
    case "drag": dragRects = (a["r"] as? [[Double]] ?? []).compactMap { $0.count == 4 ? NSRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) : nil }
    case "busy": busyCount = a["n"] as? Int ?? 0; busyWords = a["words"] as? [String: String] ?? [:]
    case "titles":
      guard let words = a["words"] as? [String: String], words != titles else { return }
      titles = words
      buildMenu()
      if let d = try? JSONSerialization.data(withJSONObject: words) { try? d.write(to: Paths.titles, options: .atomic) }
    case "awake": keepAwake(a["on"] as? Bool ?? false, display: a["display"] as? Bool ?? false, lid: a["lid"] as? Bool ?? false, linger: a["linger"] as? Bool ?? false)
    case "badge": NSApp.dockTile.badgeLabel = (a["n"] as? Int ?? 0) > 0 ? String(a["n"] as! Int) : nil
    default: break
    }
  }

  // MARK: keep awake

  private var awake: NSObjectProtocol?
  private var awakeDisplay = false
  private var lidHold: IOPMAssertionID = 0
  private var letGo: DispatchWorkItem?

  private let saves = DispatchQueue(label: "app.still.saves", qos: .utility)
  private var saved = false  // whether this launch has saved the workspace: the saves queue's alone
  /// Requests that read the disk or run a program, a few at a time: the page asks about every open folder at once
  /// when Still comes to the front, and each program waited for holds threads of its own (`run`).
  private let work: OperationQueue = {
    let q = OperationQueue()
    q.maxConcurrentOperationCount = 8
    q.qualityOfService = .userInitiated
    return q
  }()

  /// Requests that wait for the internet, for minutes when it is bad. They have a queue of their own, or a few of them
  /// would keep the files, the sessions and Git of this Mac waiting.
  private let far: OperationQueue = {
    let q = OperationQueue()
    q.maxConcurrentOperationCount = 8
    q.qualityOfService = .userInitiated
    return q
  }()

  /// Holds off the Mac's idle sleep, and with `display` keeps the screen on too (so it doesn't lock by itself).
  /// With `lid` it also holds off system sleep itself, as `caffeinate -s` does: closing the lid then turns the
  /// screen off and leaves the Mac running. macOS honors that on power only; on battery the lid still sleeps it.
  /// With `linger` it lets go half a minute later, so a pause between an agent's turns is no chance to fall asleep.
  func keepAwake(_ on: Bool, display: Bool, lid: Bool, linger: Bool) {
    letGo?.cancel(); letGo = nil
    let end = { [weak self] in
      guard let self else { return }
      if let t = self.awake { ProcessInfo.processInfo.endActivity(t) }
      self.awake = nil
      if self.lidHold != 0 { IOPMAssertionRelease(self.lidHold); self.lidHold = 0 }
    }
    if on {
      if awake != nil && display == awakeDisplay && lid == (lidHold != 0) { return }
      end()
      awakeDisplay = display
      awake = ProcessInfo.processInfo.beginActivity(options: display ? [.idleSystemSleepDisabled, .idleDisplaySleepDisabled] : .idleSystemSleepDisabled, reason: "Keep Awake")
      if lid {
        var id: IOPMAssertionID = 0
        if IOPMAssertionCreateWithName(kIOPMAssertionTypePreventSystemSleep as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn), "Keep Awake with the lid closed" as CFString, &id) == kIOReturnSuccess { lidHold = id }
      }
    } else if linger {
      let later = DispatchWorkItem(block: end)
      letGo = later
      DispatchQueue.main.asyncAfter(deadline: .now() + 30, execute: later)
    } else { end() }
  }

  // MARK: bridge: requests

  func userContentController(_ ucc: WKUserContentController, didReceive m: WKScriptMessage,
                             replyHandler: @escaping (Any?, String?) -> Void) {
    guard let b = m.body as? [String: Any], let k = b["m"] as? String else { replyHandler(nil, "Bad request"); return }
    let a = b["a"] as? [String: Any] ?? [:]
    let reply: (Any) -> Void = { v in
      // Encoded where the answer was made: a file or a diff is megabytes, and the main thread has keys to pass on.
      let d = (try? JSONSerialization.data(withJSONObject: v, options: [.fragmentsAllowed])) ?? Data("null".utf8)
      let json = String(decoding: d, as: UTF8.self)
      DispatchQueue.main.async { replyHandler(json, nil) }
    }
    let fail: (String) -> Void = { e in DispatchQueue.main.async { replyHandler(nil, e) } }
    let bg: (@escaping () throws -> Any) -> Void = { f in
      self.work.addOperation {
        do { reply(try f()) } catch { fail("\(error)") }
      }
    }
    let net: (@escaping () throws -> Any) -> Void = { f in
      self.far.addOperation {
        do { reply(try f()) } catch { fail("\(error)") }
      }
    }
    let s = { (key: String) in a[key] as? String ?? "" }

    // A request that names a server is that server's to answer.
    if let host = a["host"] as? String, !host.isEmpty, !k.hasPrefix("connect.") {
      connect.rpc(host, k, a, reply: reply, fail: fail)
      return
    }

    switch k {
    case "connect.join": connect.join(link: s("link"), name: s("name"), email: s("email"), reply: reply, fail: fail)
    case "connect.open":
      if a["cloud"] as? Bool == true { connect.open(computer: s("host"), reply: reply, fail: fail) }
      else { connect.open(host: s("host"), addrs: a["addrs"] as? [String] ?? [], device: s("device"), reply: reply, fail: fail) }
    case "cloud.signin": connect.cloudSignIn(url: s("url"), email: s("email"), password: s("password"), reply: reply, fail: fail)
    case "cloud.browser":
      // A hidden copy opens nothing on anyone's screen: whoever tests it finds the page in its log.
      connect.cloudBrowser(url: s("url"), open: { u in if hidden { NSLog("open %@", u.absoluteString) } else { NSWorkspace.shared.open(u) } },
                           reply: { r in if !hidden { NSApp.activate(ignoringOtherApps: true) }; reply(r) }, fail: fail)
    case "cloud.calloff": connect.cloudCallOff(); reply(true)
    case "cloud.offer": connect.cloudOffer(url: s("url"), reply: reply, fail: fail)
    case "cloud.here": connect.cloudHere(url: s("url"), id: s("id"), os: s("os"), version: s("version"), test: hidden, reply: reply)
    case "cloud.computers": connect.cloudComputers(reply: reply, fail: fail)
    case "cloud.changes": connect.cloudChanges(since: s("since"), reply: reply, fail: fail)
    case "cloud.signout": connect.cloudSignOut(reply: reply)
    case "cloud.link": connect.cloudLink(reply: reply, fail: fail)
    case "cloud.unlink": connect.cloudUnlink(id: s("id"), reply: reply, fail: fail)
    case "cloud.contacts": connect.cloudContacts(email: s("email"), reply: reply, fail: fail)
    case "cloud.share": connect.cloudShare(a["on"] as? Bool ?? false, reply: reply, fail: fail)
    case "cloud.people": connect.cloudPeople(s("act"), id: s("id"), email: s("email"), name: s("name"), on: a["on"] as? Bool ?? false, reply: reply, fail: fail)
    case "connect.forget": connect.forget(host: s("host")); reply(true)
    case "ws.save":
      let json = s("json")
      saves.async { // one at a time, so an older save never lands on a newer one
        // A launch's first save lands on what the last one left. A file this Still can't read (damaged, or a newer
        // Still's) is written over only when its user says to start over, and is kept beside it even then.
        if !self.saved, let d = try? Data(contentsOf: Paths.workspace), !d.isEmpty,
           ((try? JSONSerialization.jsonObject(with: d)) as? [String: Any])?["v"] as? Int != 1 {
          let kept = Paths.support.appendingPathComponent("workspace.unreadable.json")
          try? FileManager.default.removeItem(at: kept)
          try? FileManager.default.copyItem(at: Paths.workspace, to: kept)
        }
        self.saved = true
        do {
          try Data(json.utf8).write(to: Paths.workspace, options: .atomic)
          chmod(Paths.workspace.path, 0o600)
          reply(true)
        } catch { fail(error.localizedDescription) } // a full disk, say: the old file is still whole
      }
    case "env":
      Env.shared.whenReady {
        let claude: Any = Env.shared.which("claude") ?? NSNull(), git: Any = Env.shared.which("git") ?? NSNull()
        let codex: Any = Env.shared.which("codex") ?? NSNull(), agy: Any = Env.shared.which("agy") ?? NSNull()
        // The user's Claude theme, so Still can keep its variant while matching light or dark.
        let cfg = (try? Data(contentsOf: URL(fileURLWithPath: Paths.home + "/.claude/settings.json")))
          .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        let theme: Any = cfg?["theme"] as? String ?? NSNull()
        reply(["shell": Env.shared.shell, "claude": claude, "codex": codex, "agy": agy, "git": git, "claudeTheme": theme, "codexOpen": Codex.open()])
      }
    case "run.spawn":
      let id = s("id"), cwd = s("cwd")
      let argv = a["argv"] as? [String] ?? []
      let cols = a["cols"] as? Int ?? 100, rows = a["rows"] as? Int ?? 30
      let envKind = s("env")
      let extra = a["extra"] as? [String: String] ?? [:]
      Env.shared.whenReady {
        bg {
          var env = envKind == "login" ? Env.shared.base : Env.shared.full
          env["TERM"] = "xterm-256color"
          env["COLORTERM"] = "truecolor"
          env["TERM_PROGRAM"] = "Still"
          env["TERM_PROGRAM_VERSION"] = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
          for (k, v) in extra { env[k] = v }
          // Its agent may ask Still for something, by the name of the worker.
          if a["asks"] as? Bool == true { env["PATH"] = (env["PATH"] ?? "/usr/bin:/bin") + ":" + (Paths.worker as NSString).deletingLastPathComponent }
          var av = argv
          if let first = av.first, !first.hasPrefix("/") {
            guard let p = Env.shared.which(first) else { throw Fail("\(first) was not found on your PATH") }
            av[0] = p
          }
          return try self.runs.spawn(id: id, cwd: cwd, argv: av, cols: cols, rows: rows, env: env)
        }
      }
    case "run.attach": reply(runs.attach(s("id")))
    case "connector.make": bg { try Connectors.make(s("id"), note: s("note"), instructions: a["instructions"] as? String) }
    case "connector.list": bg { Connectors.list() }
    case "connector.chats": bg { try Connectors.chats(note: s("note"), readmes: a["readmes"] as? [String: String] ?? [:]) }
    case "connector.keep": let set = a["set"] as? [String: String] ?? [:]; bg { try Connectors.keep(s("id"), s("account"), set) }
    case "connector.use": let args = a["args"] as? [String] ?? []; Env.shared.whenReady { net { try Connectors.use(s("id"), s("account"), args, key: s("key")) } }
    case "connector.stop": bg { Connectors.stop(s("key")) }
    case "connector.rename": bg { try Connectors.rename(s("id"), s("to")) }
    case "connector.remove": bg { try Connectors.remove(s("id")) }
    case "auto.make": bg { try Automations.make(s("id"), note: s("note")) }
    case "auto.list": bg { Automations.list() }
    case "auto.write": bg { try Automations.write(s("id"), s("name"), s("text")) }
    case "auto.print": let use = a["use"] as? [String] ?? []; let rest = a["rest"] as? Bool ?? false; bg { try Automations.print(s("id"), use: use, rest: rest) }
    case "auto.real": let paths = a["paths"] as? [String] ?? []; bg { Automations.real(paths) }
    case "auto.begin": let files = a["files"] as? String; bg { try Automations.begin(s("id"), s("run"), s("input"), files: files) }
    case "auto.state": let back = a["back"] as? Bool ?? false; bg { try Automations.state(s("id"), run: s("run"), back: back) }
    case "auto.files":
      let names = a["names"] as? [String] ?? [], inside = a["inside"] as? Bool ?? false, gone = a["gone"] as? Bool ?? false, take = a["take"] as? [String: Any] ?? [:]
      bg { try Automations.files(s("id"), folder: s("folder"), key: s("key"), names: names, inside: inside, gone: gone, take: take) }
    case "auto.beat": DispatchQueue.main.asyncAfter(deadline: .now() + 5) { reply(true) } // a page out of sight has slow timers, but hears answers
    case "auto.clear": let keep = a["keep"] as? [String] ?? []; bg { try Automations.clear(s("id"), keep: keep) }
    case "auto.remove": bg { try Automations.remove(s("id")) }
    case "run.signal":
      runs.signal(s("id"), Int32(a["sig"] as? Int ?? Int(SIGHUP)))
      reply(true)
    case "run.status":
      let ids = a["ids"] as? [String] ?? [], attached = runs.attached
      bg { self.runs.status(ids, attached: attached) }
    case "run.history":
      let id = s("id"), max = a["max"] as? Int ?? (4 << 20)
      bg { self.runs.history(id, max: max) }
    case "run.plugin":
      let id = s("id"), mcp = s("mcp"), rule = s("rule")
      bg { self.runs.plugin(id, mcp: mcp, rule: rule) }
    case "run.delete":
      let ids = a["ids"] as? [String] ?? []
      bg { self.runs.deleteHistory(ids); return true }
    case "run.bytes": bg { self.runs.historyBytes() }
    case "fs.list":
      let p = s("path"), top = a["top"] as? String
      bg { FS.list(p, top: top) }
    case "fs.read":
      let p = s("path"), max = a["max"] as? Int ?? (2 << 20)
      bg { FS.read(p, max: max) }
    case "fs.bytes": let p = s("path"), max = a["max"] as? Int ?? 0; bg { FS.bytes(p, max: max) }
    case "fs.stat": let p = s("path"); bg { FS.statInfo(p) }
    case "fs.write":
      guard let text = a["text"] as? String else { replyHandler(nil, "Bad request"); return }
      let p = s("path"), mtime = a["mtime"] as? Double
      bg { FS.write(p, text: text, mtime: mtime) }
    case "claude.chat": let p = s("path"), from = a["from"] as? Int ?? 0; bg { Chat.read(p, from: from) }
    case "session.chat": // of a session here; one on a server is asked of that server
      let kind = s("kind"), id = s("id"), from = a["from"] as? Int ?? 0, tail = a["tail"] as? Int ?? 0
      Env.shared.whenReady { bg { Chat.session(kind: kind, id: id, from: from, tail: min(tail, 8 << 20)) } }
    case "claude.usage": bg { ClaudeUsage.cached() }
    case "claude.usage.refresh": Env.shared.whenReady { net { ClaudeUsage.fetch() } }
    case "codex.usage": Env.shared.whenReady { bg { Codex.usage() } }
    case "codex.account": Env.shared.whenReady { net { Codex.account() } }
    case "codex.usage.history": Env.shared.whenReady { bg { Codex.history() } }
    case "codex.models": Env.shared.whenReady { bg { Codex.models() } }
    case "agent.defaults": let kind = s("kind"); Env.shared.whenReady { bg { kind == "codex" ? Codex.defaults() : kind == "agy" ? Antigravity.defaults() : Codex.claudeDefaults() } }
    case "codex.session": let id = s("id"); Env.shared.whenReady { bg { Codex.session(id) } }
    case "agy.usage": Env.shared.whenReady { net { Antigravity.usage() } }
    case "agy.models": Env.shared.whenReady { net { Antigravity.models() } }
    case "agy.session": let id = s("id"); bg { Antigravity.session(id) }
    case "agent.commands": let kind = s("kind"), cwd = s("cwd"); Env.shared.whenReady { net { Slash.list(kind, cwd: cwd) } } // of a session here, as above
    case "ai.stop": Ask.stop(s("id")); reply(true)
    case "ai.ask": let id = s("id"), kind = s("kind"), model = s("model"), effort = s("effort"), system = s("system"), prompt = s("prompt"); Env.shared.whenReady { net { try Ask.ask(id, kind, model: model, effort: effort, system: system, prompt: prompt) } }
    case "fs.real": let p = s("path"); bg { FS.real(p) }
    case "fs.walk": let p = s("path"); bg { FS.walk(p) }
    case "git.info": let p = s("path"); Env.shared.whenReady { bg { Git.info(p) } }
    case "git.status": let p = s("path"); Env.shared.whenReady { bg { Git.status(p) } }
    case "git.diff": let p = s("root"), f = s("path"), kind = s("kind"); Env.shared.whenReady { bg { Git.diff(p, f, kind) } }
    case "git.act": let p = s("root"); Env.shared.whenReady { (["fetch", "pull", "push"].contains(s("op")) ? net : bg) { Git.act(p, a) } }
    case "ports":
      let pids = a["pids"] as? [String: Int] ?? [:]
      let skip = Set(a["skipRoot"] as? [String] ?? [])
      bg { Ports.scan(pids, skipRoot: skip) }
    case "procs.below": let pids = a["pids"] as? [String: Int] ?? [:]; bg { pids.isEmpty ? [:] as [String: Any] : Procs.below(pids) }
    case "procs.talk": let kind = s("kind"), pids = a["pids"] as? [Int] ?? []; Env.shared.whenReady { bg { Chat.whose(kind, pids) } }
    case "shells.busy": let pids = a["pids"] as? [String: Int] ?? [:]; bg { Ports.busy(Array(pids.values)) }
    case "claude.agents":
      Env.shared.whenReady {
        bg {
          guard let c = Env.shared.which("claude") else { return [] as [Any] }
          let r = run(c, ["agents", "--json"], cwd: NSHomeDirectory(), timeout: 10)
          let parsed: Any? = try? JSONSerialization.jsonObject(with: r.out)
          return parsed ?? ([] as [Any])
        }
      }
    case "claude.transcript": let id = s("id"); bg { Chat.claude(id) ?? NSNull() as Any }
    case "chat.tail": let id = s("id"); bg { Chat.claude(id).map(Chat.tail) ?? "" }
    case "chat.keep":
      let id = s("id"), cwd = s("cwd"), text = s("text")
      bg { try Chat.keep(id, cwd: cwd, text: text); return true }
    case "login.get": bg { Login.state }
    case "login.set": bg { try Login.set(a["on"] as? Bool ?? false) }
    case "update.check": net { try Update.newer().map { ["version": $0.version] } ?? NSNull() as Any }
    case "update.fetch", "update.install": // answered once the new version is here; to install it, Still then quits, which may still ask
      Update.queue.async {
        do {
          var new = try Update.fetch(DispatchQueue.main.sync { self.update })
          new.reopen = k == "update.install"
          new.behind = a["behind"] as? Bool ?? false
          new.unasked = a["unasked"] as? Bool ?? false
          reply(["version": new.version])
          DispatchQueue.main.async { self.update = new; if new.reopen { NSApp.terminate(nil) } }
        } catch { fail("\(error)") }
      }
    case "dialog.folder":
      if hidden { reply(NSNull()); return }
      let p = NSOpenPanel()
      p.canChooseDirectories = true
      p.canChooseFiles = false
      p.allowsMultipleSelection = false
      p.canCreateDirectories = true
      if let ok = a["ok"] as? String { p.prompt = ok }
      p.message = s("message")
      if let d = a["dir"] as? String { p.directoryURL = URL(fileURLWithPath: d) }
      p.beginSheetModal(for: window) { r in
        if r == .OK, let u = p.url { reply(FS.real(u.path)) } else { reply(NSNull()) }
      }
    case "dialog.files":
      if hidden { reply(NSNull()); return }
      let p = NSOpenPanel()
      p.canChooseDirectories = true
      p.allowsMultipleSelection = true
      p.message = s("message")
      p.beginSheetModal(for: window) { r in reply(r == .OK ? p.urls.map { ["path": $0.path, "dir": $0.hasDirectoryPath] as [String: Any] } : NSNull()) }
    case "attach":
      guard let data = Data(base64Encoded: s("data")) else { replyHandler(nil, "Bad request"); return }
      let name = s("name")
      bg { do { return ["path": try Attached.keep(data, name: name)] } catch { return ["error": error.localizedDescription] } }
    case "voice.start", "voice.fetch", "voice.stop", "voice.cancel":
      guard #available(macOS 26, *) else { replyHandler(nil, "Unknown method \(k)"); return }
      let lang = s("lang")
      Task { @MainActor in
        do { reply(try await Voice.answer(k, lang: lang) { [weak self] text in self?.js("__still.voice(\(text.map(lit) ?? "null"))") }) }
        catch { fail(error is Fail ? "\(error)" : "Dictation stopped working. Try again.") }
      }
    case "dialog.save":
      if hidden { reply(NSNull()); return }
      let p = NSSavePanel(), text = s("text")
      p.nameFieldStringValue = s("name")
      p.allowedContentTypes = [UTType(filenameExtension: "stillprojects") ?? .json]
      p.beginSheetModal(for: window) { r in
        guard r == .OK, let u = p.url else { reply(NSNull()); return }
        do {
          try Data(text.utf8).write(to: u, options: .atomic)
          chmod(u.path, 0o600)
          reply(["path": u.path])
        } catch { reply(["error": error.localizedDescription]) }
      }
    case "dialog.open":
      if hidden { reply(NSNull()); return }
      let p = NSOpenPanel()
      p.allowsMultipleSelection = false
      p.message = s("message")
      p.allowedContentTypes = [UTType(filenameExtension: "stillprojects"), .json].compactMap { $0 }
      p.beginSheetModal(for: window) { r in
        guard r == .OK, let u = p.url else { reply(NSNull()); return }
        let size = (try? u.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        if size > 200 << 20 { reply(["error": "This file is too large to be an export from Still."]); return }
        do { reply(["text": String(decoding: try Data(contentsOf: u), as: UTF8.self)]) } catch { reply(["error": error.localizedDescription]) }
      }
    case "open.url":
      if let u = URL(string: s("url")), ["http", "https"].contains(u.scheme?.lowercased() ?? "") { NSWorkspace.shared.open(u) }
      reply(true)
    case "open.file":
      let u = URL(fileURLWithPath: s("path"))
      // The editor named in Settings, else a code editor that is installed, else TextEdit. Never what the system
      // would do with its type: that runs a script and launches an app, and a link in a terminal can lead to either.
      let named = (a["app"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      let editor = named.flatMap { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) ?? appURL(named: $0) }
        ?? ["Visual Studio Code", "Cursor", "Zed", "Sublime Text", "TextEdit"].lazy.compactMap { self.appURL(named: $0) }.first
      if let au = editor {
        NSWorkspace.shared.open([u], withApplicationAt: au, configuration: NSWorkspace.OpenConfiguration())
      }
      reply(true)
    case "reveal":
      NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: s("path"))])
      reply(true)
    case "clip.write":
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(s("text"), forType: .string)
      reply(true)
    case "notify":
      if hidden { reply(true); return }
      let c = UNMutableNotificationContent()
      c.title = s("title")
      c.body = s("body")
      c.userInfo = ["sid": s("sid")]
      let center = UNUserNotificationCenter.current()
      center.requestAuthorization(options: [.alert, .sound, .badge]) { ok, _ in
        if ok { center.add(UNNotificationRequest(identifier: UUID().uuidString, content: c, trigger: nil)) }
      }
      reply(true)
    case "appearance":
      switch s("theme") {
      case "light", "paper": NSApp.appearance = NSAppearance(named: .aqua)
      case "dark": NSApp.appearance = NSAppearance(named: .darkAqua)
      default: NSApp.appearance = nil
      }
      reply(true)
    case "menu":
      let items = a["items"] as? [[String: Any]] ?? []
      if hidden { reply(NSNull()); return }
      let x = a["x"] as? Double ?? 0, y = a["y"] as? Double ?? 0
      let picker = MenuPicker()
      let menu = picker.build(items)
      menu.font = NSFont.menuFont(ofSize: 13)
      let pt = NSPoint(x: x, y: web.isFlipped ? y : web.bounds.height - y)
      DispatchQueue.main.async {
        menu.popUp(positioning: nil, at: pt, in: self.web)
        reply(picker.picked ?? NSNull() as Any)
      }
    case "alert":
      // Hidden instances never put UI on screen: dialogs answer as if cancelled.
      if hidden { reply(max(0, (a["buttons"] as? [String] ?? ["OK"]).count - 1)); return }
      let al = NSAlert()
      al.messageText = s("title")
      al.informativeText = s("message")
      let buttons = a["buttons"] as? [String] ?? ["OK"]
      for b in buttons { al.addButton(withTitle: b) }
      if let d = a["destructive"] as? Int, d >= 0, d < al.buttons.count { al.buttons[d].hasDestructiveAction = true }
      if let c = a["cancel"] as? Int, c > 0, c < al.buttons.count { al.buttons[c].keyEquivalent = "\u{1b}" }
      al.beginSheetModal(for: window) { r in reply(r.rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue) }
    case "prompt":
      if hidden { reply(NSNull()); return }
      let al = NSAlert()
      al.messageText = s("title")
      al.informativeText = s("message")
      al.addButton(withTitle: a["ok"] as? String ?? "OK")
      al.addButton(withTitle: a["cancel"] as? String ?? "Cancel")
      al.buttons[1].keyEquivalent = "\u{1b}"
      let fields = a["fields"] as? [[String: Any]] ?? []
      let stack = NSStackView()
      stack.orientation = .vertical
      stack.alignment = .leading
      stack.spacing = 6
      var inputs: [NSTextField] = []
      for f in fields {
        if let l = f["label"] as? String, !l.isEmpty {
          let lab = NSTextField(labelWithString: l)
          lab.font = NSFont.systemFont(ofSize: 11, weight: .medium)
          lab.textColor = .secondaryLabelColor
          stack.addArrangedSubview(lab)
        }
        let t = NSTextField(string: f["value"] as? String ?? "")
        t.placeholderString = f["placeholder"] as? String
        t.translatesAutoresizingMaskIntoConstraints = false
        t.widthAnchor.constraint(equalToConstant: 300).isActive = true
        if f["mono"] as? Bool == true { t.font = NSFont.monospacedSystemFont(ofSize: 12, weight: .regular) }
        stack.addArrangedSubview(t)
        stack.setCustomSpacing(10, after: t)
        inputs.append(t)
      }
      stack.frame = NSRect(x: 0, y: 0, width: 300, height: stack.fittingSize.height)
      al.accessoryView = stack
      al.window.initialFirstResponder = inputs.first
      al.beginSheetModal(for: window) { r in
        reply(r == .alertFirstButtonReturn ? inputs.map { $0.stringValue } : NSNull() as Any)
      }
    case "ready":
      pageReady = true
      reply(["fullscreen": window.styleMask.contains(.fullScreen), "focused": window.isKeyWindow])
    default:
      replyHandler(nil, "Unknown method \(k)")
    }
  }

  /// Development only (STILL_DEBUG=1): snapshot the page or evaluate script on request from a local tool.
  func installDebugHooks() {
    // STILL_DEBUG_CHANNEL=<name> listens on app.still.debug.<name> instead, so two debug copies never both answer.
    let channel = ProcessInfo.processInfo.environment["STILL_DEBUG_CHANNEL"].map { "app.still.debug." + $0 } ?? "app.still.debug"
    DistributedNotificationCenter.default().addObserver(forName: .init(channel), object: nil, queue: .main) { [weak self] n in
      guard let self, let info = n.userInfo, let cmd = info["cmd"] as? String, let out = info["out"] as? String else { return }
      let done: (Data) -> Void = { d in try? d.write(to: URL(fileURLWithPath: out + ".tmp")); rename(out + ".tmp", out) }
      switch cmd {
      case "snap":
        self.web.takeSnapshot(with: nil) { img, _ in
          guard let img, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
                let png = rep.representation(using: .png, properties: [:]) else { done(Data()); return }
          done(png)
        }
      case "eval":
        self.web.callAsyncJavaScript(info["js"] as? String ?? "", arguments: [:], in: nil, in: .page) { r in
          switch r {
          case let .success(v): done(Data(String(describing: v).utf8))
          case let .failure(e): done(Data("ERROR: \(e)".utf8))
          }
        }
      case "key":
        // Sends a key equivalent through the menu like a real keypress.
        let chars = info["chars"] as? String ?? ""
        let mods = NSEvent.ModifierFlags(rawValue: UInt(info["mods"] as? Int ?? 0))
        if let e = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: mods, timestamp: 0, windowNumber: self.window.windowNumber,
                                    context: nil, characters: chars, charactersIgnoringModifiers: chars, isARepeat: false, keyCode: UInt16(info["code"] as? Int ?? 0)) {
          self.window.sendEvent(e)
        }
        done(Data("ok".utf8))
      default: break
      }
    }
  }

  func appURL(named name: String) -> URL? {
    for dir in ["/Applications", "\(NSHomeDirectory())/Applications", "/System/Applications"] {
      let u = URL(fileURLWithPath: "\(dir)/\(name).app")
      if FileManager.default.fileExists(atPath: u.path) { return u }
    }
    return nil
  }
}

/// Builds an NSMenu from the page's description and records the chosen item.
final class MenuPicker: NSObject {
  var picked: String?
  private weak var root: NSMenu?
  private var names: [ObjectIdentifier: (NSTextField, [String], String)] = [:]

  /// A row with a slider over named stops: the title, the stop's name, and the slider under them.
  /// Letting go picks "<id>:<stop>" and closes the menu.
  private func slider(_ title: String, _ id: String, _ stops: [String], _ value: Int) -> NSMenuItem {
    let v = NSView(frame: NSRect(x: 0, y: 0, width: 230, height: 48))
    let label = NSTextField(labelWithString: title), name = NSTextField(labelWithString: stops.indices.contains(value) ? stops[value] : "")
    label.font = .menuFont(ofSize: 13)
    name.font = .menuFont(ofSize: 13)
    name.textColor = .secondaryLabelColor
    name.alignment = .right
    label.frame = NSRect(x: 14, y: 26, width: 80, height: 18)
    name.frame = NSRect(x: 94, y: 26, width: 122, height: 18)
    let s = NSSlider(value: Double(value), minValue: 0, maxValue: Double(max(1, stops.count - 1)), target: self, action: #selector(slide(_:)))
    s.numberOfTickMarks = stops.count
    s.allowsTickMarkValuesOnly = true
    s.controlSize = .small
    s.frame = NSRect(x: 14, y: 4, width: 202, height: 22)
    s.setAccessibilityLabel(title)
    names[ObjectIdentifier(s)] = (name, stops, id)
    v.addSubview(label); v.addSubview(name); v.addSubview(s)
    let i = NSMenuItem()
    i.view = v
    return i
  }
  /// A row of pictures to pick from, three across, each with its name under it and a ring around the chosen one.
  /// A click picks "<id>:<cell>" and closes the menu.
  private func grid(_ id: String, _ cells: [[String: Any]], _ value: Int) -> NSMenuItem {
    let w: CGFloat = 132, h: CGFloat = 62, gap: CGFloat = 12, pad: CGFloat = 14, label: CGFloat = 20, cols = 3
    let rows = (cells.count + cols - 1) / cols
    let v = NSView(frame: NSRect(x: 0, y: 0, width: pad * 2 + CGFloat(cols) * w + CGFloat(cols - 1) * gap, height: 8 + CGFloat(rows) * (h + label + 6)))
    for (n, cell) in cells.enumerated() {
      let colors = (cell["swatch"] as? [String] ?? []).map(Self.color)
      guard colors.count == 6 else { continue }
      let x = pad + CGFloat(n % cols) * (w + gap), top = 6 + CGFloat(n / cols) * (h + label + 6)
      let b = NSButton(image: Self.swatch(colors, ring: n == value), target: self, action: #selector(cellPicked(_:)))
      b.isBordered = false
      b.imageScaling = .scaleNone
      b.tag = n
      b.identifier = NSUserInterfaceItemIdentifier(id)
      b.frame = NSRect(x: x, y: v.frame.height - top - h, width: w, height: h)
      let title = cell["title"] as? String ?? ""
      b.setAccessibilityLabel(title)
      let name = NSTextField(labelWithString: title)
      name.font = .menuFont(ofSize: 12)
      name.textColor = n == value ? .labelColor : .secondaryLabelColor
      name.alignment = .center
      name.frame = NSRect(x: x, y: v.frame.height - top - h - label, width: w, height: 16)
      v.addSubview(b); v.addSubview(name)
    }
    let i = NSMenuItem()
    i.view = v
    return i
  }
  @objc private func cellPicked(_ b: NSButton) {
    picked = "\(b.identifier?.rawValue ?? ""):\(b.tag)"
    root?.cancelTracking()
  }
  @objc private func slide(_ s: NSSlider) {
    guard let (name, stops, id) = names[ObjectIdentifier(s)] else { return }
    let n = min(stops.count - 1, max(0, Int(s.doubleValue.rounded())))
    name.stringValue = stops[n]
    guard NSApp.currentEvent?.type == .leftMouseUp else { return }
    picked = "\(id):\(n)"
    root?.cancelTracking()
  }

  func build(_ items: [[String: Any]]) -> NSMenu {
    let m = NSMenu()
    if root == nil { root = m }
    m.autoenablesItems = false
    for it in items {
      if it["sep"] as? Bool == true { m.addItem(.separator()); continue }
      let title = it["title"] as? String ?? ""
      if let stops = it["slider"] as? [String], !stops.isEmpty {
        m.addItem(slider(title, it["id"] as? String ?? "", stops, it["value"] as? Int ?? 0))
        continue
      }
      if let cells = it["grid"] as? [[String: Any]], !cells.isEmpty {
        m.addItem(grid(it["id"] as? String ?? "", cells, it["value"] as? Int ?? -1))
        continue
      }
      if let h = it["header"] as? Bool, h {
        if #available(macOS 14.0, *) { m.addItem(NSMenuItem.sectionHeader(title: title)) }
        else { let i = NSMenuItem(title: title, action: nil, keyEquivalent: ""); i.isEnabled = false; m.addItem(i) }
        continue
      }
      let i = NSMenuItem(title: title, action: #selector(pick(_:)), keyEquivalent: "")
      i.target = self
      i.representedObject = it["id"] as? String
      i.isEnabled = it["enabled"] as? Bool ?? true
      if it["checked"] as? Bool == true { i.state = .on }
      if let note = it["note"] as? String, !note.isEmpty {
        if #available(macOS 14.4, *) { i.subtitle = note } else { i.toolTip = note }
      }
      if let sym = it["icon"] as? String, let img = NSImage(systemSymbolName: sym, accessibilityDescription: nil) { i.image = img }
      if let sw = it["swatch"] as? [String], sw.count == 6 { i.image = Self.swatch(sw.map(Self.color)) }
      // One of the page's own marks, an agent's logo: a picture it drew, since a menu draws no SVG.
      if let src = it["image"] as? String, let comma = src.firstIndex(of: ","), let data = Data(base64Encoded: String(src[src.index(after: comma)...])),
         let img = NSImage(data: data) {
        img.size = NSSize(width: 16, height: 16)
        img.isTemplate = it["mono"] as? Bool ?? false
        i.image = img
      }
      // macOS 27 hides menu images unless an item asks for its own. Only the SDK that comes with Swift 6.4 knows the
      // call, and Still builds with older ones too.
      #if compiler(>=6.4)
      if #available(macOS 27.0, *), i.image != nil { i.preferredImageVisibility = .visible }
      #endif
      if let k = it["key"] as? String, !k.isEmpty {
        var mods: NSEvent.ModifierFlags = []
        var key = k
        while let c = key.first, "⌘⇧⌥⌃".contains(c) {
          switch c { case "⌘": mods.insert(.command); case "⇧": mods.insert(.shift); case "⌥": mods.insert(.option); default: mods.insert(.control) }
          key.removeFirst()
        }
        let map: [String: String] = ["↩": "\r", "⎋": "\u{1b}", "←": String(UnicodeScalar(NSLeftArrowFunctionKey)!), "→": String(UnicodeScalar(NSRightArrowFunctionKey)!),
                                     "↑": String(UnicodeScalar(NSUpArrowFunctionKey)!), "↓": String(UnicodeScalar(NSDownArrowFunctionKey)!)]
        i.keyEquivalent = map[key] ?? key.lowercased()
        i.keyEquivalentModifierMask = mods
      }
      if let sub = it["sub"] as? [[String: Any]] { i.submenu = build(sub); i.action = nil }
      m.addItem(i)
    }
    return m
  }
  @objc func pick(_ s: NSMenuItem) { picked = s.representedObject as? String }

  private static func color(_ hex: String) -> NSColor {
    let v = UInt32(hex.dropFirst(), radix: 16) ?? 0
    return NSColor(srgbRed: CGFloat(v >> 16 & 255) / 255, green: CGFloat(v >> 8 & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1)
  }
  /// A terminal in small: a prompt, a command and a few lines of output in the theme's own colors.
  /// The colors are background, text, accent, green, yellow and blue.
  private static func swatch(_ c: [NSColor], ring: Bool = false) -> NSImage {
    NSImage(size: NSSize(width: 132, height: 62), flipped: true) { r in
      let box = NSBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), xRadius: 6, yRadius: 6)
      box.addClip()
      c[0].setFill(); r.fill()
      let font = NSFont.monospacedSystemFont(ofSize: 9, weight: .medium)
      let lines: [[(String, NSColor)]] = [
        [("❯ ", c[2]), ("npm test", c[1])],
        [("✓ ", c[3]), ("12 passed", c[1].withAlphaComponent(0.7))],
        [("! ", c[4]), ("1 skipped ", c[1].withAlphaComponent(0.7)), ("ui.ts", c[5])],
        [("❯ ", c[2])],
      ]
      for (n, line) in lines.enumerated() {
        var x: CGFloat = 9
        let y = 6 + CGFloat(n) * 12.5
        for (text, color) in line {
          let part = NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color])
          part.draw(at: NSPoint(x: x, y: y))
          x += part.size().width
        }
        if n == lines.count - 1 { c[2].setFill(); NSRect(x: x, y: y + 1, width: 5.5, height: 10.5).fill() }
      }
      if ring { NSColor.controlAccentColor.setStroke(); box.lineWidth = 5 } else { NSColor.gray.withAlphaComponent(0.35).setStroke(); box.lineWidth = 1 }
      box.stroke()
      return true
    }
  }
}

/// Takes file drops from Finder instead of letting WebKit navigate to the file, and says where the click fell that
/// brought the window forward.
final class DropWebView: WKWebView {
  var onDrop: (([[String: Any]], NSPoint) -> Void)?
  var onOver: ((NSPoint?) -> Void)?
  var onFirstClick: ((NSPoint) -> Void)?
  // Asked about that click alone. The page hears where it was, never the click: it presses nothing there.
  override func acceptsFirstMouse(for e: NSEvent?) -> Bool {
    if let e, e.type == .leftMouseDown, !e.modifierFlags.contains(.command) { onFirstClick?(inPage(e.locationInWindow)) } // ⌘ leaves it behind
    return super.acceptsFirstMouse(for: e)
  }
  private func inPage(_ at: NSPoint) -> NSPoint {
    let p = convert(at, from: nil)
    return NSPoint(x: p.x, y: isFlipped ? p.y : bounds.height - p.y)
  }
  private func items(_ s: NSDraggingInfo) -> [[String: Any]] {
    let urls = s.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
    return urls.map { u in
      var dir: ObjCBool = false
      FileManager.default.fileExists(atPath: u.path, isDirectory: &dir)
      return ["path": u.path, "dir": dir.boolValue]
    }
  }
  /// Where files are held over the page, said when that changes: it shows what would take them.
  private var over: NSPoint?
  private func hold(_ at: NSPoint?) { if at != over { over = at; onOver?(at) } }
  override func draggingEntered(_ s: NSDraggingInfo) -> NSDragOperation {
    if items(s).isEmpty { return super.draggingEntered(s) }
    hold(inPage(s.draggingLocation))
    return .copy
  }
  override func draggingUpdated(_ s: NSDraggingInfo) -> NSDragOperation {
    if over == nil { return super.draggingUpdated(s) }
    hold(inPage(s.draggingLocation))
    return .copy
  }
  override func draggingExited(_ s: NSDraggingInfo?) {
    if over == nil { super.draggingExited(s) }
    hold(nil)
  }
  override func performDragOperation(_ s: NSDraggingInfo) -> Bool {
    let list = items(s)
    hold(nil)
    if list.isEmpty { return super.performDragOperation(s) }
    onDrop?(list.map { f in var f = f; f["path"] = Attached.lasting(f["path"] as? String ?? ""); return f }, inPage(s.draggingLocation))
    return true
  }
}
