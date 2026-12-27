import CryptoKit
import Foundation
import Network
#if os(iOS)
import UIKit
#endif

/// Still Connect: projects that live on a server a team shares (server/README.md).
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

  private var links: [String: Link] = [:]  // by the server's pin, which is also how the page names it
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
    l.addrs = inv.addrs + l.addrs.filter { !inv.addrs.contains($0) }
    // A Mac that is on this server already joins one more project there, over the connection it has.
    l.whenGreeted { err in
      if let err { if l.device == nil { self.links[inv.pin] = nil }; fail(err); return }
      let args: [String: Any] = [
        "secret": inv.secret, "name": name, "email": email, "device": Connect.deviceName,
        "key": self.publicKey, "sig": self.sign("join", l.nonce, l.pin),
      ]
      l.call("join", args, signedIn: false) { r, e in
        guard let r = r as? [String: Any], let device = r["device"] as? String else {
          if l.device == nil { l.close(); self.links[inv.pin] = nil }
          fail(e ?? "The server didn’t let this \(Connect.here) in.")
          return
        }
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
      l.attach(run) { ok in reply(ok) }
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

  /// The app is in front again, after a phone let its connections lie: each is asked whether it still answers,
  /// and one that is down is tried again at once.
  func wake() { for l in links.values { l.wake() } }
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
  let pin: String
  var addrs: [String]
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
  private var failures = 0
  private var retry: DispatchWorkItem?
  private var pings: DispatchSourceTimer?
  private var unanswered = 0

  private var nextID: UInt64 = 0
  private var pending: [UInt64: (Any?, String?) -> Void] = [:]
  private var onGreeted: [(String?) -> Void] = []
  private var onUp: [(String?) -> Void] = []

  private var nextChannel: UInt32 = 0
  private var channels: [UInt32: String] = [:]
  private var byRun: [String: UInt32] = [:]

  init(_ owner: Connect, pin: String, addrs: [String]) {
    self.owner = owner
    self.pin = pin
    self.addrs = addrs
  }

  func describe() -> [String: Any] {
    ["id": pin, "name": hello["name"] as? String ?? "", "os": hello["os"] as? String ?? "", "version": hello["version"] as? String ?? "",
     "addrs": addrs, "device": device ?? "", "person": person]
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

  private func dial() {
    guard conn == nil, trying < addrs.count, let url = URL(string: "wss://\(addrs[trying])/") else { return }
    let tls = NWProtocolTLS.Options()
    sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv13)
    // The server shows a certificate it made itself. What is checked is its key: the one the invite link named.
    let pin = self.pin
    sec_protocol_options_set_verify_block(tls.securityProtocolOptions, { _, trust, done in
      let t = sec_trust_copy_ref(trust).takeRetainedValue()
      guard let k = SecTrustCopyKey(t), let raw = SecKeyCopyExternalRepresentation(k, nil) as Data? else { done(false); return }
      done(Data(SHA256.hash(data: raw)).base64url == pin)
    }, .main)
    let tcp = NWProtocolTCP.Options()
    tcp.noDelay = true
    tcp.connectionTimeout = 8
    let ws = NWProtocolWebSocket.Options()
    ws.autoReplyPing = true
    ws.maximumMessageSize = 17 << 20
    let params = NWParameters(tls: tls, tcp: tcp)
    params.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
    let c = NWConnection(to: .url(url), using: params)
    conn = c
    c.stateUpdateHandler = { [weak self, weak c] st in
      guard let self, let c, self.conn === c else { return }
      switch st {
      case .ready:
        self.receive(c)
      case .failed(let e):
        self.lost(c, Link.words(e))
      case .waiting(let e):  // no route, refused, or not the server the link named
        self.lost(c, Link.words(e))
      default: break
      }
    }
    c.start(queue: .main)
  }

  private static func words(_ e: NWError) -> String {
    if case .tls = e { return "The server at that address has a different key than the invite named." }
    return "The server can’t be reached."
  }

  private func receive(_ c: NWConnection) {
    c.receiveMessage { [weak self, weak c] data, ctx, _, error in
      guard let self, let c, self.conn === c else { return }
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
  private func lost(_ c: NWConnection, _ why: String) {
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
    if wasUp { owner.event?(pin, "down", Link.json(["reason": why])) }
    if !wasGreeted, trying + 1 < addrs.count { trying += 1; dial(); return }  // the next address may be the one that works from here
    let gs = onGreeted, us = onUp
    onGreeted = []
    onUp = []
    for done in gs { done(lastWord ?? why) }
    for done in us { done(lastWord ?? why) }
    lastWord = nil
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
    if let c = conn { lost(c, "Disconnected.") }
  }

  private func signIn() {
    guard let device else { return }
    call("auth", ["device": device, "sig": owner.sign("auth", nonce, pin)], signedIn: false) { [weak self] r, e in
      guard let self else { return }
      if let r = r as? [String: Any] { self.signedIn(device: device, person: r["person"] as? String ?? ""); return }
      // Turned away, and not for want of a network: the server no longer knows this Mac. Asking again won't help.
      self.wanted = false
      self.lastWord = e
      self.owner.event?(self.pin, "denied", Link.json(["reason": e ?? ""]))
      if let c = self.conn { self.lost(c, e ?? "The server didn’t let this \(Connect.here) in.") }
    }
  }

  func signedIn(device: String, person: String) {
    self.device = device
    self.person = person
    wanted = true
    up = true
    failures = 0
    let us = onUp
    onUp = []
    for done in us { done(nil) }
    owner.event?(pin, "up", Link.json(describe()))
    let t = DispatchSource.makeTimerSource(queue: .main)
    t.schedule(deadline: .now() + 20, repeating: 20)
    t.setEventHandler { [weak self] in self?.ping() }
    pings = t
    t.resume()
  }

  /// A connection can die without a word, on a laptop that slept or changed networks. Two pings with no answer say so.
  private func ping() {
    guard let c = conn else { return }
    if unanswered >= 2 { unanswered = 0; lost(c, "The connection to the server was lost."); return }
    unanswered += 1
    let m = NWProtocolWebSocket.Metadata(opcode: .ping)
    m.setPongHandler(.main) { [weak self] err in if err == nil { self?.unanswered = 0 } }
    c.send(content: Data(), contentContext: .init(identifier: "ping", metadata: [m]), isComplete: true, completion: .idempotent)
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
    var answered = false
    let m = NWProtocolWebSocket.Metadata(opcode: .ping)
    m.setPongHandler(.main) { err in if err == nil { answered = true } }
    c.send(content: Data(), contentContext: .init(identifier: "wake", metadata: [m]), isComplete: true, completion: .idempotent)
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self, weak c] in
      if let self, let c, !answered { self.lost(c, "The connection to the server was lost.") }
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
      let payload = d.subdata(in: (off + 9)..<(off + 9 + len))
      off += 9 + len
      if channel == 0 { control(type, payload); continue }
      guard let run = channels[channel] else { continue }  // a frame that was on its way when the channel closed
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
        guard let h = data as? [String: Any], let n = h["nonce"] as? String, h["pin"] as? String == pin else { return }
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
        if device != nil, wanted || !onUp.isEmpty { signIn() }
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
    let body: [String: Any] = ["id": nextID, "m": m, "a": a]
    guard let d = try? JSONSerialization.data(withJSONObject: body) else { pending[nextID] = nil; done(nil, "Bad request"); return }
    write(0, UInt8(ascii: "q"), d)
  }

  // MARK: terminals

  func attach(_ run: String, _ done: @escaping (Bool) -> Void) {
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
