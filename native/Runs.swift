import Foundation

/// Talks to still-session processes: spawns runs, attaches over Unix sockets and pumps output to the page.
final class Runs {
  private final class Conn {
    let id: String
    let fd: Int32
    var rsrc: DispatchSourceRead?
    var wsrc: DispatchSourceWrite?
    var inbuf = Data()
    var fullScreen = false  // its program holds the alternate screen, as the worker's info says
    var outbuf = Data()
    init(id: String, fd: Int32) { self.id = id; self.fd = fd }
  }

  private enum Item { case js(String), data(String, Data) }

  private var conns: [String: Conn] = [:]
  /// One buffer for every read: output arrives in many small pieces.
  private var rbuf = [UInt8](repeating: 0, count: 256 * 1024)
  /// The runs attached now. `conns` belongs to the main thread, so work done off it takes this copy along.
  var attached: Set<String> { Set(conns.keys) }
  private var queue: [Item] = []
  private var flushScheduled = false
  var eval: ((String) -> Void)?

  static func valid(_ id: String) -> Bool { !id.isEmpty && id.count <= 32 && id.allSatisfy { ($0 >= "a" && $0 <= "z") || ($0 >= "0" && $0 <= "9") } }
  private func path(_ id: String, _ ext: String) -> String { Paths.runs.appendingPathComponent("\(id).\(ext)").path }

  // MARK: spawn

