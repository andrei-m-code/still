import CryptoKit
import Foundation
import Network
#if os(iOS)
import UIKit
#endif

/// Still Connect: projects that live on a server a team shares.
///
/// One connection to a server carries everything. Each message holds frames, `channel:u32le type:u8 len:u32le payload`.
/// Channel 0 is JSON: requests `q` and their answers `p`, and what the server tells unasked, `v`. Every other
/// channel is one open terminal, with the worker's own frames, so a run on a server reaches the page the way a
/// run on this Mac does. Everything here happens on the main thread.
///
/// The Mac app and the iOS app (mobile/ios) compile this same file.
final class Connect {
  static let version = 1

  /// What this computer is called in an error, and what a server calls it among its person's devices.
  #if os(iOS)
  static var here: String { UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone" }
  static var deviceName: String { UIDevice.current.name }
  #else
  static let here = "Mac"
  static var deviceName: String { Host.current().localizedName ?? "Mac" }
  #endif

  /// What a server told, or what became of its connection (`up`, `down`, `denied`): host, name, JSON.
  var event: ((String, String, String) -> Void)?
  /// A frame of a run's terminal: run, type, payload.
  var frame: ((String, UInt8, Data) -> Void)?

  private var links: [String: Link] = [:]  // by what the page calls the server: its pin, or a computer's id at Still Cloud
  private var byRun: [String: Link] = [:]

  // MARK: this Mac's key

  /// The key this Mac signs in with. A server knows its public half from the day the Mac joined.
  /// It is kept in Still's data folder, readable by its user only.
  private lazy var key: P256.Signing.PrivateKey = {
    let url = Paths.support.appendingPathComponent("device.key")
    if let d = try? Data(contentsOf: url), let k = try? P256.Signing.PrivateKey(rawRepresentation: d) { return k }
    let k = P256.Signing.PrivateKey()
    try? k.rawRepresentation.write(to: url, options: .atomic)
    chmod(url.path, 0o600)
    #if os(iOS)
    // A backup put back on another phone must not carry the key: that phone joins with a link of its own.
    var file = url, v = URLResourceValues()
    v.isExcludedFromBackup = true
    try? file.setResourceValues(v)
    #endif
    return k
  }()

  fileprivate func sign(_ purpose: String, _ nonce: String, _ pin: String) -> String {
    let msg = Data("still-connect/1 \(purpose) \(nonce) \(pin)".utf8)
    return ((try? key.signature(for: msg).derRepresentation) ?? Data()).base64url
  }

  fileprivate var publicKey: String { key.publicKey.x963Representation.base64url }

  // MARK: what the page asks

  /// Joins a server with an invite link, `still://join/<host:port>[,…]/<pin>#<secret>`.
  func join(link: String, name: String, email: String, reply: @escaping (Any) -> Void, fail: @escaping (String) -> Void) {
    guard let inv = Invite(link) else { fail("That isn’t an invite link. It starts with still://join/"); return }
    if let old = links[inv.pin], old.device == nil { old.close(); links[inv.pin] = nil }
    let l = links[inv.pin] ?? Link(self, pin: inv.pin, addrs: inv.addrs)
    links[inv.pin] = l
    // The link's addresses are tried for this, and kept once the server has taken its secret. Whoever knows a
    // server's key can write a link to it with addresses of their own: kept, those would be asked first on every
    // connection after.
    l.offer(inv.addrs)
    // A Mac that is on this server already joins one more project there, over the connection it has.
    l.whenGreeted { err in
      if let err { l.offered = nil; if l.device == nil { self.links[inv.pin] = nil }; fail(err); return }
      let args: [String: Any] = [
        "secret": inv.secret, "name": name, "email": email, "device": Connect.deviceName,
        "key": self.publicKey, "sig": self.sign("join", l.nonce, l.pin),
      ]
      l.call("join", args, signedIn: false) { r, e in
        let all = l.route()
        l.offered = nil
        guard let r = r as? [String: Any], let device = r["device"] as? String else {
          if l.device == nil { l.close(); self.links[inv.pin] = nil }
          fail(e ?? "The server didn’t let this \(Connect.here) in.")
          return
        }
        l.addrs = all
        l.signedIn(device: device, person: r["person"] as? String ?? "")
        reply(["host": l.describe(), "project": r["project"] as? String ?? ""])
      }
    }
  }

  /// Connects to a server this Mac has joined, and stays connected: a connection that drops is made again.
  func open(host pin: String, addrs: [String], device: String, reply: @escaping (Any) -> Void, fail: @escaping (String) -> Void) {
    guard !pin.isEmpty, !addrs.isEmpty, !device.isEmpty else { fail("Bad request"); return }
    let l = links[pin] ?? Link(self, pin: pin, addrs: addrs)
    links[pin] = l
    l.device = device
    l.wanted = true
    if l.up { reply(l.describe()); return }
    l.whenUp { err in if let err { fail(err) } else { reply(l.describe()) } }
  }

  // MARK: Still Cloud

  /// The sign-in to a Still Cloud account: where it is and the token it gave this device. Kept in Still's data
  /// folder, readable by its user only, and never handed to the page.
  private lazy var cloud: (url: URL, token: String)? = {
    guard let d = try? Data(contentsOf: Connect.cloudFile), let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
          let u = Connect.cloudURL(o["url"] as? String ?? ""), let t = o["token"] as? String, !t.isEmpty else { return nil }
    return (u, t)
  }()
  private static var cloudFile: URL { Paths.support.appendingPathComponent("cloud.json") }
  private static let web = URLSession(configuration: .ephemeral)

  /// Still Cloud's address as a URL, with nothing after the host: https, or plain http to this computer alone
  /// (a try-out).
  private static func cloudURL(_ text: String) -> URL? {
    guard var u = URLComponents(string: text), let host = u.host, !host.isEmpty, u.user == nil else { return nil }
    let here = host == "localhost" || host == "127.0.0.1" || host == "::1"
    guard u.scheme == "https" || (u.scheme == "http" && here) else { return nil }
    u.path = ""
    u.query = nil
    u.fragment = nil
    return u.url
  }

  private func keep(_ c: (url: URL, token: String)?) {
    cloud = c
    guard let c else { try? FileManager.default.removeItem(at: Connect.cloudFile); return }
    var file = Connect.cloudFile
    guard let d = try? JSONSerialization.data(withJSONObject: ["url": c.url.absoluteString, "token": c.token]) else { return }
    try? d.write(to: file, options: .atomic)
    chmod(file.path, 0o600)
    var v = URLResourceValues()
    v.isExcludedFromBackup = true  // a backup put back elsewhere signs in for itself
    try? file.setResourceValues(v)
  }

  /// Asks Still Cloud. `done` gets the status and the answer's JSON on the main thread, or nil when it can't be reached.
  private func ask(_ c: (url: URL, token: String?), _ path: String, query: [URLQueryItem] = [], post: [String: Any]? = nil, within: TimeInterval = 15, _ done: @escaping ((Int, [String: Any])?) -> Void) {
    var parts = URLComponents(url: c.url.appendingPathComponent(path), resolvingAgainstBaseURL: false)
    if !query.isEmpty { parts?.queryItems = query }
    var r = URLRequest(url: parts?.url ?? c.url.appendingPathComponent(path), timeoutInterval: within)
    r.setValue("application/json", forHTTPHeaderField: "Accept")
    if let t = c.token { r.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization") }
    if let post {
      r.httpMethod = "POST"
      r.setValue("application/json", forHTTPHeaderField: "Content-Type")
      r.httpBody = try? JSONSerialization.data(withJSONObject: post)
    }
    Connect.web.dataTask(with: r) { data, res, _ in
      let code = (res as? HTTPURLResponse)?.statusCode
      let o = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
      DispatchQueue.main.async { done(code.map { ($0, o) }) }
    }.resume()
  }

  /// Signs this device in to a Still Cloud account. The password goes there once; the token it gives is what stays.
  func cloudSignIn(url: String, email: String, password: String, reply: @escaping (Any) -> Void, fail: @escaping (String) -> Void) {
    guard let u = Connect.cloudURL(url) else { fail("Still Cloud’s address starts with https://"); return }
    enter(u, "app/signin", ["email": email, "password": password, "device": Connect.deviceName], reply: reply, fail: fail)
  }

  /// How long Still Cloud is free and what it costs then, as it says to anyone: nobody has to be signed in.
  func cloudOffer(url: String, reply: @escaping (Any) -> Void, fail: @escaping (String) -> Void) {
    guard let u = Connect.cloudURL(url) else { fail("Still Cloud’s address starts with https://"); return }
    ask((u, nil), "app/offer") { res in
      guard let (code, o) = res, code == 200 else { fail("Still Cloud can’t be reached."); return }
      reply(["trial": o["trial"] as? String ?? "", "price": o["price"] as? String ?? "", "free": o["free"] as? Bool ?? false])
    }
  }

  /// Says that this copy of Still is in use, by the id it goes by and by the account when it is signed in. A hidden
  /// `test` copy says it to nobody but a Still Cloud on this computer.
  func cloudHere(url: String, id: String, os: String, version: String, test: Bool = false, reply: @escaping (Any) -> Void) {
    guard let u = cloud?.url ?? Connect.cloudURL(url), !test || u.scheme == "http" else { reply(false); return }
    ask((u, cloud?.token), "app/here", post: ["id": id, "os": os, "version": version]) { res in reply(res?.0 == 200) }
  }

  /// Takes what proves who someone is to Still Cloud, and keeps the token it gives.
  private func enter(_ u: URL, _ path: String, _ proof: [String: Any], reply: @escaping (Any) -> Void, fail: @escaping (String) -> Void) {
    ask((u, nil), path, post: proof) { [weak self] res in
      guard let self, let (code, o) = res else { fail("Still Cloud can’t be reached at \(u.host ?? "that address")."); return }
      guard code == 200, let token = o["token"] as? String, !token.isEmpty else {
        fail(o["error"] as? String ?? "Still Cloud didn’t take the sign-in.")
        return
      }
      self.leaveCloud()  // the computers of whoever was signed in before
      self.keep((u, token))
      reply(["url": u.absoluteString, "account": o["account"] ?? NSNull()])
    }
  }

  /// Removes any owned computer, including an offline one. Only this Mac's own server is stopped locally.
  func cloudUnlink(id requested: String = "", reply: @escaping (Any) -> Void, fail: @escaping (String) -> Void) {
    var id = requested
    #if os(macOS)
    if id.isEmpty { id = server.computer }
    #endif
    guard let c = cloud else { fail("Sign in to Still Cloud first."); return }
    guard !id.isEmpty, id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else { fail("Bad request"); return }
    ask((c.url, c.token), "app/computers/\(id)/remove", post: [:]) { [weak self] res in
      guard let self, let (code, o) = res else { fail("Still Cloud can’t be reached."); return }
      guard code == 200 else { fail(o["error"] as? String ?? "Still Cloud can’t be reached."); return }
      #if os(macOS)
      if id == self.server.computer {
        DispatchQueue.global().async { self.server.forget(); DispatchQueue.main.async { reply(true) } }
        return
      }
      #endif
      reply(true)
    }
  }

  /// Previous invitation addresses, or the list after removing one suggestion. Memberships are untouched.
  func cloudContacts(email: String, reply: @escaping (Any) -> Void, fail: @escaping (String) -> Void) {
    guard let c = cloud else { fail("Sign in to Still Cloud first."); return }
    ask((c.url, c.token), email.isEmpty ? "app/contacts" : "app/contacts/remove", post: email.isEmpty ? nil : ["email": email]) { res in
      guard let (code, o) = res else { fail("Still Cloud can’t be reached."); return }
      if code == 200 { reply(o) } else { fail(o["error"] as? String ?? "Still Cloud can’t be reached.") }
    }
  }

  /// Who may open a computer of the account: `invite` someone by `email` to the computer `id`, or `pause` (`on`) or
  /// `remove` the person `id`. And what that computer is called (`rename`).
  func cloudPeople(_ act: String, id: String, email: String, name: String, on: Bool, reply: @escaping (Any) -> Void, fail: @escaping (String) -> Void) {
    let named = !id.isEmpty && id.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
    guard let c = cloud else { fail("Sign in to Still Cloud first."); return }
    guard ["invite", "rename", "pause", "remove"].contains(act), named else { fail("Bad request"); return }
    let path = "app/\(act == "invite" || act == "rename" ? "computers" : "people")/\(id)/\(act)"
    ask((c.url, c.token), path, post: act == "invite" ? ["email": email] : act == "rename" ? ["name": name] : ["on": on]) { res in
      guard let (code, o) = res else { fail("Still Cloud can’t be reached."); return }
      if code == 200 { reply(o) } else { fail(o["error"] as? String ?? "Still Cloud can’t be reached.") }
    }
  }

  #if os(macOS)
  /// This Mac as one of the account's computers.
  let server = Server()

  /// As Still opens, this Mac's server starts without waiting for the page to ask Still Cloud for the computers.
  func serveEarly() {
    if let c = cloud { server.early(from: c.url, as: Server.mark(c.token)) }
  }

  /// Links this Mac to the account that is signed in, and brings it online.
  func cloudLink(reply: @escaping (Any) -> Void, fail: @escaping (String) -> Void) {
    guard let c = cloud else { fail("Sign in to Still Cloud first."); return }
    ask((c.url, c.token), "app/computers", post: [:]) { [weak self] res in
      guard let self, let (code, o) = res else { fail("Still Cloud can’t be reached."); return }
      guard code == 200, let link = o["link"] as? String, link.hasPrefix(c.url.absoluteString + "/link/") else {
        fail(o["error"] as? String ?? "Still Cloud didn’t link this computer.")
        return
      }
      self.server.link(link, name: Connect.deviceName, from: c.url) { why in
        if let why { fail(why) } else { reply(self.server.here) }
      }
    }
  }

  /// Switches sharing this Mac off, or on again.
  func cloudShare(_ on: Bool, reply: @escaping (Any) -> Void, fail: @escaping (String) -> Void) {
    guard let c = cloud, !server.computer.isEmpty else { fail("Sign in to Still Cloud first."); return }
    server.share(on, from: c.url)
    reply(server.here)
  }

  /// The wait for the browser's answer.
  private var browser: BrowserSignIn?

  /// Signs this Mac in through the browser: `open` gets the page. One that was still waiting is called off.
  func cloudBrowser(url: String, open: @escaping (URL) -> Void, reply: @escaping (Any) -> Void, fail: @escaping (String) -> Void) {
    guard let u = Connect.cloudURL(url) else { fail("Still Cloud’s address starts with https://"); return }
    cloudCallOff()
    let b = BrowserSignIn(cloud: u, device: Connect.deviceName, trade: { [weak self] code, verifier, done in
      guard let self else { done(false); return }
      self.enter(u, "app/token", ["code": code, "verifier": verifier], reply: { done(true); reply($0) }, fail: { done(false); fail($0) })
    }, fail: fail)
    browser = b
    b.start(open: open)
  }

  func cloudCallOff() {
    browser?.stop("")
    browser = nil
  }
  #endif

  /// The account's computers, as Still Cloud lists them now. Nothing (null) when nobody is signed in, or when
  /// Still Cloud no longer takes the sign-in.
  func cloudComputers(reply: @escaping (Any) -> Void, fail: @escaping (String) -> Void) {
    guard let c = cloud else { reply(NSNull()); return }
    #if os(macOS)
    let id = server.computer  // read first: one linked while Still Cloud answers isn't in that answer
    #endif
    ask((c.url, c.token), "app/computers") { [weak self] res in
      guard let self, let (code, o) = res else { fail("Still Cloud can’t be reached."); return }
      guard self.cloud?.token == c.token else { reply(NSNull()); return }  // signed out meanwhile
      if code == 401 { self.leaveCloud(); self.keep(nil); reply(NSNull()); return }
      guard code == 200 else { fail("Still Cloud can’t be reached."); return }
      var out = o
      out["url"] = c.url.absoluteString
      #if os(macOS)
      // Linked to this account, its server runs while Still does. Taken off it, or another's, it doesn't.
      if !id.isEmpty {
        if (o["computers"] as? [[String: Any]] ?? []).contains(where: { $0["id"] as? String == id }) {
          self.server.note(Server.mark(c.token))
          self.server.start(from: c.url)
        } else {
          self.server.note(nil)
          DispatchQueue.global().async { self.server.leave(ending: true) }
        }
      }
      out["here"] = self.server.here
      #endif
      reply(out)
    }
  }

  /// Waits for Still Cloud to say that the list of computers is no longer the one marked `since`. It holds the request
  /// for up to 25 seconds, and then answers with the mark the list still has.
  func cloudChanges(since: String, reply: @escaping (Any) -> Void, fail: @escaping (String) -> Void) {
    guard let c = cloud else { reply(NSNull()); return }
    ask((c.url, c.token), "app/changes", query: [URLQueryItem(name: "since", value: since)], within: 35) { res in
      guard let (code, o) = res, code == 200 else { fail("Still Cloud can’t be reached."); return }
      reply(o)
    }
  }

  func cloudSignOut(reply: @escaping (Any) -> Void) {
    if let c = cloud { ask((c.url, c.token), "app/signout", post: [:]) { _ in } }
    leaveCloud()
    keep(nil)
    reply(true)
  }

  private func leaveCloud() {
    for (id, l) in links where l.through != nil { forget(host: id) }
    #if os(macOS)
    server.note(nil)
    DispatchQueue.global().async { [server] in server.leave(ending: true) }
    #endif
  }

  /// Connects to a computer of the Still Cloud account, through Still Cloud, and stays connected.
  func open(computer id: String, reply: @escaping (Any) -> Void, fail: @escaping (String) -> Void) {
    guard let c = cloud else { fail("Sign in to Still Cloud first."); return }
    let ok = !id.isEmpty && id.count <= 64 && id.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
    guard ok else { fail("Bad request"); return }
    var l = links[id]
    if let old = l, old.through?.token != c.token { forget(host: id); l = nil }  // another sign-in since
    let link = l ?? Link(self, pin: id, addrs: [], through: c)
    links[id] = link
    link.wanted = true
    if link.up { reply(link.describe()); return }
    link.whenUp { err in if let err { fail(err) } else { reply(link.describe()) } }
  }

  /// Leaves a server alone: its connection closes and isn't made again.
  func forget(host pin: String) {
    links.removeValue(forKey: pin)?.close()
    byRun = byRun.filter { $0.value.pin != pin }
  }

  /// A request of the page that names a server. Its answer has the shape the same request has on this Mac.
  func rpc(_ pin: String, _ m: String, _ a: [String: Any], reply: @escaping (Any) -> Void, fail: @escaping (String) -> Void) {
    guard let l = links[pin] else { fail("This \(Connect.here) isn’t connected to that server."); return }
    var args = a
    args["host"] = nil
    switch m {
    case "run.attach":
      let run = a["id"] as? String ?? ""
      byRun[run] = l
      l.attach(run, after: a["after"] as? String ?? "") { ok in reply(ok) }
    default:
      l.call(m, args) { r, e in if let e { fail(e) } else { reply(r ?? NSNull()) } }
    }
  }

  // MARK: terminals

  /// Whether a run is on a server. Its input goes there, and not to a worker on this Mac.
  func has(_ run: String) -> Bool { byRun[run] != nil }

  /// Sends a frame on a run's channel: `i` keys, `a` the terminal's own answer to the program, `r` the window's size, `n` draw again.
  func send(_ run: String, _ type: Character, _ payload: Data = Data()) {
    byRun[run]?.send(run, type.asciiValue!, payload)
  }

  func detach(_ run: String) {
    byRun.removeValue(forKey: run)?.detach(run)
  }

  fileprivate func gone(_ run: String, from l: Link) { if byRun[run] === l { byRun[run] = nil } }

  /// The page starts over: its terminals are closed, and the connections stay.
  func detachAll() { for run in Array(byRun.keys) { detach(run) } }

  func closeAll() { for l in links.values { l.close() } }

  /// The app is in front again after a phone let its connections lie, or the Mac woke: each is asked whether it still
  /// answers, and one that is down is tried again at once.
  func wake() {
    asleep = false
    for l in links.values { l.wake() }
    #if os(macOS)
    server.rest(false)
    #endif
  }

  #if os(macOS)
  /// The Mac goes to sleep. Its connections end now, so that others see at once that it is off and that you have left,
  /// and not once its silence is noticed. Nothing connects again before `wake`: a Mac asleep is up for moments.
  func sleep() {
    asleep = true
    server.rest(true)
    for l in links.values { l.rest() }
  }
  #endif

  fileprivate var asleep = false
  private let paths = NWPathMonitor()

  /// Another network, or none: a connection over the one before is dead without a word, and shows as standing until it
  /// is asked.
  func watchNetwork() {
    var first = true
    paths.pathUpdateHandler = { [weak self] _ in
      if first { first = false; return }
      guard let self, !self.asleep else { return }
      for l in self.links.values { l.wake() }
    }
    paths.start(queue: .main)
  }
}

/// An invite link, taken apart.
private struct Invite {
  let addrs: [String], pin: String, secret: String

  init?(_ text: String) {
    let s = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard s.hasPrefix("still://join/"), let hash = s.firstIndex(of: "#") else { return nil }
    let parts = s[s.index(s.startIndex, offsetBy: 13)..<hash].split(separator: "/", omittingEmptySubsequences: false)
    let secret = String(s[s.index(after: hash)...])
    let token = { (t: String) in !t.isEmpty && t.count <= 128 && t.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") } }
    guard parts.count == 2, parts[1].count == 43, token(String(parts[1])), secret.count >= 16, token(secret) else { return nil }
    let addrs = parts[0].split(separator: ",").map(String.init)
    guard !addrs.isEmpty, addrs.count <= 8, addrs.allSatisfy({ URL(string: "wss://\($0)/")?.port != nil }) else { return nil }
    self.addrs = addrs
    pin = String(parts[1])
    self.secret = secret
  }
}

/// The connection to one server.
private final class Link {
  unowned let owner: Connect
  /// What the page calls the server, and what its events are named by: its pin, or a computer's id at Still Cloud.
  let pin: String
  var addrs: [String]
  /// Still Cloud and this device's token there, when the server is a computer reached through it:
  /// `wss://<cloud>/app/c/<computer>/`, with Still Cloud's own certificate, and let in on the account's word.
  let through: (url: URL, token: String)?
  /// The server's own pin: the one an invite named, or the one a computer's server showed in its greeting.
  private var key: String
  /// The addresses of the link being joined by, tried before the server's own until the join has ended.
  var offered: [String]?
  var device: String?
  /// Keep it connected: once this Mac has signed in, a connection that drops is made again.
  var wanted = false
  private(set) var up = false
  private(set) var nonce = ""
  private var person = ""
  private var hello: [String: Any] = [:]

  private var conn: NWConnection?
  private var greeted = false
  private var trying = 0  // which address
  private var at = ""     // the address `conn` is to
  private var failures = 0
  private var retry: DispatchWorkItem?
  private var pings: DispatchSourceTimer?
  private var unanswered = 0
  private var heard = 0  // messages, of this connection or one before

  private var nextID: UInt64 = 0
  private var pending: [UInt64: (Any?, String?) -> Void] = [:]
  private var onGreeted: [(String?) -> Void] = []
  private var onUp: [(String?) -> Void] = []

  private var nextChannel: UInt32 = 0
  private var channels: [UInt32: String] = [:]
  private var byRun: [String: UInt32] = [:]
  private var pieces: [UInt32: Data] = [:]  // what came of a long frame so far, by channel

  init(_ owner: Connect, pin: String, addrs: [String], through: (url: URL, token: String)? = nil) {
    self.owner = owner
    self.pin = pin
    self.addrs = addrs
    self.through = through
    key = through == nil ? pin : ""
  }

  func describe() -> [String: Any] {
    ["id": pin, "name": hello["name"] as? String ?? "", "os": hello["os"] as? String ?? "", "version": hello["version"] as? String ?? "",
     "addrs": addrs, "device": device ?? "", "person": person, "pin": key]
  }

  // MARK: connecting

  /// Calls back once the server has said hello, with what went wrong if it never did.
  func whenGreeted(_ done: @escaping (String?) -> Void) {
    if greeted { done(nil); return }
    onGreeted.append(done)
    if conn == nil { trying = 0; dial() }
  }

  /// Calls back once this Mac is signed in.
  func whenUp(_ done: @escaping (String?) -> Void) {
    if up { done(nil); return }
    onUp.append(done)
    if conn == nil { retry?.cancel(); trying = 0; dial() }
  }

  /// Takes the addresses of a link to join by. An address that is being tried is left to answer, and the first
  /// of these comes after it: a server that has moved answers at none of the old ones.
  func offer(_ addrs: [String]) { offered = addrs; if conn != nil, !greeted { trying = -1 } }

  /// Where the server is looked for, in turn.
  func route() -> [String] {
    guard let offered else { return addrs }
    return offered + addrs.filter { !offered.contains($0) }
  }

  /// Where a computer is reached through Still Cloud: its address there, over TLS unless Still Cloud is a
  /// try-out on this computer.
  private var throughURL: URL? {
    guard let t = through, var parts = URLComponents(url: t.url, resolvingAgainstBaseURL: false) else { return nil }
    parts.scheme = t.url.scheme == "http" ? "ws" : "wss"
    parts.path = "/app/c/\(pin)/"
    return parts.url
  }

  private func dial() {
    let to = route()
    let found = through != nil ? (trying == 0 ? throughURL : nil) : trying < to.count ? URL(string: "wss://\(to[trying])/") : nil
    guard conn == nil, !owner.asleep, let url = found else { return }
    at = through == nil ? to[trying] : ""
    let tls = NWProtocolTLS.Options()
    let ws = NWProtocolWebSocket.Options()
    if let through {
      // Still Cloud shows a certificate like any website's, which the system checks. It lets this connection
      // through to the computer on the token's word.
      ws.setAdditionalHeaders([("Authorization", "Bearer \(through.token)")])
    } else {
      sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv13)
      // The server shows a certificate it made itself. What is checked is its key: the one the invite link named.
      let pin = self.pin
      sec_protocol_options_set_verify_block(tls.securityProtocolOptions, { _, trust, done in
        let t = sec_trust_copy_ref(trust).takeRetainedValue()
        guard let k = SecTrustCopyKey(t), let raw = SecKeyCopyExternalRepresentation(k, nil) as Data? else { done(false); return }
        done(Data(SHA256.hash(data: raw)).base64url == pin)
      }, .main)
    }
    let tcp = NWProtocolTCP.Options()
    tcp.noDelay = true
    tcp.connectionTimeout = 8
    ws.autoReplyPing = true
    ws.maximumMessageSize = 17 << 20
    let params = NWParameters(tls: url.scheme == "ws" ? nil : tls, tcp: tcp)
    params.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
    let c = NWConnection(to: .url(url), using: params)
    conn = c
    c.stateUpdateHandler = { [weak self, weak c] st in
      guard let self, let c, self.conn === c else { return }
      switch st {
      case .ready:
        self.receive(c)
      case .failed(let e):
        self.lost(c, self.words(e))
      case .waiting(let e):  // no route, refused, or not the server the link named
        self.lost(c, self.words(e))
      default: break
      }
    }
    c.start(queue: .main)
    // A network that takes a connection and then loses what is said on it would keep this one waiting for good.
    DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self, weak c] in
      if let self, let c, !self.up { self.lost(c, self.through != nil ? "The computer can’t be reached through Still Cloud." : "The server can’t be reached.") }
    }
  }

