import Foundation
import WebKit

// MARK: - Paths

enum Paths {
  /// STILL_DATA_DIR points a development instance at separate data, so it can run beside the installed app.
  static let custom = ProcessInfo.processInfo.environment["STILL_DATA_DIR"].flatMap { $0.isEmpty ? nil : $0 }
  static let support: URL = {
    let u = custom.map { URL(fileURLWithPath: $0) }
      ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Still")
    try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    return u
  }()
  static let runs: URL = {
    let u = support.appendingPathComponent("runs")
    try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    return u
  }()
  static let workspace = support.appendingPathComponent("workspace.json")
  /// The menu bar's titles in the language last spoken.
  static let titles = support.appendingPathComponent("titles.json")
  static let worker: String = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/still-session").path
  static let ui: URL = Bundle.main.resourceURL!.appendingPathComponent("ui")
  static let home = NSHomeDirectory()
}

/// Files a message takes along that have no lasting place of their own: a picture off the clipboard, or a screenshot
/// dragged from its thumbnail, which macOS takes away a moment later. They go where the system clears up by itself.
enum Attached {
  private static func place(_ name: String) throws -> URL {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("still/" + UUID().uuidString.prefix(8).lowercased())
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    // Agents take a path off their prompt line: one with nothing to quote is read the same by all of them.
    let plain = name.map { $0.isASCII && ($0.isLetter || $0.isNumber || "._-".contains($0)) ? $0 : "-" }
    return dir.appendingPathComponent(String(plain.suffix(80)))
  }
  static func keep(_ data: Data, name: String) throws -> String {
    let to = try place(name)
    try data.write(to: to)
    return to.path
  }
  /// Where a dropped file is to be found from now on.
  static func lasting(_ path: String) -> String {
    var dir: ObjCBool = false
    guard path.contains("/TemporaryItems/"), FileManager.default.fileExists(atPath: path, isDirectory: &dir), !dir.boolValue,
          let to = try? place((path as NSString).lastPathComponent), (try? FileManager.default.copyItem(atPath: path, toPath: to.path)) != nil else { return path }
    return to.path
  }
}

// MARK: - Running helper commands

struct Output { var code: Int32; var out: Data; var err: String; var text: String { String(decoding: out, as: UTF8.self) } }

/// Runs a program and returns what it wrote. Past `timeout` it is told to end, then killed. Once it is gone, what
/// it wrote is waited for a moment and no longer: something it started may hold the pipes open for good (a daemon
/// out of a shell's startup file), and whoever waits here would wait with it. With `whole`, what it started ends with it
/// when its time is up.
func run(_ exe: String, _ args: [String], cwd: String? = nil, env: [String: String]? = nil, input: Data? = nil,
         timeout: TimeInterval = 15, maxOut: Int = 32 << 20, whole: Bool = false, begun: ((Process) -> Void)? = nil) -> Output {
  let p = Process()
  p.executableURL = URL(fileURLWithPath: exe)
  p.arguments = args
  if let cwd { p.currentDirectoryURL = URL(fileURLWithPath: cwd) }
  p.environment = env ?? Env.shared.full
  let o = Pipe(), e = Pipe(), i = Pipe()
  p.standardOutput = o
  p.standardError = e
  p.standardInput = input == nil ? FileHandle.nullDevice : i
  var out = Data(), err = Data()
  let exited = DispatchSemaphore(value: 0), drained = DispatchSemaphore(value: 0), lock = NSLock()
  p.terminationHandler = { _ in exited.signal() }
  do { try p.run() } catch { return Output(code: -1, out: Data(), err: "\(error.localizedDescription)") }
  begun?(p)
  // Read as it comes, with no thread parked on a pipe: the page asks about many folders at once.
  func gather(_ pipe: Pipe, _ take: @escaping (Data) -> Void) {
    pipe.fileHandleForReading.readabilityHandler = { h in
      let d = h.availableData
      if d.isEmpty { h.readabilityHandler = nil; drained.signal(); return }
      lock.lock(); take(d); lock.unlock()
    }
  }
  gather(o) { if out.count < maxOut { out.append($0) } }
  gather(e) { if err.count < maxOut { err.append($0) } }
  if let input {
    DispatchQueue.global().async {
      let w = i.fileHandleForWriting
      _ = fcntl(w.fileDescriptor, F_SETNOSIGPIPE, 1) // it may end without reading, and that must not end Still
      try? w.write(contentsOf: input)
      try? w.close()
    }
  }
  if exited.wait(timeout: .now() + timeout) == .timedOut {
    if whole { kill(-p.processIdentifier, SIGKILL) } // it leads a group of its own
    p.terminate()
    if exited.wait(timeout: .now() + 2) == .timedOut { kill(p.processIdentifier, SIGKILL); _ = exited.wait(timeout: .now() + 2) }
  }
  let limit = DispatchTime.now() + 1
  if drained.wait(timeout: limit) == .timedOut || drained.wait(timeout: limit) == .timedOut {
    o.fileHandleForReading.readabilityHandler = nil
    e.fileHandleForReading.readabilityHandler = nil
  }
  lock.lock(); defer { lock.unlock() }
  return Output(code: p.isRunning ? -1 : p.terminationStatus, out: out, err: String(decoding: err, as: UTF8.self))
}

// MARK: - Login environment

/// Resolves the user's login-shell environment once, the way a fresh Terminal window would see it.
final class Env {
  static let shared = Env()
  static func loginShell() -> String {
    if let pw = getpwuid(getuid()), let s = pw.pointee.pw_shell { return String(cString: s) }
    return "/bin/zsh"
  }
  let shell = Env.loginShell()
  /// launchd-like minimal environment used to start interactive login shells.
  let base: [String: String]
  private(set) var full: [String: String]
  private var ready = false
  private var waiters: [() -> Void] = []
  private let lock = NSLock()

  init() {
    let cur = ProcessInfo.processInfo.environment
    var b: [String: String] = [
      "HOME": NSHomeDirectory(), "USER": NSUserName(), "LOGNAME": NSUserName(), "SHELL": Env.loginShell(),
      "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "TMPDIR": NSTemporaryDirectory(),
    ]
    for k in ["LANG", "LC_ALL", "LC_CTYPE", "SSH_AUTH_SOCK", "__CF_USER_TEXT_ENCODING"] { if let v = cur[k] { b[k] = v } }
    if b["LANG"] == nil && b["LC_ALL"] == nil { b["LANG"] = "en_US.UTF-8" }
    base = b
    full = b
  }

