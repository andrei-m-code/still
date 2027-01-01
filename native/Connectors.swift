import Foundation

/// The connectors on this Mac (ui/src/connectors.ts): the folder of each, where an agent builds it, with all that is its
/// own in there, its secrets too. Still runs a connector's program itself and gives it the secrets, so no agent needs
/// them. desktop/connectors.go does the same: a change to one goes into both.
///
///     automations/connectors/<id>/                     instructions.md, connector.json, CONNECTOR.md, the program (named <id>)
///     automations/connectors/<id>/                     secrets.env, auth/ of the account "me"
///     automations/connectors/<id>/accounts/<account>/  secrets.env, auth/ of any other
enum Connectors {
  static let limit: TimeInterval = 90 // less than who asked waits for (ASK_WAIT in worker.c)
  private static let most = 2 << 20
  private static let writing = NSLock(), running = NSLock()
  private static var on: [String: [pid_t]] = [:] // the programs at work, by the run of an automation that they are for

  /// A name that is a folder's, and a word in a shell.
  static func plain(_ s: String) -> Bool { s.range(of: "^[a-z0-9][a-z0-9-]{0,39}$", options: .regularExpression) != nil }
  private static func variable(_ s: String) -> Bool { s.range(of: "^[A-Z][A-Z0-9_]{0,63}$", options: .regularExpression) != nil }