  private func words(_ e: NWError) -> String {
    if through != nil { return "The computer can’t be reached through Still Cloud." }
    if case .tls = e { return "The server at that address has a different key than the invite named." }
    return "The server can’t be reached."
  }

  private func receive(_ c: NWConnection) {
    c.receiveMessage { [weak self, weak c] data, ctx, _, error in
      guard let self, let c, self.conn === c else { return }
      self.unanswered = 0  // whatever comes shows that it stands
      self.heard += 1
      if let data, !data.isEmpty { self.message(data) }
      if error != nil { self.lost(c, "The connection to the server was lost."); return }
      if let m = ctx?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata, m.opcode == .close {
        self.lost(c, "The server closed the connection.")
        return
      }
      self.receive(c)
    }
  }

  /// The connection is gone: the next address is tried, or, signed in before, it is made again in a while.
  /// One that was closed here (`closing`) is left closed.
  private func lost(_ c: NWConnection, _ why: String, closing: Bool = false) {
    guard conn === c else { return }
    c.stateUpdateHandler = nil
    c.cancel()
    conn = nil
    pings?.cancel()
    pings = nil
    let wasUp = up, wasGreeted = greeted
    up = false
    greeted = false
    let waiting = pending
    pending = [:]
    for done in waiting.values { done(nil, why) }
    for run in channels.values { owner.frame?(run, UInt8(ascii: "c"), Data("offline".utf8)); owner.gone(run, from: self) }
    channels = [:]
    byRun = [:]
    pieces = [:]
    if wasUp { owner.event?(pin, "down", Link.json(["reason": why])) }
    if !closing, !wasGreeted, trying + 1 < route().count { trying += 1; dial(); return }  // the next address may be the one that works from here
    let gs = onGreeted, us = onUp
    onGreeted = []
    onUp = []
    for done in gs { done(lastWord ?? why) }
    for done in us { done(lastWord ?? why) }
    lastWord = nil
    // A computer that was never reached is tried again when the page asks: Still Cloud says when it is on.
    guard wanted, device != nil else { return }
    failures = wasUp ? 0 : failures + 1
    let wait = min(15.0, wasUp ? 1.0 : pow(2.0, Double(min(failures, 4))))
    let w = DispatchWorkItem { [weak self] in
      guard let self, self.conn == nil, self.wanted else { return }
      self.trying = 0
      self.dial()
    }
    retry = w
    DispatchQueue.main.asyncAfter(deadline: .now() + wait, execute: w)
  }