  func resolve() {
    DispatchQueue.global(qos: .userInitiated).async {
      let b = self.base
      let marker = "__STILL_ENV_7f3a__"
      let r = run(self.shell, ["-ilc", "printf '%s' \(marker); command env -0"], cwd: NSHomeDirectory(), env: b, timeout: 6)
      var env = b
      if let range = r.out.range(of: Data(marker.utf8), options: .backwards) {
        let tail = r.out[range.upperBound...]
        for chunk in tail.split(separator: 0) {
          let s = String(decoding: chunk, as: UTF8.self)
          guard let eq = s.firstIndex(of: "=") else { continue }
          env[String(s[..<eq])] = String(s[s.index(after: eq)...])
        }
      } else {
        env["PATH"] = ["/opt/homebrew/bin", "/usr/local/bin", "\(NSHomeDirectory())/.local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].joined(separator: ":")
      }
      for k in ["_", "SHLVL", "PWD", "OLDPWD", "TERM", "TERM_PROGRAM", "TERM_PROGRAM_VERSION", "TERM_SESSION_ID", "CLAUDECODE",
                "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "STILL_SOCK", "STILL_RUN_ID"] { env.removeValue(forKey: k) }
      self.lock.lock()
      self.full = env
      self.ready = true
      let w = self.waiters
      self.waiters = []
      self.lock.unlock()
      w.forEach { $0() }
    }
  }

  func whenReady(_ f: @escaping () -> Void) {
    lock.lock()
    if ready { lock.unlock(); f(); return }
    waiters.append(f)
    lock.unlock()
  }

  func which(_ name: String) -> String? {
    if name.hasPrefix("/") { return FileManager.default.isExecutableFile(atPath: name) ? name : nil }
    var dirs = (full["PATH"] ?? "").split(separator: ":").map(String.init)
    if name == "claude" { dirs += ["\(NSHomeDirectory())/.local/bin", "\(NSHomeDirectory())/.claude/local", "/opt/homebrew/bin", "/usr/local/bin"] }
    if name == "agy" { dirs += ["\(NSHomeDirectory())/.local/bin", "/opt/homebrew/bin", "/usr/local/bin"] }
    // Codex also ships inside its desktop app.
    if name == "codex" { dirs += ["\(NSHomeDirectory())/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin"] }
    for d in dirs {
      let p = (d as NSString).appendingPathComponent(name)
      if FileManager.default.isExecutableFile(atPath: p) { return p }
    }
    return nil
  }
}

// MARK: - Files

enum FS {
  static func list(_ dir: String, top: String?) -> [[String: Any]] {
    guard let names = try? FileManager.default.contentsOfDirectory(atPath: dir) else { return [] }
    var out: [[String: Any]] = []
    var dirsForIgnore: [String] = []
    let realTop = top.map { real($0) }
    for n in names where n != ".git" && n != ".DS_Store" {
      let p = (dir as NSString).appendingPathComponent(n)
      var st = stat()
      guard lstat(p, &st) == 0 else { continue }
      var isDir = (st.st_mode & S_IFMT) == S_IFDIR
      let isLink = (st.st_mode & S_IFMT) == S_IFLNK
      var outside = false
      if isLink {
        var t = stat()
        if stat(p, &t) == 0 { isDir = (t.st_mode & S_IFMT) == S_IFDIR }
        if let rt = realTop { let r = real(p); outside = !(r == rt || r.hasPrefix(rt + "/")) }
      }
      var e: [String: Any] = ["n": n, "d": isDir]
      if isLink { e["l"] = true }
      if outside { e["out"] = true }
      out.append(e)
      dirsForIgnore.append(isDir && !isLink ? n + "/" : n) // git stops at a path that leads through a link
    }
    if top != nil, !dirsForIgnore.isEmpty, let git = Env.shared.which("git") {
      let input = Data(dirsForIgnore.joined(separator: "\0").utf8 + [0])
      let r = run(git, Git.look + ["check-ignore", "-z", "--stdin"], cwd: dir, env: Git.env, input: input, timeout: 5)
      let ignored = Set(r.out.split(separator: 0).map { String(decoding: $0, as: UTF8.self).trimmingCharacters(in: CharacterSet(charactersIn: "/")) })
      if !ignored.isEmpty { for i in out.indices where ignored.contains(out[i]["n"] as! String) { out[i]["ig"] = true } }
    }
    out.sort {
      let ad = $0["d"] as! Bool, bd = $1["d"] as! Bool
      if ad != bd { return ad }
      return ($0["n"] as! String).localizedStandardCompare($1["n"] as! String) == .orderedAscending
    }
    return out
  }

  static func read(_ path: String, max: Int) -> [String: Any] {
    var st = stat()
    guard stat(path, &st) == 0 else { return ["error": String(cString: strerror(errno))] }
    if (st.st_mode & S_IFMT) == S_IFDIR { return ["error": "Is a folder"] }
    if (st.st_mode & S_IFMT) != S_IFREG { return ["error": "Not a file"] }  // opening a pipe would wait for good
    guard let h = FileHandle(forReadingAtPath: path) else { return ["error": "Permission denied"] }
    defer { try? h.close() }
    let d = (try? h.read(upToCount: max)) ?? Data()
    let size = Int(st.st_size)
    let mtime = Double(st.st_mtimespec.tv_sec) * 1000 + Double(st.st_mtimespec.tv_nsec) / 1e6
    let probe = d.prefix(8000)
    if probe.contains(0) { return ["bin": true, "size": size, "mtime": mtime] }
    // Bytes that aren't UTF-8 show as replacement characters, and a save would write those: `lossy` says so.
    let strict = String(data: d, encoding: .utf8)
    var text = strict ?? String(decoding: d, as: UTF8.self)
    if size > max, let nl = text.lastIndex(of: "\n") { text = String(text[...nl]) }
    return ["text": text, "size": size, "trunc": size > max, "mtime": mtime, "lossy": strict == nil]
  }

  /// A whole file as it is, to send to another computer: one over `max` stays where it is.
  static func bytes(_ path: String, max: Int) -> [String: Any] {
    var st = stat()
    guard stat(path, &st) == 0 else { return ["error": String(cString: strerror(errno))] }
    if (st.st_mode & S_IFMT) == S_IFDIR { return ["error": "Is a folder"] }
    if (st.st_mode & S_IFMT) != S_IFREG { return ["error": "Not a file"] }
    if Int(st.st_size) > max { return ["size": Int(st.st_size), "big": true] }
    guard let d = FileManager.default.contents(atPath: path) else { return ["error": "Permission denied"] }
    return ["data": d.base64EncodedString(), "size": d.count]
  }

  /// Saves an edited file in place, keeping its mode and links. With `mtime`, only if the file hasn't changed
  /// on disk since it was read. Not by writing a file beside it and renaming that: a hard link, a file mounted
  /// into a container and whoever has it open would be left with the old one.
  static func write(_ path: String, text: String, mtime: Double?) -> [String: Any] {
    var st = stat()
    guard stat(path, &st) == 0 else { return ["error": "This file no longer exists."] }
    if (st.st_mode & S_IFMT) == S_IFDIR { return ["error": "Is a folder"] }
    if (st.st_mode & S_IFMT) != S_IFREG { return ["error": "Not a file"] }
    let now = Double(st.st_mtimespec.tv_sec) * 1000 + Double(st.st_mtimespec.tv_nsec) / 1e6
    if let m = mtime, abs(m - now) > 1 { return ["conflict": true] }
    guard let h = FileHandle(forUpdatingAtPath: path) else { return ["error": "Still can’t write this file. Check its permissions."] }
    defer { try? h.close() }
    // Written over what is there and cut to length after, so the file is never empty on the way. When the new
    // text doesn't go in (a full disk), what was there is put back.
    let old = (try? h.readToEnd()) ?? Data()
    func put(_ d: Data) throws {
      try h.seek(toOffset: 0)
      try h.write(contentsOf: d)
      try h.truncate(atOffset: UInt64(d.count))
      try h.synchronize()
    }
    do { try put(Data(text.utf8)) } catch {
      let back = (try? put(old)) != nil
      return ["error": error.localizedDescription + (back ? "" : " The file may be incomplete now.")]
    }
    return ["mtime": statInfo(path)["mtime"] ?? now]
  }

  static func statInfo(_ path: String) -> [String: Any] {
    var st = stat()
    guard stat(path, &st) == 0 else { return ["exists": false] }
    let mtime = Double(st.st_mtimespec.tv_sec) * 1000 + Double(st.st_mtimespec.tv_nsec) / 1e6
    return ["exists": true, "dir": (st.st_mode & S_IFMT) == S_IFDIR, "size": Int(st.st_size), "mtime": mtime,
            "dev": Int(st.st_dev), "ino": Int(st.st_ino)]
  }

  static func real(_ p: String) -> String {
    guard let r = realpath(p, nil) else { return p }
    defer { free(r) }
    return String(cString: r)
  }

  /// All files under a root, for quick open. Uses Git's view when available.
  static func walk(_ root: String, limit: Int = 60000) -> [String] {
    if let git = Env.shared.which("git") {
      let r = run(git, Git.look + ["ls-files", "-co", "--exclude-standard", "-z"], cwd: root, env: Git.env, timeout: 10)
      if r.code == 0 { return r.out.split(separator: 0).prefix(limit).map { String(decoding: $0, as: UTF8.self) } }
    }
    var out: [String] = []
    let skip: Set<String> = ["node_modules", ".git", "build", "dist", ".next", "target", "DerivedData", ".venv"]
    guard let en = FileManager.default.enumerator(at: URL(fileURLWithPath: root), includingPropertiesForKeys: [.isDirectoryKey],
                                                  options: [.skipsHiddenFiles, .skipsPackageDescendants]) else { return out }
    let base = root.hasSuffix("/") ? root : root + "/"
    for case let u as URL in en {
      if skip.contains(u.lastPathComponent) { en.skipDescendants(); continue }
      if (try? u.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true { continue }
      out.append(String(u.path.dropFirst(base.count)))
      if out.count >= limit { break }
    }
    return out
  }
}

// MARK: - Git

enum Git {
  static var exe: String? { Env.shared.which("git") }
  /// Before the command wherever Still calls git by itself, to read. A repository's own config and hooks can name
  /// programs for git to run, and a folder that is only looked at must not run any: no file system monitor, no
  /// hooks, and no repository that merely lies among the files, which a clone can bring along. (`shared/git` in Go.)
  static let look = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "safe.bareRepository=explicit"]
  /// A file's name is that file, never a pattern: `app/[id]/page.tsx` would match `app/i/page.tsx` too.
  static let safe = look + ["--literal-pathspecs", "-c", "core.quotepath=off", "-c", "color.ui=false", "-c", "log.showSignature=false"]
  /// The environment of those calls. An object that is missing stays missing: git would fetch it with the program
  /// the repository names.
  static var env: [String: String] { Env.shared.full.merging(["GIT_NO_LAZY_FETCH": "1"]) { $1 } }

  /// Git for what reads the files of a checkout, which git puts through filters first. A filter is a program: the
  /// user's own run, as Git LFS does, and those of the repository's config don't, nor do the extensions it names
  /// for Git LFS. They are set over in the environment, since `-c` splits a name at its first "=".
  private static func runFiles(_ git: String, _ args: [String], cwd: String, maxOut: Int = 32 << 20) -> Output {
    var env = Git.env
    let r = run(git, safe + ["config", "--show-scope", "--includes", "-z", "--get-regexp", #"^(filter|lfs\.extension)\."#], cwd: cwd, env: env, timeout: 5)
    guard r.code == 0 || r.code == 1 else { return r } // 1: there are none
    var mine: [String: String] = [:], theirs = Set<String>()
    let l = r.out.split(separator: 0, omittingEmptySubsequences: false).map { String(decoding: $0, as: UTF8.self) }
    for i in stride(from: 0, to: l.count - 1, by: 2) { // the scope, then the key and its value on a line each
      let kv = l[i + 1].split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
      if l[i] == "local" || l[i] == "worktree" { theirs.insert(kv[0]) } else { mine[kv[0]] = kv.count > 1 ? kv[1] : "true" }
    }
    var n = Int(env["GIT_CONFIG_COUNT"] ?? "") ?? 0
    for key in theirs {
      let lfs = key.hasPrefix("lfs.")
      if lfs, mine[key] == nil, !key.hasSuffix(".clean"), !key.hasSuffix(".smudge") { continue }
      env["GIT_CONFIG_KEY_\(n)"] = key
      env["GIT_CONFIG_VALUE_\(n)"] = mine[key] ?? (lfs ? "cat" : "") // with no program at all Git LFS fails, and the status with it
      n += 1
    }
    env["GIT_CONFIG_COUNT"] = String(n)
    return run(git, safe + args, cwd: cwd, env: env, timeout: 20, maxOut: maxOut)
  }

  static func info(_ path: String) -> [String: Any] {
    guard let git = exe else { return ["git": false] }
    let r = run(git, safe + ["rev-parse", "--show-toplevel", "--git-dir", "--git-common-dir"], cwd: path, env: env, timeout: 5)
    guard r.code == 0 else { return ["git": false] }
    let l = r.text.split(separator: "\n").map(String.init)
    guard l.count >= 3 else { return ["git": false] }
    func abs(_ s: String) -> String { s.hasPrefix("/") ? s : FS.real((path as NSString).appendingPathComponent(s)) }
    let b = run(git, safe + ["symbolic-ref", "--short", "-q", "HEAD"], cwd: path, env: env, timeout: 5)
    var branch = b.text.trimmingCharacters(in: .whitespacesAndNewlines)
    if branch.isEmpty {
      let h = run(git, safe + ["rev-parse", "--short", "HEAD"], cwd: path, env: env, timeout: 5)
      branch = h.code == 0 ? "@" + h.text.trimmingCharacters(in: .whitespacesAndNewlines) : ""
    }
    return ["git": true, "top": l[0], "worktree": abs(l[1]) != abs(l[2]), "branch": branch]
  }

  /// A submodule shows when it is on another commit, not for its edited files: to find those, git would run what
  /// the submodule's own config names.
  static func status(_ root: String) -> [String: Any] {
    guard let git = exe else { return ["error": "Git is not installed"] }
    let r = runFiles(git, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--ignore-submodules=dirty"], cwd: root)
    if r.code != 0 { return ["error": r.err.trimmingCharacters(in: .whitespacesAndNewlines)] }
    return ["raw": r.text]
  }

  static func diff(_ root: String, _ path: String, _ kind: String) -> [String: Any] {
    guard let git = exe else { return ["error": "Git is not installed"] }
    let common = ["--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short", "--ignore-submodules=dirty"]
    let args: [String]
    switch kind {
    case "untracked": args = ["diff", "--no-index"] + common + ["--", "/dev/null", path]
    case "staged", "unstaged", "": args = kind == "staged" ? ["diff", "--cached", "-M"] + common + ["--", path] : ["diff"] + common + ["--", path]
    default: // a commit: what it changed in this file
      guard !kind.hasPrefix("-") else { return ["error": "Not a revision."] }
      args = ["show", "--format=", "-M"] + common + [kind, "--", path]
    }
    let r = runFiles(git, args, cwd: root, maxOut: 8 << 20)
    if r.code > 1, r.err.contains("lazy fetching disabled") {
      return ["error": "This file’s contents aren’t on this computer: the repository is a partial clone."]
    }
    if r.code > 1 { return ["error": r.err.trimmingCharacters(in: .whitespacesAndNewlines)] }
    return ["text": r.text]
  }

  /// Everything that changes a checkout, or reads its branches and history. Each `op` maps to fixed arguments;
  /// names and revisions from the page never start an option, and paths always follow `--`.
  static func act(_ root: String, _ a: [String: Any]) -> [String: Any] {
    guard let git = exe else { return ["error": "Git is not installed"] }
    let op = a["op"] as? String ?? "", paths = a["paths"] as? [String] ?? [], name = a["name"] as? String ?? ""
    var env = Env.shared.full
    env["GIT_TERMINAL_PROMPT"] = "0" // no terminal to ask in: fail instead of waiting
    env["GIT_EDITOR"] = "true"
    env["GIT_MERGE_AUTOEDIT"] = "no"
    // What changes the checkout is the user's own doing, and runs the repository's hooks and filters as git does.
    let reads = ["message", "branches", "log", "files"].contains(op)
    func g(_ args: [String], timeout: TimeInterval = 30, input: Data? = nil) -> Output {
      reads ? run(git, safe + args, cwd: root, env: Git.env, timeout: timeout)
        : run(git, ["--literal-pathspecs", "-c", "core.quotepath=off", "-c", "color.ui=false"] + args, cwd: root, env: env, input: input, timeout: timeout)
    }
    func done(_ r: Output) -> [String: Any] {
      let err = r.err.trimmingCharacters(in: .whitespacesAndNewlines), out = r.text.trimmingCharacters(in: .whitespacesAndNewlines)
      return r.code == 0 ? ["text": r.text, "note": err] : ["error": err.isEmpty ? (out.isEmpty ? "Git failed (\(r.code))." : out) : err]
    }
    func plain(_ s: String) -> Bool { !s.isEmpty && !s.hasPrefix("-") && !s.contains("\n") }
    switch op {
    // "." is the folder shown, which may lie inside a larger repository: the rest of it is left alone.
    case "stage": return done(g(["add", "-A", "--"] + (paths.isEmpty ? ["."] : paths)))
    case "unstage":
      let r = g(["reset", "-q", "--"] + paths)
      return r.code == 0 ? done(r) : done(g(["rm", "-r", "-q", "--cached", "--"] + paths)) // no commit yet
    case "discard":
      let fresh = a["untracked"] as? [String] ?? []
      if !paths.isEmpty { let r = g(["restore", "--worktree", "--"] + paths); if r.code != 0 { return done(r) } }
      if !fresh.isEmpty { let r = g(["clean", "-f", "-q", "--"] + fresh); if r.code != 0 { return done(r) } }
      return ["text": ""]
    case "commit":
      let msg = a["message"] as? String ?? ""
      if a["all"] as? Bool == true { let r = g(["add", "-A", "--", "."]); if r.code != 0 { return done(r) } }
      return done(g(["commit", "-q", "-F", "-"] + (a["amend"] as? Bool == true ? ["--amend"] : []), timeout: 120, input: Data(msg.utf8)))
    case "undo": return done(g(["reset", "--soft", "HEAD~1"]))
    case "message": return done(g(["log", "-1", "--format=%B"]))
    case "branches":
      return done(g(["for-each-ref", "--sort=-committerdate", "--format=%(refname)%09%(upstream:short)%09%(HEAD)", "refs/heads", "refs/remotes"]))
    case "switch": return plain(name) ? done(g(["switch", name], timeout: 60)) : ["error": "Not a branch name."]
    case "branch": return plain(name) ? done(g(["switch", "-c", name], timeout: 60)) : ["error": "Not a branch name."]
    case "fetch": return done(g(["fetch", "--prune"], timeout: 180))
    case "pull": return done(g(["pull"], timeout: 300))
    case "push":
      if g(["rev-parse", "--abbrev-ref", "@{u}"]).code == 0 { return done(g(["push"], timeout: 300)) }
      let remotes = g(["remote"]).text.split(separator: "\n").map(String.init)
      guard let remote = remotes.contains("origin") ? "origin" : remotes.first else { return ["error": "This repository has no remote to push to."] }
      return done(g(["push", "-u", remote, "HEAD"], timeout: 300))
    case "log":
      let n = min(max(a["max"] as? Int ?? 40, 1), 500)
      let r = g(["log", "-n", String(n), "--format=%H%x09%h%x09%an%x09%at%x09%s"])
      if r.code != 0 { return ["text": "", "ahead": ""] } // no commit yet
      // The commits no remote has yet. A repository with no remote has nothing to push to, so none are marked.
      let remote = !g(["remote"]).text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      let up = remote ? g(["rev-list", "-n", "500", "HEAD", "--not", "--remotes"]) : Output(code: 1, out: Data(), err: "")
      return ["text": r.text, "ahead": up.code == 0 ? up.text : ""]
    case "files":
      guard plain(name) else { return ["error": "Not a revision."] }
      let r = g(["show", "--format=", "--name-status", "-M", "--relative", name, "--"])
      // Telling a renamed file takes its contents, which a partial clone may not have.
      return done(r.code == 0 ? r : g(["show", "--format=", "--name-status", "--no-renames", "--relative", name, "--"]))
    default: return ["error": "Unknown Git action."]
    }
  }
}

// MARK: - Listening ports per process tree

/// The processes of this Mac: which one started which, and what they were started with. `shared/proc` is the same in Go.
enum Procs {
  struct Entry { let pid, up, group, tty: Int }

  private static func sysctl(_ mib: [Int32]) -> [UInt8] {
    var mib = mib
    for _ in 0..<5 { // it can grow between the asking and the reading
      var size = 0
      guard Darwin.sysctl(&mib, u_int(mib.count), nil, &size, nil, 0) == 0, size > 0 else { return [] }
      size += size / 8
      var buf = [UInt8](repeating: 0, count: size)
      if Darwin.sysctl(&mib, u_int(mib.count), &buf, &size, nil, 0) == 0 { return Array(buf.prefix(size)) }
      if errno != ENOMEM { return [] }
    }
    return []
  }

  static func all() -> [Int: Entry] {
    var out: [Int: Entry] = [:]
    sysctl([CTL_KERN, KERN_PROC, KERN_PROC_ALL]).withUnsafeBytes { raw in
      for i in 0..<raw.count / MemoryLayout<kinfo_proc>.stride {
        let k = raw.loadUnaligned(fromByteOffset: i * MemoryLayout<kinfo_proc>.stride, as: kinfo_proc.self), pid = Int(k.kp_proc.p_pid)
        out[pid] = Entry(pid: pid, up: Int(k.kp_eproc.e_ppid), group: Int(k.kp_eproc.e_pgid), tty: Int(k.kp_eproc.e_tdev))
      }
    }
    return out
  }

  static func kids(_ all: [Int: Entry]) -> [Int: [Int]] {
    var kids: [Int: [Int]] = [:]
    for e in all.values where e.pid != e.up { kids[e.up, default: []].append(e.pid) }
    return kids
  }

  /// What it was started with, of which a long word and a long list are cut. Claude sets its shell up in front of the
  /// command that it was given, which begins at an eval.
  private static func argv(_ pid: Int) -> [String] {
    let raw = sysctl([CTL_KERN, KERN_PROCARGS2, Int32(pid)]) // how many, the program's path, zeros, then each
    guard raw.count > 4 else { return [] }
    let n = raw.withUnsafeBytes { Int($0.loadUnaligned(as: Int32.self)) }
    var at = 4
    while at < raw.count, raw[at] != 0 { at += 1 }
    while at < raw.count, raw[at] == 0 { at += 1 }
    var out: [String] = []
    while out.count < min(n, 24), at < raw.count {
      let end = raw[at...].firstIndex(of: 0) ?? raw.count, word = String(decoding: raw[at..<end], as: UTF8.self)
      if word.count > 240, let given = word.range(of: "eval '") {
        let rest = word[given.lowerBound...]
        out.append(rest.count > 1000 ? rest.prefix(1000) + "…" : String(rest))
      } else { out.append(word.count > 240 ? word.prefix(240) + "…" : word) }
      at = end + 1
    }
    return out
  }

  /// The ordinary files a process has open, by their number: 1 is what it prints.
  static func files(_ pid: Int) -> [Int: String] {
    let row = MemoryLayout<proc_fdinfo>.stride, size = proc_pidinfo(Int32(pid), PROC_PIDLISTFDS, 0, nil, 0)
    guard size > 0 else { return [:] }
    var fds = [proc_fdinfo](repeating: proc_fdinfo(), count: Int(size) / row + 16), out: [Int: String] = [:]
    let n = Int(proc_pidinfo(Int32(pid), PROC_PIDLISTFDS, 0, &fds, Int32(fds.count * row))) / row
    for f in fds.prefix(max(n, 0)) where f.proc_fdtype == UInt32(PROX_FDTYPE_VNODE) {
      var v = vnode_fdinfowithpath()
      guard proc_pidfdinfo(Int32(pid), f.proc_fd, PROC_PIDFDVNODEPATHINFO, &v, Int32(MemoryLayout<vnode_fdinfowithpath>.size)) > 0,
            v.pvip.vip_vi.vi_stat.vst_mode & S_IFMT == S_IFREG else { continue }
      out[Int(f.proc_fd)] = withUnsafeBytes(of: &v.pvip.vip_path) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }
    return out
  }

  /// Each session's program and all that runs below it, itself first and each after the one that started it. `own`
  /// says that it has a terminal to itself, not that of the one that started it.
  static func below(_ pids: [String: Int]) -> [String: Any] {
    let all = all(), kids = kids(all)
    return pids.mapValues { root in
      guard root > 1, all[root] != nil else { return [] as [Any] }
      var next = [root], seen = Set<Int>(), out: [Any] = []
      while !next.isEmpty, out.count < 200 {
        let pid = next.removeFirst()
        guard seen.insert(pid).inserted, let e = all[pid] else { continue }
        out.append(["pid": pid, "up": e.up, "own": e.tty > 0 && e.group == pid && e.tty != all[e.up]?.tty, "argv": argv(pid)] as [String: Any])
        next += (kids[pid] ?? []).sorted()
      }
      return out
    }
  }
}

enum Ports {
  /// Whether any of these shells is running something.
  static func busy(_ shells: [Int]) -> Bool {
    if shells.isEmpty { return false }
    let kids = Procs.kids(Procs.all())
    return kids.isEmpty || shells.contains { kids[$0] != nil } // with no answer, it may be
  }

  /// Listening TCP ports per process tree. Ids in `skipRoot` ignore the root's own sockets (Claude's internal port).
  static func scan(_ pids: [String: Int], skipRoot: Set<String> = []) -> [String: [Int]] {
    guard !pids.isEmpty else { return [:] }
    let kids = Procs.kids(Procs.all())
    let lsof = run("/usr/sbin/lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"], timeout: 8)
    var byPid: [Int: Set<Int>] = [:]
    var cur = 0
    for line in lsof.text.split(separator: "\n") {
      if line.hasPrefix("p") { cur = Int(line.dropFirst()) ?? 0 }
      else if line.hasPrefix("n"), let c = line.lastIndex(of: ":"), let port = Int(line[line.index(after: c)...]) { byPid[cur, default: []].insert(port) }
    }
    var out: [String: [Int]] = [:]
    for (id, root) in pids {
      var stack = [root], seen = Set<Int>(), ports = Set<Int>()
      while let p = stack.popLast(), seen.count < 2000 {
        if !seen.insert(p).inserted { continue }
        if !(p == root && skipRoot.contains(id)) { ports.formUnion(byPid[p] ?? []) }
        stack += kids[p] ?? []
      }
      if !ports.isEmpty { out[id] = ports.sorted() }
    }
    return out
  }
}

/// Serves image files to the page as still-img:///<absolute path>. Only image types, read off the main thread.
final class ImageScheme: NSObject, WKURLSchemeHandler {
  static let types: [String: String] = [
    "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp",
    "svg": "image/svg+xml", "bmp": "image/bmp", "ico": "image/x-icon", "tif": "image/tiff", "tiff": "image/tiff",
    "heic": "image/heic", "heif": "image/heif", "avif": "image/avif",
  ]
  private var stopped = Set<ObjectIdentifier>()

  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    let id = ObjectIdentifier(task)
    guard let url = task.request.url, let type = Self.types[url.pathExtension.lowercased()] else {
      task.didFailWithError(URLError(.unsupportedURL)); return
    }
    let path = url.path
    DispatchQueue.global(qos: .userInitiated).async {
      var st = stat()
      let data: Data? = stat(path, &st) == 0 && (st.st_mode & S_IFMT) == S_IFREG && st.st_size <= 256 << 20 ? FileManager.default.contents(atPath: path) : nil
      DispatchQueue.main.async {
        guard self.stopped.remove(id) == nil else { return }
        guard let data = data else { task.didFailWithError(URLError(.fileDoesNotExist)); return }
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [
          "Content-Type": type, "Content-Length": String(data.count), "Cache-Control": "no-store",
        ])!)
        task.didReceive(data)
        task.didFinish()
      }
    }
  }

  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) { stopped.insert(ObjectIdentifier(task)) }
}

