import CryptoKit
import Foundation

/// This Mac on Still Cloud. The account's other devices, and people it invites, reach what runs here through a
/// still-cloud-connector that Still fetches from Still Cloud, links to the account and runs beside itself for as long as it is
/// open. It opens no port: it connects out to Still Cloud, and shows the projects that were chosen for it alone.
/// Everything of it is in `server` in the data folder. desktop/server.go is the same for Windows and Linux.
final class Server {
  private let dir = Paths.support.appendingPathComponent("server")
  private var bin: URL { dir.appendingPathComponent("bin") }
  private var program: String { bin.appendingPathComponent("still-cloud-connector").path }
  /// Fetching, linking and starting, one after another.
  private let work = DispatchQueue(label: "still.server")
  private let lock = NSLock()
  private var process: Process?
  private var input: FileHandle?
  /// Nothing starts any more: Still is quitting, or the account was left.
  private var off = false
  /// Whether the newest build was looked for since Still opened.
  private var fresh = false
  /// What `listed` holds, once it was read or written. "" before that, which no sign-in's mark is.
  private var noted: String? = ""

  /// Whether sharing this Mac is switched off, which outlasts Still: nobody reaches it, though it stays linked.
  private var held: URL { dir.appendingPathComponent("off") }
  var shared: Bool { !FileManager.default.fileExists(atPath: held.path) }

  /// Which of the account's computers this Mac was linked as, by Still or by hand, and whether its server runs.
  var here: [String: Any] {
    lock.lock()
    defer { lock.unlock() }
    return ["computer": computer, "hand": hand, "on": process?.isRunning == true, "shared": shared]
  }
  var computer: String { linked(dir) }
  /// A still-cloud-connector someone installed and linked with the one-line command shows this app's sessions as well.
  private var hand: String {
    if Paths.custom != nil { return "" }
    let home = FileManager.default.homeDirectoryForCurrentUser
    let id = linked(home.appendingPathComponent(".still-cloud-connector")) // where it is to move
    return id.isEmpty ? linked(home.appendingPathComponent(".still-server")) : id
  }

  /// The sign-in Still Cloud last listed this Mac under: a mark of it, never its token. With it the server starts
  /// as Still opens, before the page is there to ask Still Cloud again.
  private var listed: URL { dir.appendingPathComponent("listed") }
  static func mark(_ token: String) -> String { SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined() }

  /// Still Cloud lists this Mac for the sign-in `who`, or (nil) no longer does.
  func note(_ who: String?) {
    lock.lock()
    defer { lock.unlock() }
    if who == noted { return }
    noted = who
    if let who { try? who.write(to: listed, atomically: true, encoding: .utf8) } else { try? FileManager.default.removeItem(at: listed) }
  }

  /// Starts as Still opens, when Still Cloud listed this Mac under the same sign-in the last time it was asked. What
  /// it says now is heard a moment later, and stops the server again if this Mac is no longer the account's.
  func early(from cloud: URL, as who: String) {
    guard !computer.isEmpty, (try? String(contentsOf: listed, encoding: .utf8)) == who else { return }
    lock.lock()
    noted = who
    lock.unlock()
    start(from: cloud)
  }