  /// What the server said as it turned this Mac away, which says more than the closed connection after it.
  private var lastWord: String?

  func close() {
    wanted = false
    retry?.cancel()
    if let c = conn { lost(c, "Disconnected.", closing: true) }
  }

  private func signIn() {
    guard let c = conn else { return }
    // Through Still Cloud the server takes this device's key on the account's word, and says which device it is.
    let how = through != nil ? "cloud" : "auth"
    let args: [String: Any] = through != nil
      ? ["device": Connect.deviceName, "key": owner.publicKey, "sig": owner.sign("signin", nonce, key)]
      : ["device": device ?? "", "sig": owner.sign("auth", nonce, key)]
    guard through != nil || device != nil else { return }
    call(how, args, signedIn: false) { [weak self] r, e in
      guard let self else { return }
      if let r = r as? [String: Any] {
        self.signedIn(device: r["device"] as? String ?? self.device ?? "", person: r["person"] as? String ?? "")
        return
      }
      guard self.conn === c else { return }  // the connection went first: no answer, and it is made again
      // Turned away, and not for want of a network: the server no longer knows this Mac. Asking again won't help.
      self.wanted = false
      self.lastWord = e
      self.owner.event?(self.pin, "denied", Link.json(["reason": e ?? ""]))
      self.lost(c, e ?? "The server didn’t let this \(Connect.here) in.")
    }
  }