/// Claude Code caches the plan usage it last fetched in ~/.claude.json (`cachedUsageUtilization`).
/// Returns the two limits the sidebar shows and every limit Claude lists (all models, per model),
/// with the time Claude fetched them.
enum ClaudeUsage {
  private static let lock = NSLock()
  private static var seen = "", answer: Any = NSNull()

  /// Asked every minute and whenever Still comes to the front, and the file holds much besides: it is read again
  /// only when it has changed.
  static func cached() -> Any {
    let path = Paths.home + "/.claude.json"
    var st = stat()
    guard stat(path, &st) == 0 else { return NSNull() }
    let stamp = "\(st.st_mtimespec.tv_sec).\(st.st_mtimespec.tv_nsec) \(st.st_size)"
    lock.lock(); defer { lock.unlock() }
    if stamp != seen { answer = read(path); seen = stamp }
    return answer
  }

  private static func read(_ path: String) -> Any {
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
          let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let c = root["cachedUsageUtilization"] as? [String: Any],
          let at = c["fetchedAtMs"] as? Double,
          let u = c["utilization"] as? [String: Any] else { return NSNull() }
    let plain = ISO8601DateFormatter(), frac = ISO8601DateFormatter()
    frac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    func win(_ key: String) -> Any {
      guard let w = u[key] as? [String: Any], let pct = w["utilization"] as? Double,
            let r = w["resets_at"] as? String, let d = plain.date(from: r) ?? frac.date(from: r) else { return NSNull() }
      return ["pct": pct, "resets": d.timeIntervalSince1970 * 1000]
    }
    let shares = u["weekly_scoped_shares"] as? [[String: Any]] ?? []
    let limits: [[String: Any]] = (u["limits"] as? [[String: Any]] ?? []).enumerated().compactMap { i, l in
      guard let pct = l["percent"] as? Double else { return nil }
      var o: [String: Any] = ["kind": l["kind"] as? String ?? "", "group": l["group"] as? String ?? "", "pct": pct]
      let scope = l["scope"] as? [String: Any]
      if let n = (scope?["model"] as? [String: Any])?["display_name"] as? String ?? (scope?["surface"] as? [String: Any])?["display_name"] as? String { o["name"] = n }
      if let r = l["resets_at"] as? String, let d = plain.date(from: r) ?? frac.date(from: r) { o["resets"] = d.timeIntervalSince1970 * 1000 }
      if let a = shares.first(where: { $0["limit_index"] as? Int == i })?["allowance_percent_of_weekly"] as? Double { o["allowance"] = a }
      return o
    }
    var out: [String: Any] = ["at": at, "session": win("five_hour"), "week": win("seven_day"), "limits": limits]
    // The limit resets the account holds. Claude Code asks for them only from its own /usage view and the like,
    // so most copies come without: no "resets" then, and the page keeps the last it saw.
    if let e = u["cedar_ember"] as? [String: Any] {
      // The one Claude Code would use next comes first.
      let next = e["next_grant_id"] as? String, can = e["eligible"] as? Bool ?? true
      let grants = (e["grants"] as? [[String: Any]] ?? []).enumerated().sorted { a, b in
        let fa = a.element["id"] as? String == next, fb = b.element["id"] as? String == next
        return fa != fb ? fa : a.offset < b.offset
      }.map { $0.element }
      out["resets"] = grants.compactMap { g -> [String: Any]? in
        guard let left = g["resets_left"] as? Double, left > 0 else { return nil }
        var o: [String: Any] = ["name": g["label"] as? String ?? "Limit reset", "left": left, "usable": can && (g["usable_now"] as? Bool ?? true)]
        // What it would give back: how much is used of the limits it clears. One that clears the week is a whole reset;
        // the others clear a model's own limit.
        let clears = g["clears"] as? [String] ?? [], used = g["percent_used"] as? [String: Any] ?? [:]
        o["whole"] = clears.isEmpty || clears.contains("seven_day")
        if let most = (clears.isEmpty ? Array(used.keys) : clears).compactMap({ used[$0] as? Double }).max() { o["used"] = most }
        if let r = g["ends_at"] as? String, let d = plain.date(from: r) ?? frac.date(from: r) { o["until"] = d.timeIntervalSince1970 * 1000 }
        return o
      }
    }
    // Extra usage, paid for once a limit is reached: amounts come in the currency's smallest unit.
    if let e = u["extra_usage"] as? [String: Any], e["is_enabled"] as? Bool == true {
      let unit = pow(10, e["decimal_places"] as? Double ?? 2)
      var x: [String: Any] = ["used": (e["used_credits"] as? Double ?? 0) / unit, "currency": e["currency"] as? String ?? "USD"]
      if let l = e["monthly_limit"] as? Double { x["limit"] = l / unit }
      if let p = e["utilization"] as? Double { x["pct"] = p }
      out["extra"] = x
    }
    return out
  }

