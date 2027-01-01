import UIKit
import WebKit

// The iOS app: a window around the web UI (mobile/web) and its bridge. What talks to the servers is the Mac
// app's own native/Connect.swift, compiled as it is.

enum Paths {
  /// Where this phone's key and workspace are. It stays out of backups: restored on another phone, neither is
  /// any use, since that phone joins with a link of its own.
  static let support: URL = {
    var url = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Still")
    try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? url.setResourceValues(values)
    return url
  }()
  static var workspace: URL { support.appendingPathComponent("workspace.json") }
}

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  private let main = Main()

  func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
    guard let scene = scene as? UIWindowScene else { return }
    let w = UIWindow(windowScene: scene)
    w.rootViewController = main
    w.makeKeyAndVisible()
    window = w
    self.scene(scene, openURLContexts: options.urlContexts)
  }

  /// An invite link, `still://join/…`.
  func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
    for c in contexts where c.url.absoluteString.hasPrefix("still://join/") { main.join(c.url.absoluteString) }
  }

  func sceneWillEnterForeground(_ scene: UIScene) { main.front(true) }
  func sceneDidEnterBackground(_ scene: UIScene) { main.front(false) }
}

private let ground = UIColor { t in
  t.userInterfaceStyle == .dark ? UIColor(red: 0x17 / 255, green: 0x19 / 255, blue: 0x1b / 255, alpha: 1)
    : UIColor(red: 0xfc / 255, green: 0xfc / 255, blue: 0xfa / 255, alpha: 1)
}

private func json(_ v: Any) -> String {
  guard let d = try? JSONSerialization.data(withJSONObject: v, options: [.fragmentsAllowed]) else { return "null" }
  return String(decoding: d, as: UTF8.self)
}

final class Main: UIViewController, WKScriptMessageHandlerWithReply, WKScriptMessageHandler, WKNavigationDelegate, UIScrollViewDelegate {
  private enum Item { case data(String, Data), js(String) }

  private var web: WKWebView!
  private let connect = Connect()
  private let disk = DispatchQueue(label: "still.disk")
  private var queue: [Item] = []  // what waits to reach the page, in order
  private var loaded = false
  private var invite: String?
  private let pages = Bundle.main.bundleURL.appendingPathComponent("www")

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = ground