  private func linked(_ folder: URL) -> String {
    guard let d = try? Data(contentsOf: folder.appendingPathComponent("cloud.json")),
          let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return "" }
    return o["computer"] as? String ?? ""
  }

  /// Links this Mac with a link from Still Cloud, and starts. `done` gets what went wrong, on the main thread.
  func link(_ link: String, name: String, from cloud: URL, done: @escaping (String?) -> Void) {
    allow()
    try? FileManager.default.removeItem(at: held)
    work.async { [self] in
      var why = fetch(cloud)
      if why == nil {
        stop(ending: false)  // one that is linked to another account
        let r = run(program, ["link", link, "--data", dir.path, "--name", name], env: Server.env(["STILL_FROM_INSTALLER": "1"]), timeout: 40)
        if r.code != 0 {
          let said = r.err.replacingOccurrences(of: "still-cloud-connector: ", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
          why = said.isEmpty ? Server.failed : said
        }
      }
      if why == nil { why = up(cloud) }
      DispatchQueue.main.async { done(why) }
    }
  }

  /// Starts, unless it runs. One that ended is started again the next time Still Cloud is asked for the computers.
  func start(from cloud: URL) {
    allow()
    if here["on"] as? Bool == true { return }
    work.async { [self] in if let why = up(cloud) { NSLog("still-cloud-connector: %@", why) } }
  }

  /// Switches sharing off, or on again. What others started here runs on meanwhile, and ends when Still quits.
  func share(_ on: Bool, from cloud: URL) {
    if on { try? FileManager.default.removeItem(at: held) } else { FileManager.default.createFile(atPath: held.path, contents: nil) }
    lock.lock()
    let w = process?.isRunning == true ? input : nil
    try? w?.write(contentsOf: Data((on ? "on\n" : "off\n").utf8))
    lock.unlock()
    if on && w == nil { start(from: cloud) }
  }

  /// The Mac goes to sleep, or woke. Asleep it is off for everyone, as with sharing switched off for a while.
  func rest(_ on: Bool) {
    lock.lock()
    defer { lock.unlock() }
    guard on != resting else { return }
    resting = on
    guard shared, process?.isRunning == true else { return }
    try? input?.write(contentsOf: Data((on ? "off\n" : "on\n").utf8))
  }
  private var resting = false

  /// Stops, and with `ending` ends the sessions others started here, as Still ends its own. Waits for it.
  func stop(ending: Bool) {
    lock.lock()
    let p = process, w = input
    process = nil
    input = nil
    lock.unlock()
    guard let p, p.isRunning else { return }
    if ending { try? w?.write(contentsOf: Data("end\n".utf8)) }
    try? w?.close()
    for _ in 0..<70 where p.isRunning { usleep(50_000) }
    if p.isRunning { p.terminate() }
  }

  /// Stops for good, or until `link` or `start`: Still quits, or nobody is signed in any more.
  func leave(ending: Bool) {
    lock.lock()
    off = true
    lock.unlock()
    stop(ending: ending)
  }

  /// Forgets the account this Mac was linked to. The projects that were chosen stay chosen for the next time.
  func forget() {
    leave(ending: true)
    note(nil)
    try? FileManager.default.removeItem(at: dir.appendingPathComponent("cloud.json"))
  }

  private func allow() {
    lock.lock()
    off = false
    lock.unlock()
  }

  private static let failed = "The program that connects this computer to Still Cloud couldn’t start."

  /// What the server starts with: this app's own environment, without what is meant for a session or a test.
  private static func env(_ more: [String: String] = [:]) -> [String: String] {
    ProcessInfo.processInfo.environment.filter { !$0.key.hasPrefix("STILL_") }.merging(more) { $1 }
  }

  private func up(_ cloud: URL) -> String? {
    if here["on"] as? Bool == true || !shared { return nil }
    if let why = fetch(cloud) { return why }
    let p = Process(), pipe = Pipe()
    let w = pipe.fileHandleForWriting
    // It stops when this end closes, so nothing else Still starts may hold it open.
    _ = fcntl(w.fileDescriptor, F_SETFD, FD_CLOEXEC)
    _ = fcntl(w.fileDescriptor, F_SETNOSIGPIPE, 1)
    p.executableURL = URL(fileURLWithPath: program)
    p.arguments = ["serve", "--data", dir.path, "--listen", "none", "--with-app", "--app", Paths.support.path]
    p.environment = Server.env()
    p.currentDirectoryURL = dir
    p.standardInput = pipe
    p.standardOutput = FileHandle.nullDevice
    let log = dir.appendingPathComponent("server.log")
    FileManager.default.createFile(atPath: log.path, contents: nil, attributes: [.posixPermissions: 0o600])
    p.standardError = (try? FileHandle(forWritingTo: log)) ?? FileHandle.nullDevice
    lock.lock()
    defer { lock.unlock() }
    if off || !shared { return nil }
    do { try p.run() } catch { return Server.failed }
    process = p
    input = w
    return nil
  }

  // MARK: the program

  /// Brings the newest build here, looked for once each time Still opens. Without Still Cloud's answer the one that is
  /// here will do, and isn't kept waiting for it: at login the network comes a moment after the apps.
  private func fetch(_ cloud: URL) -> String? {
    let fm = FileManager.default
    let have = fm.isExecutableFile(atPath: program)
    if have && fresh { return nil }
    let from = cloud.appendingPathComponent("download")
    let list = get(from.appendingPathComponent("SHA256SUMS"), have ? 4 : 20).map { String(decoding: $0, as: UTF8.self) } ?? ""
    let row = list.split(separator: "\n").map { $0.components(separatedBy: "  ") }.first {
      $0.count == 2 && $0[0].count == 64 && $0[1].range(of: "^still-cloud-connector-[0-9A-Za-z._+-]+-darwin-universal\\.tar\\.gz$", options: .regularExpression) != nil
    }
    let couldnt = "The program that connects this computer to Still Cloud couldn’t be downloaded."
    guard let row else { return have ? nil : couldnt }
    let mark = bin.appendingPathComponent("sum")
    if have && (try? String(contentsOf: mark, encoding: .utf8)) == row[0] { fresh = true; return nil }
    guard let archive = get(from.appendingPathComponent(row[1]), 300) else { return have ? nil : couldnt }
    guard SHA256.hash(data: archive).map({ String(format: "%02x", $0) }).joined() == row[0] else {
      return "The program that connects this computer to Still Cloud didn’t match its checksum."
    }
    let tmp = dir.appendingPathComponent("new")
    try? fm.removeItem(at: tmp)
    defer { try? fm.removeItem(at: tmp) }
    do {
      try fm.createDirectory(at: bin, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
      try fm.createDirectory(at: tmp, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
      let file = tmp.appendingPathComponent("a.tar.gz")
      try archive.write(to: file)
      guard run("/usr/bin/tar", ["-xzf", file.path, "-C", tmp.path, "still-cloud-connector", "still-session"]).code == 0 else { return couldnt }
      // Under the same name in one step: a program that runs keeps the file it has.
      for f in ["still-session", "still-cloud-connector"] {
        let new = tmp.appendingPathComponent(f).path
        chmod(new, 0o755)
        guard rename(new, bin.appendingPathComponent(f).path) == 0 else { return couldnt }
      }
      try? fm.removeItem(at: bin.appendingPathComponent("still-server")) // TODO: the old names. Its still-worker stays for the sessions that run
      try row[0].write(to: mark, atomically: true, encoding: .utf8)
    } catch { return "\(couldnt) \(error.localizedDescription)" }
    fresh = true
    return nil
  }

  private func get(_ url: URL, _ timeout: TimeInterval) -> Data? {
    var got: Data?
    let done = DispatchSemaphore(value: 0)
    URLSession.shared.dataTask(with: URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)) { d, r, _ in
      if (r as? HTTPURLResponse)?.statusCode == 200 { got = d }
      done.signal()
    }.resume()
    done.wait()
    return got
  }
}