  /// Claude Code's own /usage command fetches fresh usage and saves it to the same place, without a
  /// model call and, with --no-session-persistence, without leaving a session behind.
  static func fetch() -> Any {
    if let claude = Env.shared.which("claude") {
      _ = run(claude, ["-p", "/usage", "--no-session-persistence"], cwd: Paths.support.path, timeout: 30)
    }
    return cached()
  }
}

/// Codex keeps each conversation as a rollout file, `rollout-<time>-<thread id>.jsonl`, under its
/// sessions folder by day. Old ones are compressed (`.jsonl.zst`) or moved to `archived_sessions`.
enum Codex {
  static var home: String { Env.shared.full["CODEX_HOME"] ?? Paths.home + "/.codex" }

  /// Codex's own answer about the account, asked of its app server: the limits as they stand now, and the
  /// limit resets it holds. It only reads: nothing here uses a reset.
  static func account() -> Any {
    let r = ask("account/rateLimits/read", cwd: Paths.support.path)
    guard let r, let rl = r["rateLimits"] as? [String: Any] else { return NSNull() }
    var out: [String: Any] = ["at": Date().timeIntervalSince1970 * 1000, "session": NSNull(), "week": NSNull()]
    for k in ["primary", "secondary"] {
      guard let win = rl[k] as? [String: Any], let pct = win["usedPercent"] as? Double,
            let mins = win["windowDurationMins"] as? Double, let at = win["resetsAt"] as? Double else { continue }
      out[mins <= 24 * 60 ? "session" : "week"] = ["pct": pct, "resets": at * 1000]
    }
    let credits = r["rateLimitResetCredits"] as? [String: Any]
    var resets: [[String: Any]] = (credits?["credits"] as? [[String: Any]] ?? []).compactMap { c in
      guard c["status"] as? String == "available" else { return nil }
      var o: [String: Any] = ["name": c["title"] as? String ?? "Limit reset", "left": 1, "usable": true]
      if let e = c["expiresAt"] as? Double { o["until"] = e * 1000 }
      return o
    }
    if resets.isEmpty, let n = credits?["availableCount"] as? Double, n > 0 { resets = [["name": "Limit reset", "left": n, "usable": true]] }
    out["resets"] = resets
    return out
  }