    let config = WKWebViewConfiguration()
    config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "rpc")
    config.userContentController.add(self, name: "still")
    web = WKWebView(frame: .zero, configuration: config)
    web.isOpaque = false
    web.backgroundColor = ground
    web.allowsLinkPreview = false
    web.navigationDelegate = self
    // The page fills the window and lays itself out: the web view itself never scrolls.
    web.scrollView.isScrollEnabled = false
    web.scrollView.contentInsetAdjustmentBehavior = .never
    web.scrollView.delegate = self
    web.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(web)
    view.keyboardLayoutGuide.usesBottomSafeArea = false
    NSLayoutConstraint.activate([
      web.topAnchor.constraint(equalTo: view.topAnchor),
      web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      web.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),  // above the keyboard, when it is up
    ])

    connect.event = { [weak self] host, name, data in self?.push(.js("__still.remote(\(json(host)),\(json(name)),\(data))")) }
    connect.frame = { [weak self] run, type, payload in self?.frame(run, type, payload) }
    connect.watchNetwork()
    load()
  }

  private func load() {
    loaded = false
    let scripts = web.configuration.userContentController
    scripts.removeAllUserScripts()
    scripts.addUserScript(WKUserScript(source: bootScript(), injectionTime: .atDocumentStart, forMainFrameOnly: true))
    web.loadFileURL(pages.appendingPathComponent("index.html"), allowingReadAccessTo: pages)
  }

  /// What the page starts from (bridge.ts `Boot`).
  private func bootScript() -> String {
    let boot: [String: Any] = [
      "os": "ios", "version": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0",
      "ws": (try? String(contentsOf: Paths.workspace, encoding: .utf8)) ?? "",
      "home": "/", "worker": "", "runs": "", "shell": "/bin/sh", "langs": Locale.preferredLanguages,
    ]
    return "window.__STILL_BOOT__=\(json(boot));"
  }

  // MARK: life

  func front(_ on: Bool) {
    if on { connect.wake() }  // the system let the connections lie while the app was away
    if loaded { js("__still.focus(\(on))") }
  }

  func join(_ link: String) {
    if loaded { js("__still.join(\(json(link)))") } else { invite = link }
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    loaded = true
    if let link = invite { invite = nil; join(link) }
  }

  /// iOS took the page's process for memory: it starts again from what was saved. The connections go too, so
  /// that the new page hears each server come up and syncs with it.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    connect.closeAll()
    queue = []
    load()
  }

  /// Nothing but the app's own page loads here. A web link goes to the browser.
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let url = action.request.url else { decisionHandler(.cancel); return }
    if url.isFileURL && url.standardizedFileURL.path.hasPrefix(pages.standardizedFileURL.path) { decisionHandler(.allow); return }
    open(url.absoluteString)
    decisionHandler(.cancel)
  }

  func scrollViewDidScroll(_ s: UIScrollView) {
    if s.contentOffset != .zero { s.contentOffset = .zero }  // WebKit nudges it when a field takes the keyboard
  }

  private func open(_ text: String) {
    guard let url = URL(string: text), ["http", "https"].contains(url.scheme?.lowercased() ?? "") else { return }
    UIApplication.shared.open(url)
  }

  // MARK: what the page asks

  func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
    guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any], let m = body["m"] as? String else {
      replyHandler(nil, "Bad request")
      return
    }
    let a = body["a"] as? [String: Any] ?? [:]
    let reply: (Any) -> Void = { replyHandler(json($0), nil) }
    let fail: (String) -> Void = { replyHandler(nil, $0) }
    let text = { (k: String) in a[k] as? String ?? "" }
    switch m {
    case "ready": reply(NSNull())
    case "ws.save":
      let data = Data(text("json").utf8)
      disk.async {
        let saved = (try? data.write(to: Paths.workspace, options: .atomic)) != nil
        DispatchQueue.main.async { if saved { reply(true) } else { fail("The phone couldn’t save.") } }
      }
    case "connect.join": connect.join(link: text("link"), name: text("name"), email: text("email"), reply: reply, fail: fail)
    case "connect.open":
      if a["cloud"] as? Bool == true { connect.open(computer: text("host"), reply: reply, fail: fail) }
      else { connect.open(host: text("host"), addrs: a["addrs"] as? [String] ?? [], device: text("device"), reply: reply, fail: fail) }
    case "cloud.signin": connect.cloudSignIn(url: text("url"), email: text("email"), password: text("password"), reply: reply, fail: fail)
    case "cloud.here": connect.cloudHere(url: text("url"), id: text("id"), os: text("os"), version: text("version"), reply: reply)
    case "cloud.computers": connect.cloudComputers(reply: reply, fail: fail)
    case "cloud.changes": connect.cloudChanges(since: text("since"), reply: reply, fail: fail)
    case "cloud.signout": connect.cloudSignOut(reply: reply)
    case "cloud.unlink": connect.cloudUnlink(id: text("id"), reply: reply, fail: fail)
    case "cloud.contacts": connect.cloudContacts(email: text("email"), reply: reply, fail: fail)
    case "cloud.people": connect.cloudPeople(text("act"), id: text("id"), email: text("email"), name: text("name"), on: a["on"] as? Bool ?? false, reply: reply, fail: fail)
    case "connect.forget": connect.forget(host: text("host")); reply(true)
    case "clip.write": UIPasteboard.general.string = text("text"); reply(true)
    case "clip.read": reply(UIPasteboard.general.string ?? "")
    case "open.url": open(text("url")); reply(true)
    case "appearance":
      view.window?.overrideUserInterfaceStyle = text("theme") == "dark" ? .dark : text("theme") == "light" ? .light : .unspecified
      reply(true)
    case "share":
      let sheet = UIActivityViewController(activityItems: [text("text")], applicationActivities: nil)
      sheet.popoverPresentationController?.sourceView = view  // an iPad shows it as a popover
      sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
      present(sheet, animated: true)
      reply(true)
    default:
      if let host = a["host"] as? String, !host.isEmpty { connect.rpc(host, m, a, reply: reply, fail: fail) }
      else { fail("Not available on a phone: \(m)") }
    }
  }

  /// What the page sends and waits for no answer to: what goes into a session on a server.
  func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any], let m = body["m"] as? String,
      let a = body["a"] as? [String: Any], let id = a["id"] as? String
    else { return }
    let d = a["d"] as? String ?? ""
    switch m {
    case "w": connect.send(id, "i", Data(d.utf8))
    case "wa": connect.send(id, "a", Data(d.utf8))
    case "wb": connect.send(id, "i", d.data(using: .isoLatin1) ?? Data())  // each character is a byte
    case "resize":
      let cols = a["cols"] as? Int ?? 0, rows = a["rows"] as? Int ?? 0
      connect.send(id, "r", Data([UInt8(cols & 0xff), UInt8(cols >> 8 & 0xff), UInt8(rows & 0xff), UInt8(rows >> 8 & 0xff)]))
    case "nudge": connect.send(id, "n")
    case "detach": connect.detach(id)
    default: break
    }
  }

  // MARK: what comes from a server

  private func frame(_ run: String, _ type: UInt8, _ p: Data) {
    let id = json(run), text = { json(String(decoding: p, as: UTF8.self)) }
    switch type {
    case UInt8(ascii: "o"): push(.data(run, p))
    case UInt8(ascii: "I"): push(.js("__still.info(\(id),\(text()))"))
    case UInt8(ascii: "R"), UInt8(ascii: "T"), UInt8(ascii: "S"): push(.js("__still.replay(\(id),\"\(p.base64EncodedString())\",\(type == UInt8(ascii: "T")),\(type == UInt8(ascii: "S")))"))
    case UInt8(ascii: "r"):
      if p.count >= 4 { let b = [UInt8](p.prefix(4)); push(.js("__still.size(\(id),\(Int(b[0]) | Int(b[1]) << 8),\(Int(b[2]) | Int(b[3]) << 8))")) }
    case UInt8(ascii: "e"): push(.js("__still.ev(\(id),\(text()))"))
    case UInt8(ascii: "x"): push(.js("__still.exit(\(id),\(text()))"))
    case UInt8(ascii: "c"): push(.js("__still.closed(\(id),\(text()))"))
    default: break
    }
  }

  /// Output that waits is put together, so a stream costs the page one call at a time, not one a message.
  private func push(_ item: Item) {
    let idle = queue.isEmpty
    if case let .data(id, d) = item, case .data(let last, var held)? = queue.last, last == id {
      queue.removeLast()  // so the bytes are added in place, not copied each time
      held.append(d)
      queue.append(.data(id, held))
    } else {
      queue.append(item)
    }
    if idle { DispatchQueue.main.asyncAfter(deadline: .now() + 0.004) { [weak self] in self?.flush() } }
  }

  private func flush() {
    let items = queue
    queue = []
    for item in items {
      switch item {
      case .data(let id, let d): js("__still.d(\(json(id)),\"\(d.base64EncodedString())\")")
      case .js(let code): js(code)
      }
    }
  }

  private func js(_ code: String) { web.evaluateJavaScript(code, completionHandler: nil) }
}