  /// Starts a worker. Blocks until it reports ready, so call off the main thread.
  func spawn(id: String, cwd: String, argv: [String], cols: Int, rows: Int, env: [String: String]) throws -> [String: Any] {
    guard Runs.valid(id), !argv.isEmpty else { throw Fail("Invalid run") }
    var isDir: ObjCBool = false
    guard FileManager.default.fileExists(atPath: cwd, isDirectory: &isDir), isDir.boolValue else { throw Fail("Workspace not found: \(cwd)") }
    let args = [Paths.worker, "spawn", Paths.runs.path, id, cwd, String(cols), String(rows), "--"] + argv
    let cargs: [UnsafeMutablePointer<CChar>?] = args.map { strdup($0) } + [nil]
    let cenv: [UnsafeMutablePointer<CChar>?] = env.map { strdup("\($0.key)=\($0.value)") } + [nil]
    defer { cargs.forEach { free($0) }; cenv.forEach { free($0) } }

    var pipeFds: [Int32] = [0, 0]
    guard pipe(&pipeFds) == 0 else { throw Fail("pipe failed") }
    var fa: posix_spawn_file_actions_t?
    posix_spawn_file_actions_init(&fa)
    posix_spawn_file_actions_addopen(&fa, 0, "/dev/null", O_RDONLY, 0)
    posix_spawn_file_actions_adddup2(&fa, pipeFds[1], 1)
    posix_spawn_file_actions_adddup2(&fa, pipeFds[1], 2)
    var attr: posix_spawnattr_t?
    posix_spawnattr_init(&attr)
    var noSignals = sigset_t(), allSignals = sigset_t()
    sigemptyset(&noSignals)
    sigfillset(&allSignals)
    posix_spawnattr_setsigmask(&attr, &noSignals)
    posix_spawnattr_setsigdefault(&attr, &allSignals)
    posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF))
    var pid: pid_t = 0
    let rc = posix_spawn(&pid, Paths.worker, &fa, &attr, cargs, cenv)
    posix_spawn_file_actions_destroy(&fa)
    posix_spawnattr_destroy(&attr)
    close(pipeFds[1])
    guard rc == 0 else { close(pipeFds[0]); throw Fail("Cannot start worker: \(String(cString: strerror(rc)))") }
    let h = FileHandle(fileDescriptor: pipeFds[0], closeOnDealloc: true)
    let out = String(decoding: h.readDataToEndOfFile(), as: UTF8.self)
    var st: Int32 = 0
    waitpid(pid, &st, 0)
    let f = out.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: " ")
    guard f.count == 3, f[0] == "ok", let wp = Int(f[1]), let cp = Int(f[2]) else {
      throw Fail(out.isEmpty ? "Worker failed to start" : out.trimmingCharacters(in: .whitespacesAndNewlines))
    }
    return ["pid": wp, "child": cp]
  }

  // MARK: attach

  @discardableResult
  func attach(_ id: String) -> Bool {
    guard Runs.valid(id) else { return false }
    if conns[id] != nil { detach(id) }
    guard let fd = connectSocket(path(id, "sock")) else { return false }
    _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
    let c = Conn(id: id, fd: fd)
    conns[id] = c
    let src = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .main)
    src.setEventHandler { [weak self, weak c] in if let self, let c { self.readable(c) } }
    src.setCancelHandler { close(fd) }
    c.rsrc = src
    src.resume()
    send(id, "H", Data())
    return true
  }

  func detach(_ id: String) {
    guard let c = conns.removeValue(forKey: id) else { return }
    c.wsrc?.cancel()
    c.rsrc?.cancel()
  }

  func detachAll() { for id in Array(conns.keys) { detach(id) } }

  func write(_ id: String, _ d: Data) { send(id, "i", d) }

  func resize(_ id: String, cols: Int, rows: Int) { send(id, "r", Runs.size(cols, rows)) }

  /// A terminal's size as a frame carries it.
  static func size(_ cols: Int, _ rows: Int) -> Data {
    Data([UInt8(cols & 0xff), UInt8(cols >> 8 & 0xff), UInt8(rows & 0xff), UInt8(rows >> 8 & 0xff)])
  }

  func signal(_ id: String, _ sig: Int32) {
    var d = Data(count: 4)
    for i in 0..<4 { d[i] = UInt8(truncatingIfNeeded: sig >> (8 * i)) }
    if conns[id] != nil { send(id, "k", d); return }
    // Not attached: deliver through a short-lived connection.
    guard Runs.valid(id), let fd = connectSocket(path(id, "sock")) else { return }
    var f = Data([UInt8(ascii: "k"), 4, 0, 0, 0]); f.append(d)
    f.withUnsafeBytes { _ = Darwin.write(fd, $0.baseAddress, $0.count) }
    close(fd)
  }

  func nudge(_ id: String) { send(id, "n", Data()) }

  /// What a command in the run is told that asked Still for something: `still-session secret` or `use`.
  func answer(_ id: String, _ ask: String, code: Int, out: String, err: String) {
    let o = Data(out.utf8)
    var d = Data(ask.utf8) + [10]
    for n in [UInt32(truncatingIfNeeded: code), UInt32(o.count)] { for i in 0..<4 { d.append(UInt8(truncatingIfNeeded: n >> (8 * UInt32(i)))) } }
    d.append(o)
    d.append(Data(err.utf8))
    send(id, "a", d)
  }

  private func send(_ id: String, _ type: Character, _ payload: Data) {
    guard let c = conns[id] else { return }
    var f = Data([type.asciiValue!])
    let n = UInt32(payload.count)
    f.append(contentsOf: [UInt8(n & 0xff), UInt8(n >> 8 & 0xff), UInt8(n >> 16 & 0xff), UInt8(n >> 24 & 0xff)])
    f.append(payload)
    c.outbuf.append(f)
    flushOut(c)
  }

  private func flushOut(_ c: Conn) {
    while !c.outbuf.isEmpty {
      let n = c.outbuf.withUnsafeBytes { Darwin.write(c.fd, $0.baseAddress, $0.count) }
      if n > 0 { c.outbuf.removeFirst(n); continue }
      if n < 0 && (errno == EAGAIN || errno == EINTR) {
        if c.wsrc == nil {
          let w = DispatchSource.makeWriteSource(fileDescriptor: c.fd, queue: .main)
          w.setEventHandler { [weak self, weak c] in
            guard let self, let c else { return }
            self.flushOut(c)
            if c.outbuf.isEmpty { c.wsrc?.cancel(); c.wsrc = nil }
          }
          c.wsrc = w
          w.resume()
        }
        return
      }
      closeConn(c)
      return
    }
  }

  private func readable(_ c: Conn) {
    var eof = false
    while true {
      let n = Darwin.read(c.fd, &rbuf, rbuf.count)
      if n > 0 { c.inbuf.append(rbuf, count: n); if n < rbuf.count { break } else { continue } }
      if n < 0 && errno == EINTR { continue }
      if n < 0 && errno == EAGAIN { break }
      eof = true
      break
    }
    var off = 0
    let total = c.inbuf.count
    c.inbuf.withUnsafeBytes { (p: UnsafeRawBufferPointer) in
      while total - off >= 5 {
        let len = Int(p[off + 1]) | Int(p[off + 2]) << 8 | Int(p[off + 3]) << 16 | Int(p[off + 4]) << 24
        if total - off - 5 < len { break }
        let type = p[off]
        let payload = Data(p[(off + 5)..<(off + 5 + len)])
        frame(c, type, payload)
        off += 5 + len
      }
    }
    if off > 0 { c.inbuf.removeFirst(off) }
    if eof { closeConn(c) }
  }

  private func closeConn(_ c: Conn) {
    guard conns[c.id] === c else { return }
    detach(c.id)
    push(.js("__still.closed(\(lit(c.id)))"))
  }

  private func frame(_ c: Conn, _ type: UInt8, _ p: Data) {
    let id = c.id
    switch type {
    case UInt8(ascii: "I"):
      c.fullScreen = p.range(of: Data("\"alt\":1".utf8)) != nil
      push(.js("__still.info(\(lit(id)),\(lit(String(decoding: p, as: UTF8.self))))"))
    case UInt8(ascii: "R"):
      let (d, cut) = c.fullScreen ? Runs.tail(p, keep: 256 << 10) : (p, false)
      push(.js("__still.replay(\(lit(id)),\"\(d.base64EncodedString())\",\(cut))"))
    default: remote(id, type, p)  // 'r' too: a phone may have set another size
    }
  }

  /// A frame of a run on a server, as Connect receives it. It reaches the page the way a local run's does, with
  /// three more: `T`, a replay the server cut to its end, `S`, one of what came since the connection was lost, and
  /// `c`, the channel closed and why. And `r`: the terminal has a new size, which someone else's window set.
  func remote(_ id: String, _ type: UInt8, _ p: Data) {
    let text = { lit(String(decoding: p, as: UTF8.self)) }
    switch type {
    case UInt8(ascii: "o"): push(.data(id, p))
    case UInt8(ascii: "I"): push(.js("__still.info(\(lit(id)),\(text()))"))
    case UInt8(ascii: "R"), UInt8(ascii: "T"), UInt8(ascii: "S"): push(.js("__still.replay(\(lit(id)),\"\(p.base64EncodedString())\",\(type == UInt8(ascii: "T")),\(type == UInt8(ascii: "S")))"))
    case UInt8(ascii: "r"): if p.count >= 4 { push(.js("__still.size(\(lit(id)),\(Int(p[p.startIndex]) | Int(p[p.startIndex + 1]) << 8),\(Int(p[p.startIndex + 2]) | Int(p[p.startIndex + 3]) << 8))")) }
    case UInt8(ascii: "e"): push(.js("__still.ev(\(lit(id)),\(text()))"))
    case UInt8(ascii: "x"): push(.js("__still.exit(\(lit(id)),\(text()))"))
    case UInt8(ascii: "c"): push(.js("__still.closed(\(lit(id)),\(text()))"))
    default: break
    }
  }

  /// The end of a replay, for a program that holds the whole screen: what it printed long ago is painted over,
  /// megabytes of it in a long session, and it draws its screen again when asked. Cut on a record boundary,
  /// behind a record for the size in effect there.
  static func tail(_ d: Data, keep: Int) -> (Data, Bool) {
    guard d.count > keep else { return (d, false) }
    var off = 0
    var size = Data()
    d.withUnsafeBytes { (p: UnsafeRawBufferPointer) in
      while off + 13 <= p.count, p.count - off > keep {
        let len = Int(p[off + 1]) | Int(p[off + 2]) << 8 | Int(p[off + 3]) << 16 | Int(p[off + 4]) << 24
        if off + 13 + len > p.count { break }
        if p[off] == UInt8(ascii: "r") && len >= 4 { size = Data(p[off..<(off + 13 + len)]) }
        off += 13 + len
      }
    }
    guard off > 0 else { return (d, false) }
    return (size + d.suffix(d.count - off), true)
  }

  // MARK: pumping to the page

  private func push(_ item: Item) {
    if case let .data(id, d) = item, case .data(let lid, var ld)? = queue.last, lid == id {
      queue.removeLast() // so the bytes are added in place, not copied each time
      ld.append(d)
      queue.append(.data(id, ld))
    } else {
      queue.append(item)
    }
    if !flushScheduled {
      flushScheduled = true
      // Output after a quiet moment (a typed character coming back) goes to the page at once, with whatever this
      // turn of the run loop still reads. A stream is gathered for a few milliseconds at a time instead.
      let quiet = DispatchTime.now().uptimeNanoseconds - lastFlush > 8_000_000
      DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(quiet ? 0 : 4)) { [weak self] in self?.flush() }
    }
  }

  private var lastFlush: UInt64 = 0
  private func flush() {
    flushScheduled = false
    lastFlush = DispatchTime.now().uptimeNanoseconds
    guard !queue.isEmpty else { return }
    // One script for the batch, each call in a try of its own: one that throws would take the rest with it,
    // another session's output and all.
    var js = ""
    for item in queue {
      js += "try{"
      switch item {
      case let .js(s): js += s
      case let .data(id, d):
        js += "__still.d(\(lit(id)),\""
        js += d.base64EncodedString()
        js += "\")"
      }
      js += "}catch(e){console.error(e)}"
    }
    queue.removeAll(keepingCapacity: true)
    eval?(js)
  }

  // MARK: status and history

  func status(_ ids: [String], attached: Set<String>) -> [String: Any] {
    var out: [String: Any] = [:]
    for id in ids where Runs.valid(id) {
      if attached.contains(id) { out[id] = ["s": "live"]; continue }
      if let fd = connectSocket(path(id, "sock")) { close(fd); out[id] = ["s": "live"]; continue }
      if let e = try? String(contentsOfFile: path(id, "exit"), encoding: .utf8) {
        let f = e.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: " ").compactMap { Double($0) }
        if f.count == 3 { out[id] = ["s": "exited", "code": Int(f[0]), "sig": Int(f[1]), "ended": f[2]]; continue }
      }
      let hasLog = FileManager.default.fileExists(atPath: path(id, "log"))
      out[id] = ["s": hasLog ? "lost" : "none"]
    }
    return out
  }

  /// The tail of a run's journal, cut on a record boundary, with the dimensions in effect at the cut.
  func history(_ id: String, max: Int) -> [String: Any] {
    // Mapped, not read: a journal is walked from its start, up to 64 MB of it, for the little that is returned.
    func journal(_ ext: String) -> Data? { try? Data(contentsOf: URL(fileURLWithPath: path(id, ext)), options: .mappedIfSafe) }
    guard Runs.valid(id), let now = journal("log") else { return ["none": true] }
    // The worker starts its journal over once it is large and keeps the one before, which goes in front while
    // the new one is short.
    let parts = [now.count < max ? journal("log.1") : nil, now].compactMap { $0 }
    var cols = 80, rows = 24, cutCols = 80, cutRows = 24, cut = false, trunc = false
    var last: UInt64 = 0
    var exit = "", out = Data()
    var before = 0, after = parts.reduce(0) { $0 + $1.count }  // the records walked, and the bytes still ahead
    for d in parts {
      after -= d.count
      var off = 0, from = 0
      d.withUnsafeBytes { (p: UnsafeRawBufferPointer) in
        while off + 13 <= d.count {
          if !cut && d.count - off + after <= max { cut = true; from = off; cutCols = cols; cutRows = rows; trunc = before + off > 0 }
          let t = p[off]
          let len = Int(p[off + 1]) | Int(p[off + 2]) << 8 | Int(p[off + 3]) << 16 | Int(p[off + 4]) << 24
          var ts: UInt64 = 0
          for i in 0..<8 { ts |= UInt64(p[off + 5 + i]) << (8 * UInt64(i)) }
          if off + 13 + len > d.count { break }  // torn tail
          if t == UInt8(ascii: "r") && len >= 4 {
            cols = Int(p[off + 13]) | Int(p[off + 14]) << 8
            rows = Int(p[off + 15]) | Int(p[off + 16]) << 8
          }
          if t == UInt8(ascii: "x") { exit = String(decoding: d[(off + 13)..<(off + 13 + len)], as: UTF8.self) }
          last = ts
          off += 13 + len
        }
      }
      if cut { out.append(d[from..<off]) }
      before += off
    }
    if !cut { cutCols = cols; cutRows = rows; trunc = before > 0 }
    return ["cols": cutCols, "rows": cutRows, "b64": out.base64EncodedString(), "trunc": trunc, "exit": exit, "last": Double(last)]
  }

  /// A folder that holds Still's plugin for Antigravity, for one run: the server of its tools, and what to know of them.
  /// It is a path, or what went wrong.
  func plugin(_ id: String, mcp: String, rule: String) -> Any {
    guard Runs.valid(id) else { return ["error": "Bad request"] }
    let top = URL(fileURLWithPath: path(id, "plugin")), dir = top.appendingPathComponent(".agents/plugins/still")
    do {
      try FileManager.default.createDirectory(at: dir.appendingPathComponent("rules"), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
      for (name, text) in ["plugin.json": "{\"name\":\"still\"}", "mcp_config.json": mcp, "rules/AGENTS.md": rule] {
        try Data(text.utf8).write(to: dir.appendingPathComponent(name))
      }
      return top.path
    } catch { return ["error": error.localizedDescription] }
  }

  func deleteHistory(_ ids: [String]) {
    for id in ids where Runs.valid(id) {
      for ext in ["log", "log.1", "exit", "err", "plugin"] { try? FileManager.default.removeItem(atPath: path(id, ext)) }
      // A worker that was killed leaves its socket. One that answers still runs, and stays within reach.
      if let fd = connectSocket(path(id, "sock")) { close(fd) } else { unlink(path(id, "sock")) }
    }
  }

  /// Ids of every run whose worker answers.
  func liveIds() -> [String] {
    let names = (try? FileManager.default.contentsOfDirectory(atPath: Paths.runs.path)) ?? []
    return names.filter { $0.hasSuffix(".sock") }.map { String($0.dropLast(5)) }.filter { id in
      if conns[id] != nil { return true }
      if let fd = connectSocket(path(id, "sock")) { close(fd); return true }
      return false
    }
  }

  func historyBytes() -> Int {
    let fm = FileManager.default
    let names = (try? fm.contentsOfDirectory(atPath: Paths.runs.path)) ?? []
    return names.filter { $0.hasSuffix(".log") || $0.hasSuffix(".log.1") }.reduce(0) { acc, n in
      acc + ((try? fm.attributesOfItem(atPath: Paths.runs.appendingPathComponent(n).path)[.size] as? Int) ?? 0)
    }
  }
}

struct Fail: Error, CustomStringConvertible {
  let description: String
  init(_ s: String) { description = s }
}

func connectSocket(_ path: String) -> Int32? {
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  guard fd >= 0 else { return nil }
  var addr = sockaddr_un()
  addr.sun_family = sa_family_t(AF_UNIX)
  let bytes = Array(path.utf8)
  guard bytes.count < MemoryLayout.size(ofValue: addr.sun_path) else { close(fd); return nil }
  withUnsafeMutableBytes(of: &addr.sun_path) { p in
    for (i, b) in bytes.enumerated() { p[i] = b }
    p[bytes.count] = 0
  }
  var on: Int32 = 1
  setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
  let r = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
  if r != 0 { close(fd); return nil }
  return fd
}

/// A JavaScript string literal for any string.
func lit(_ s: String) -> String {
  let d = try! JSONSerialization.data(withJSONObject: [s], options: [.withoutEscapingSlashes])
  let a = String(decoding: d, as: UTF8.self)
  return String(a.dropFirst().dropLast())
}