  /// Asks Codex's app server one thing and closes it.
  static func ask(_ method: String, _ params: [String: Any]? = nil, cwd: String) -> [String: Any]? {
    guard let codex = Env.shared.which("codex") else { return nil }
    let p = Process(), inp = Pipe(), outp = Pipe()
    p.executableURL = URL(fileURLWithPath: codex)
    p.arguments = ["app-server"]
    p.environment = Env.shared.full
    p.currentDirectoryURL = URL(fileURLWithPath: cwd)
    p.standardInput = inp
    p.standardOutput = outp
    p.standardError = FileHandle.nullDevice
    guard (try? p.run()) != nil else { return nil }
    let w = inp.fileHandleForWriting
    _ = fcntl(w.fileDescriptor, F_SETNOSIGPIPE, 1)  // it may be gone by the time we write
    func send(_ o: [String: Any]) {
      guard var d = try? JSONSerialization.data(withJSONObject: o) else { return }
      d.append(10)
      try? w.write(contentsOf: d)
    }
    let done = DispatchSemaphore(value: 0), lock = NSLock()
    var answer: [String: Any]?
    DispatchQueue.global().async {
      var buf = Data()
      read: while true {
        let d = outp.fileHandleForReading.availableData
        if d.isEmpty { break }
        buf.append(d)
        while let nl = buf.firstIndex(of: 10) {
          let line = buf.subdata(in: buf.startIndex..<nl)
          buf.removeSubrange(buf.startIndex...nl)
          guard let o = try? JSONSerialization.jsonObject(with: line) as? [String: Any], let id = o["id"] as? Int else { continue }
          if id == 0 { send(["method": "initialized"]); send(["id": 1, "method": method].merging(params.map { ["params": $0] } ?? [:]) { a, _ in a }) }
          if id == 1 { lock.lock(); answer = o["result"] as? [String: Any]; lock.unlock(); break read }
        }
      }
      done.signal()
    }
    let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
    send(["id": 0, "method": "initialize", "params": ["clientInfo": ["name": "still", "title": "Still", "version": version]]])
    _ = done.wait(timeout: .now() + 20)
    try? w.close()
    if p.isRunning { p.terminate() }
    lock.lock()
    defer { lock.unlock() }
    return answer
  }