  func signedIn(device: String, person: String) {
    self.device = device
    self.person = person
    wanted = true
    up = true
    failures = 0
    // The address that answered is asked first from now on, here and in what the page keeps: on another network
    // the ones before it may never answer, and each is waited on for 8 seconds at every connection.
    if let i = addrs.firstIndex(of: at), i > 0 { addrs.remove(at: i); addrs.insert(at, at: 0) }
    let us = onUp
    onUp = []
    for done in us { done(nil) }
    owner.event?(pin, "up", Link.json(describe()))
    pings?.cancel()  // a Mac that joins one more project signs in over the connection it has
    let t = DispatchSource.makeTimerSource(queue: .main)
    unanswered = 0
    t.schedule(deadline: .now() + 8, repeating: 8)
    t.setEventHandler { [weak self] in self?.ping() }
    pings = t
    t.resume()
  }

  /// A connection can die without a word, when the network goes. Two pings with no answer say so, and until then the
  /// server shows as online: 24 seconds.
  private func ping() {
    guard let c = conn else { return }
    if unanswered >= 2 { unanswered = 0; lost(c, "The connection to the server was lost."); return }
    unanswered += 1
    let m = NWProtocolWebSocket.Metadata(opcode: .ping)
    m.setPongHandler(.main) { [weak self] err in if err == nil { self?.unanswered = 0 } }
    c.send(content: Data(), contentContext: .init(identifier: "ping", metadata: [m]), isComplete: true, completion: .idempotent)
  }