  private static func folder(_ parts: String...) -> URL { parts.reduce(Paths.support.appendingPathComponent("automations")) { $0.appendingPathComponent($1) } }
  private static func made(_ u: URL) throws { try FileManager.default.createDirectory(at: u, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]) }
  private static func checked(_ id: String, _ account: String = "me") throws { if !plain(id) || !plain(account) { throw Fail("Bad request") } }

  /// Where an account's secrets lie, and what its program remembers for it.
  private static func home(_ id: String, _ account: String) -> URL { account == "me" ? folder("connectors", id) : folder("connectors", id, "accounts", account) }
  /// What in a connector's folder is its accounts': none of it says what the connector does.
  static let own: Set<String> = ["secrets.env", "secrets.new", "auth", "accounts"]

  /// What is written about it, and changes nothing that it does.
  static let told: Set<String> = ["CONNECTOR.md", "instructions.md"]

  /// Makes a connector's folder, with the note for the agent that builds it, or writes that note anew. `instructions` are what
  /// that agent keeps up from then on: with none given, those that are there stay.
  static func make(_ id: String, note: String, instructions: String?) throws -> [String: Any] {
    try checked(id)
    let dir = folder("connectors", id)
    try made(dir)
    try Data(note.utf8).write(to: dir.appendingPathComponent("CONNECTOR.md"), options: .atomic)
    if let instructions { try Data(instructions.utf8).write(to: dir.appendingPathComponent("instructions.md"), options: .atomic) }
    return ["path": dir.path]
  }

  /// The folder of the sessions that use connectors, with what they are told: the note, under the names by which agents read
  /// it unasked, and how each connector wants to be called. The connectors' own folders are closed to them.
  static func chats(note: String, readmes: [String: String]) throws -> [String: Any] {
    let dir = folder("sessions"), about = dir.appendingPathComponent("guides"), fm = FileManager.default
    try made(about)
    for name in ["CLAUDE.md", "AGENTS.md"] { try Data(note.utf8).write(to: dir.appendingPathComponent(name), options: .atomic) }
    for (id, text) in readmes { try checked(id); try Data(text.utf8).write(to: about.appendingPathComponent(id + ".md"), options: .atomic) }
    for f in (try? fm.contentsOfDirectory(atPath: about.path)) ?? [] where f.hasSuffix(".md") && readmes[String(f.dropLast(3))] == nil { try? fm.removeItem(at: about.appendingPathComponent(f)) }
    return ["path": dir.path]
  }

  /// Each connector: where it is, what it says of itself, whether its program is there, and which secrets each of its
  /// accounts has, by name.
  static func list() -> [[String: Any]] {
    let fm = FileManager.default
    return ((try? fm.contentsOfDirectory(atPath: folder("connectors").path)) ?? []).filter(plain).sorted().map { id in
      let dir = folder("connectors", id)
      var has = ["me": secrets(id, "me").map(\.0)]
      for a in (try? fm.contentsOfDirectory(atPath: dir.appendingPathComponent("accounts").path)) ?? [] where plain(a) { has[a] = secrets(id, a).map(\.0) }
      func text(_ name: String) -> Any { (try? Data(contentsOf: dir.appendingPathComponent(name))).flatMap { $0.count <= 256 << 10 ? String(decoding: $0, as: UTF8.self) : nil } ?? NSNull() }
      return ["id": id, "path": dir.path, "about": text("connector.json"), "readme": text("README.md"), "instructions": text("instructions.md"), "has": has, "runs": fm.isExecutableFile(atPath: dir.appendingPathComponent(id).path)]
    }
  }

  private static func secrets(_ id: String, _ account: String) -> [(String, String)] {
    guard let d = try? Data(contentsOf: home(id, account).appendingPathComponent("secrets.env")) else { return [] }
    return String(decoding: d, as: UTF8.self).split(separator: "\n").compactMap { l in
      l.firstIndex(of: "=").map { (String(l[..<$0]), String(l[$0...].dropFirst())) }
    }
  }

  /// Keeps what was typed in, in a file for this user alone. What the account had besides stays.
  static func keep(_ id: String, _ account: String, _ set: [String: String]) throws -> Bool {
    try checked(id, account)
    for (k, v) in set where !variable(k) || v.isEmpty || v.contains(where: { $0.isNewline || $0 == "\0" }) { throw Fail("Bad request") }
    writing.lock(); defer { writing.unlock() }
    let dir = home(id, account), file = dir.appendingPathComponent("secrets.env"), next = dir.appendingPathComponent("secrets.new")
    try made(dir)
    let all = secrets(id, account).filter { set[$0.0] == nil } + set.sorted { $0.key < $1.key }.map { ($0.key, $0.value) }
    try? FileManager.default.removeItem(at: next)
    // For this user alone from its first byte on.
    guard FileManager.default.createFile(atPath: next.path, contents: Data(all.map { "\($0.0)=\($0.1)\n" }.joined().utf8), attributes: [.posixPermissions: 0o600]),
          Darwin.rename(next.path, file.path) == 0 else { throw Fail("Couldn’t save it on this computer.") }
    return true
  }

  /// Runs a connector's program with the secrets of an account, and gives what it printed. A secret that it prints is
  /// taken out: that keeps one from an agent's record by accident, not from a program made to give it away.
  static func use(_ id: String, _ account: String, _ args: [String], key: String = "") throws -> [String: Any] {
    try checked(id, account)
    let dir = folder("connectors", id), exe = dir.appendingPathComponent(id).path, auth = home(id, account).appendingPathComponent("auth")
    guard FileManager.default.isExecutableFile(atPath: exe) else { throw Fail("There is no program \(id) to run in the connector’s folder.") }
    try made(auth)
    let has = secrets(id, account)
    var env = Env.shared.full
    for (k, v) in has { env[k] = v }
    env["STILL_ACCOUNT"] = account
    env["STILL_AUTH"] = auth.path
    let began = Date()
    var pid: pid_t = 0
    let r = run(exe, args, cwd: dir.path, env: env, timeout: limit, maxOut: most, whole: true) { p in
      pid = p.processIdentifier
      if !key.isEmpty { running.lock(); on[key, default: []].append(pid); running.unlock() }
    }
    if !key.isEmpty { running.lock(); on[key]?.removeAll { $0 == pid }; if on[key]?.isEmpty == true { on[key] = nil }; running.unlock() }
    func clean(_ s: String) -> String { has.sorted { $0.1.count > $1.1.count }.reduce(s) { $1.1.count < 6 ? $0 : $0.replacingOccurrences(of: $1.1, with: "•••") } }
    let late = Date().timeIntervalSince(began) >= limit
    return ["code": late ? 124 : r.code < 0 ? 126 : Int(r.code), "out": clean(String(decoding: r.out.prefix(most), as: UTF8.self)),
            "err": clean(String(r.err.prefix(64 << 10))) + (late ? "\nStopped after \(Int(limit)) seconds.\n" : "")]
  }

  /// Ends what a run of an automation has connectors do just now, with all that those programs started.
  static func stop(_ key: String) -> Bool {
    running.lock(); defer { running.unlock() }
    for p in on[key] ?? [] { kill(-p, SIGKILL) }
    return true
  }

  /// Gives a connector's folder and its program another name. Where its own files and those of automations say the old
  /// one to run it, or as a path, they say the new one. What else still says the old one, the page understands. Asked again
  /// after it was cut off in the middle, it does the rest.
  static func rename(_ id: String, _ to: String) throws -> [String: Any] {
    try checked(id, to)
    writing.lock(); defer { writing.unlock() }
    let fm = FileManager.default, from = folder("connectors", id), dir = folder("connectors", to)
    let begun = !fm.fileExists(atPath: from.path) && fm.fileExists(atPath: dir.path)
    if id == to || own.contains(to) || !begun && (fm.fileExists(atPath: dir.path) || fm.fileExists(atPath: from.appendingPathComponent(to).path)) { throw Fail("There is something by that name already.") }
    if !begun { try fm.moveItem(at: from, to: dir) }
    var isDir: ObjCBool = false
    if fm.fileExists(atPath: dir.appendingPathComponent(id).path, isDirectory: &isDir), !isDir.boolValue {
      do { try fm.moveItem(at: dir.appendingPathComponent(id), to: dir.appendingPathComponent(to)) } catch { try? fm.moveItem(at: dir, to: from); throw error }
    }
    follow(dir, id, to, leaving: ["secrets.env", "secrets.new"])
    for a in (try? fm.contentsOfDirectory(atPath: folder().path)) ?? [] where plain(a) && !["connectors", "sessions"].contains(a) {
      follow(folder(a), id, to, leaving: ["state", "state.before", "out", "runs"])
    }
    return ["path": dir.path]
  }

  /// Texts alone, and each written in place, so that a program can still be run.
  private static func follow(_ dir: URL, _ id: String, _ to: String, leaving: Set<String>) {
    let calls = try! NSRegularExpression(pattern: "(still-session(?:\\.exe)?[\"']?\\s+use\\s+|connectors[/\\\\]+)\(id)([^A-Za-z0-9-]|$)")
    let uses = try! NSRegularExpression(pattern: "(\")\(id)(\\.[a-z0-9-])") // in what an automation may use, and nowhere else there
    let list = try! NSRegularExpression(pattern: "\"use\"\\s*:\\s*\\[[^\\]]*\\]")
    let told = try! NSRegularExpression(pattern: "(\\buse\\s+|`)\(id)([^A-Za-z0-9-]|$)") // how its README names it to agents
    guard let all = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey]) else { return }
    for case let f as URL in all {
      if (all.level == 1 && leaving.contains(f.lastPathComponent)) || ["node_modules", ".git"].contains(f.lastPathComponent) { all.skipDescendants(); continue }
      guard let v = try? f.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]), v.isRegularFile == true, (v.fileSize ?? 0) <= 1 << 20,
            let d = try? Data(contentsOf: f), !d.contains(0), let was = String(data: d, encoding: .utf8) else { continue }
      var now = was
      for r in f.lastPathComponent == "README.md" ? [calls, told] : [calls] {
        now = r.stringByReplacingMatches(in: now, range: NSRange(now.startIndex..., in: now), withTemplate: "$1\(to)$2")
      }
      if f.lastPathComponent == "automation.json" {
        for m in list.matches(in: now, range: NSRange(now.startIndex..., in: now)).reversed() {
          now = uses.stringByReplacingMatches(in: now, range: m.range, withTemplate: "$1\(to)$2")
        }
      }
      if now != was { try? Data(now.utf8).write(to: f) }
    }
  }

  /// Takes a connector away, its secrets with it.
  static func remove(_ id: String) throws -> Bool {
    try checked(id)
    let dir = folder("connectors", id)
    if FileManager.default.fileExists(atPath: dir.path) { try FileManager.default.removeItem(at: dir) }
    return true
  }
}