  private static func rollouts(_ dirs: [String] = ["sessions", "archived_sessions"]) -> [String] {
    var out: [String] = []
    for d in dirs {
      let root = "\(home)/\(d)"
      guard let e = FileManager.default.enumerator(atPath: root) else { continue }
      for case let f as String in e where f.contains("rollout-") { out.append("\(root)/\(f)") }
    }
    return out
  }

  /// The conversation whose id is `id`, or starts with it: the terminal title carries a shortened id.
  static func session(_ id: String) -> Any {
    guard id.count >= 8, let re = try? NSRegularExpression(pattern: "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}") else { return NSNull() }
    for f in rollouts() {
      let name = (f as NSString).lastPathComponent
      guard name.contains(id), let m = re.firstMatch(in: name, range: NSRange(name.startIndex..., in: name)),
            let r = Range(m.range, in: name), name[r].hasPrefix(id) else { continue }
      return ["id": String(name[r]), "path": f]
    }
    return NSNull()
  }

  /// The models Codex lists in its own picker, each with its effort levels, from the list it caches.
  static func models() -> Any {
    guard let d = FileManager.default.contents(atPath: "\(home)/models_cache.json"),
          let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let all = o["models"] as? [[String: Any]] else { return [] }
    return all.filter { $0["visibility"] as? String == "list" }.compactMap { m -> [String: Any]? in
      guard let id = m["slug"] as? String else { return nil }
      let efforts = (m["supported_reasoning_levels"] as? [[String: Any]] ?? []).compactMap { $0["effort"] as? String }
      return ["id": id, "name": m["display_name"] as? String ?? id, "efforts": efforts, "effort": m["default_reasoning_level"] as? String ?? ""]
    }
  }