  /// Ends the connection, to be made again on `wake`.
  func rest() {
    retry?.cancel()
    if let c = conn { lost(c, "This \(Connect.here) went to sleep.") }
  }

  func wake() {
    guard let c = conn else {
      guard wanted, device != nil else { return }
      retry?.cancel()
      trying = 0
      failures = 0
      dial()
      return
    }
    guard up else { return }
    // On a slow line the answer waits behind what is on its way already, and that shows as well that it stands.
    let before = heard
    let m = NWProtocolWebSocket.Metadata(opcode: .ping)
    m.setPongHandler(.main) { [weak self] err in if err == nil { self?.heard += 1 } }
    c.send(content: Data(), contentContext: .init(identifier: "wake", metadata: [m]), isComplete: true, completion: .idempotent)
    DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [weak self, weak c] in
      if let self, let c, self.heard == before { self.lost(c, "The connection to the server was lost.") }
    }
  }

  // MARK: frames

  private func write(_ channel: UInt32, _ type: UInt8, _ payload: Data) {
    guard let c = conn else { return }
    var f = Data(capacity: 9 + payload.count)
    f.append(le32(channel))
    f.append(type)
    f.append(le32(UInt32(payload.count)))
    f.append(payload)
    let m = NWProtocolWebSocket.Metadata(opcode: .binary)
    c.send(content: f, contentContext: .init(identifier: "frame", metadata: [m]), isComplete: true, completion: .contentProcessed { _ in })
  }

  private func message(_ d: Data) {
    var off = d.startIndex
    while d.endIndex - off >= 9 {
      let channel = d.le32(at: off), type = d[off + 4], len = Int(d.le32(at: off + 5))
      guard d.endIndex - off - 9 >= len else { return }
      var payload = d.subdata(in: (off + 9)..<(off + 9 + len))
      off += 9 + len
      let run = channels[channel]
      if channel != 0, run == nil { continue }  // a frame that was on its way when the channel closed
      // A long frame comes in pieces, `+`, up to one of its own type. Among those of an answer there may be events.
      if type == UInt8(ascii: "+") { pieces[channel, default: Data()].append(payload); continue }
      if channel != 0 || type == UInt8(ascii: "p"), var whole = pieces.removeValue(forKey: channel), type != UInt8(ascii: "c") {
        whole.append(payload)
        payload = whole
      }
      guard let run else { control(type, payload); continue }
      owner.frame?(run, type, payload)
      if type == UInt8(ascii: "c") {
        channels[channel] = nil
        if byRun[run] == channel { byRun[run] = nil; owner.gone(run, from: self) }
      }
    }
  }

  private func control(_ type: UInt8, _ payload: Data) {
    guard let o = try? JSONSerialization.jsonObject(with: payload) as? [String: Any] else { return }
    switch type {
    case UInt8(ascii: "p"):
      guard let id = (o["id"] as? NSNumber)?.uint64Value, let done = pending.removeValue(forKey: id) else { return }
      if let e = o["e"] as? [String: Any] { done(nil, e["message"] as? String ?? "The server refused.") } else { done(o["r"] ?? NSNull(), nil) }
    case UInt8(ascii: "v"):
      let name = o["e"] as? String ?? "", data = o["d"] ?? NSNull()
      switch name {
      case "hello":
        guard let h = data as? [String: Any], let n = h["nonce"] as? String, let p = h["pin"] as? String else { return }
        if through != nil {
          // Still Cloud passed the connection on to the computer's own server, which says so and shows its key.
          guard let who = h["cloud"] as? String, !who.isEmpty else {
            lastWord = "The server on that computer is older than Still Cloud. Update it."
            if let c = conn { lost(c, lastWord!) }
            return
          }
          key = p
        } else if p != pin { return }
        if (h["v"] as? Int ?? 0) > Connect.version {
          lastWord = "This server is newer than your Still. Update Still to connect to it."
          wanted = false
          if let c = conn { lost(c, lastWord!) }
          return
        }
        hello = h
        nonce = n
        greeted = true
        let gs = onGreeted
        onGreeted = []
        for done in gs { done(nil) }
        if device != nil || through != nil, wanted || !onUp.isEmpty { signIn() }
      case "bye":
        lastWord = (data as? [String: Any])?["reason"] as? String
      default:
        owner.event?(pin, name, Link.json(data))
      }
    default: break
    }
  }

  /// Asks the server. `done` gets the answer, or the server's words for why not.
  func call(_ m: String, _ a: [String: Any], signedIn: Bool = true, _ done: @escaping (Any?, String?) -> Void) {
    guard conn != nil, greeted, up || !signedIn else { done(nil, "Not connected to \(hello["name"] as? String ?? "the server")."); return }
    nextID += 1
    pending[nextID] = done
    var a = a
    if !signedIn { a["parts"] = true }  // signing in says that this end takes long frames in pieces
    let body: [String: Any] = ["id": nextID, "m": m, "a": a]
    guard let d = try? JSONSerialization.data(withJSONObject: body) else { pending[nextID] = nil; done(nil, "Bad request"); return }
    write(0, UInt8(ascii: "q"), d)
  }

  // MARK: terminals

  /// `after`: the last of what the page has of this run, in base64. It is told only what came since, where that is found.
  func attach(_ run: String, after: String, _ done: @escaping (Bool) -> Void) {
    if let old = byRun[run] { close(channel: old) }
    nextChannel += 1
    let ch = nextChannel
    channels[ch] = run
    byRun[run] = ch
    // For a program that holds the whole screen, the end of what it printed is enough: it draws again when asked.
    var open: [String: Any] = ["run": run, "channel": ch, "tail": 256 << 10]
#if os(iOS)
    open["short"] = true // a phone asks for the end of any program's output, not all of it
#endif
    if !after.isEmpty { open["after"] = after }
    call("run.open", open) { [weak self] r, _ in
      guard let self else { done(false); return }
      guard r != nil, self.channels[ch] == run else {
        if self.channels[ch] == run { self.channels[ch] = nil }
        if self.byRun[run] == ch { self.byRun[run] = nil; self.owner.gone(run, from: self) }
        done(false)
        return
      }
      self.write(ch, UInt8(ascii: "H"), Data())
      done(true)
    }
  }

  func send(_ run: String, _ type: UInt8, _ payload: Data) {
    if let ch = byRun[run] { write(ch, type, payload) }
  }

  func detach(_ run: String) {
    if let ch = byRun.removeValue(forKey: run) { close(channel: ch) }
  }

  private func close(channel ch: UInt32) {
    channels[ch] = nil
    pieces[ch] = nil
    if up { call("run.close", ["channel": ch]) { _, _ in } }
  }

  static func json(_ v: Any) -> String {
    guard let d = try? JSONSerialization.data(withJSONObject: v, options: [.fragmentsAllowed]) else { return "null" }
    return String(decoding: d, as: UTF8.self)
  }
}

private func le32(_ v: UInt32) -> Data { Data([UInt8(v & 0xff), UInt8(v >> 8 & 0xff), UInt8(v >> 16 & 0xff), UInt8(v >> 24 & 0xff)]) }

private extension Data {
  func le32(at i: Index) -> UInt32 { UInt32(self[i]) | UInt32(self[i + 1]) << 8 | UInt32(self[i + 2]) << 16 | UInt32(self[i + 3]) << 24 }

  /// Base64 in the URL alphabet with no padding, as the server writes keys, pins and signatures.
  var base64url: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }
}