  /// Whether its config leaves open when it asks before it leaves its sandbox (`CodexOpen` in shared/runs).
  static func open() -> Bool {
    let path = "\(home)/config.toml"
    guard let text = try? String(contentsOfFile: path, encoding: .utf8) else { return !FileManager.default.fileExists(atPath: path) }
    return text.range(of: #"(?m)^[ \t]*\[?[ \t]*"?(approval_policy|approvals_reviewer|sandbox_mode|default_permissions|profile)"?[ \t]*[.=\]]"#, options: .regularExpression) == nil
  }

  /// The model and effort Codex uses when it's given none: the top of its config.toml.
  static func defaults() -> Any {
    var out: [String: String] = [:]
    let text = (try? String(contentsOfFile: "\(home)/config.toml", encoding: .utf8)) ?? ""
    for line in text.split(separator: "\n") {
      if line.hasPrefix("[") { break }
      let kv = line.split(separator: "=", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
      guard kv.count == 2, kv[1].count > 2, kv[1].hasPrefix("\""), kv[1].hasSuffix("\"") else { continue }
      if kv[0] == "model" { out["model"] = String(kv[1].dropFirst().dropLast()) }
      if kv[0] == "model_reasoning_effort" { out["effort"] = String(kv[1].dropFirst().dropLast()) }
    }
    return out
  }

  /// The same for Claude, from its user settings: `efforts` are the levels it keeps per model.
  static func claudeDefaults() -> Any {
    guard let d = FileManager.default.contents(atPath: Paths.home + "/.claude/settings.json"),
          let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return [String: Any]() }
    var out: [String: Any] = [:]
    if let m = o["model"] as? String { out["model"] = m }
    out["efforts"] = (o["modelSettings"] as? [String: [String: Any]] ?? [:]).compactMapValues { $0["effortLevel"] as? String }
    return out
  }

  /// What marks a rollout's line as one that records limits. A week's rollouts are many megabytes of which a few
  /// lines matter, so they are searched as bytes.
  private static let limits = Data("\"rate_limits\"".utf8)

  /// The weekly limit over the last week, as `[time, percent, resets]` (ms): every reading the week's
  /// conversations recorded, oldest first.
  static func history() -> Any {
    let fm = FileManager.default, since = Date().addingTimeInterval(-8 * 86400)
    let frac = ISO8601DateFormatter()
    frac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    var out: [[Double]] = []
    for f in rollouts(["sessions"]) where f.hasSuffix(".jsonl") {
      guard let m = (try? fm.attributesOfItem(atPath: f))?[.modificationDate] as? Date, m > since,
            let data = try? Data(contentsOf: URL(fileURLWithPath: f), options: .mappedIfSafe) else { continue }
      for line in data.split(separator: 0x0A) where line.count < 20_000 && line.range(of: limits) != nil {
        guard let o = try? JSONSerialization.jsonObject(with: Data(line)) as? [String: Any],
              let at = (o["timestamp"] as? String).flatMap({ frac.date(from: $0) }),
              let rl = (o["payload"] as? [String: Any])?["rate_limits"] as? [String: Any] else { continue }
        for k in ["primary", "secondary"] {
          guard let w = rl[k] as? [String: Any], let pct = w["used_percent"] as? Double,
                let mins = w["window_minutes"] as? Double, mins > 24 * 60, let r = w["resets_at"] as? Double else { continue }
          out.append([at.timeIntervalSince1970 * 1000, pct, r * 1000])
        }
      }
    }
    return out.sorted { $0[0] < $1[0] }
  }

  /// The account's limits, as the conversation written to last recorded them after its latest turn. With a limit used
  /// up, Codex adds a record that names neither: the one before it counts.
  static func usage() -> Any {
    let fm = FileManager.default
    let newest = rollouts(["sessions"]).filter { $0.hasSuffix(".jsonl") }
      .compactMap { f in ((try? fm.attributesOfItem(atPath: f))?[.modificationDate] as? Date).map { (f, $0) } }
      .max { $0.1 < $1.1 }
    guard let (path, mtime) = newest, let h = FileHandle(forReadingAtPath: path) else { return NSNull() }
    defer { try? h.close() }
    let size = (try? h.seekToEnd()) ?? 0
    try? h.seek(toOffset: size > (1 << 20) ? size - (1 << 20) : 0)
    // The cut may land inside a character, or a line: either way that line isn't JSON, and is passed over.
    let tail = (try? h.readToEnd()) ?? Data()
    for line in tail.split(separator: 0x0A).reversed() where line.range(of: limits) != nil {
      guard let o = try? JSONSerialization.jsonObject(with: Data(line)) as? [String: Any],
            let rl = (o["payload"] as? [String: Any])?["rate_limits"] as? [String: Any] else { continue }
      let frac = ISO8601DateFormatter()
      frac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
      let at = (o["timestamp"] as? String).flatMap { frac.date(from: $0) } ?? mtime
      var out: [String: Any] = ["at": at.timeIntervalSince1970 * 1000, "session": NSNull(), "week": NSNull()]
      for k in ["primary", "secondary"] {
        guard let w = rl[k] as? [String: Any], let pct = w["used_percent"] as? Double,
              let mins = w["window_minutes"] as? Double, let r = w["resets_at"] as? Double else { continue }
        out[mins <= 24 * 60 ? "session" : "week"] = ["pct": pct, "resets": r * 1000]
      }
      if out["session"] is NSNull, out["week"] is NSNull { continue }
      return out
    }
    return NSNull()
  }
}

/// Antigravity's CLI keeps its settings and conversations under ~/.gemini/antigravity-cli, and answers for its
/// account itself: neither call runs a model or leaves a conversation behind.
enum Antigravity {
  static var home: String { Paths.home + "/.gemini/antigravity-cli" }

  /// The account's limits as they stand, by bucket (`gemini-5h`, `3p-weekly`…), in the shape its status line gives them.
  static func usage() -> Any {
    guard let agy = Env.shared.which("agy") else { return NSNull() }
    let r = run(agy, ["usage", "--json"], cwd: Paths.support.path, timeout: 30)
    guard let o = try? JSONSerialization.jsonObject(with: r.out) as? [String: Any],
          let groups = ((o["command"] as? [String: Any])?["data"] as? [String: Any])?["groups"] as? [[String: Any]] else { return NSNull() }
    var quota: [String: Any] = [:]
    for b in groups.flatMap({ $0["buckets"] as? [[String: Any]] ?? [] }) { if let id = b["id"] as? String { quota[id] = b } }
    return quota.isEmpty ? NSNull() : ["at": Date().timeIntervalSince1970 * 1000, "quota": quota]
  }

  /// The models it offers, a line each: the id and the name, once for every effort.
  static func models() -> Any {
    guard let agy = Env.shared.which("agy") else { return [] }
    return String(decoding: run(agy, ["models"], cwd: Paths.support.path, timeout: 30).out, as: UTF8.self)
      .split(whereSeparator: \.isNewline).compactMap { line -> [String: String]? in
        let f = line.split(separator: "\t").map { $0.trimmingCharacters(in: .whitespaces) }
        return f.count == 2 && !f[0].contains(" ") ? ["id": f[0], "name": f[1]] : nil
      }
  }

  /// The model it uses when it's given none, as its picker names it.
  static func defaults() -> Any {
    guard let d = FileManager.default.contents(atPath: home + "/settings.json"),
          let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let m = o["model"] as? String, !m.isEmpty else { return [String: String]() }
    return ["model": m]
  }

  /// A conversation it has, by its id.
  static func session(_ id: String) -> Any {
    guard UUID(uuidString: id) != nil else { return NSNull() }
    for ext in ["db", "pb"] {
      let p = "\(home)/conversations/\(id).\(ext)"
      if FileManager.default.fileExists(atPath: p) { return ["id": id, "path": p] }
    }
    return NSNull()
  }
}
