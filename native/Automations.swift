import CryptoKit
import Foundation

/// The folders of automations on this Mac (ui/src/autos.ts), beside those of the connectors. The page decides when one
/// runs and what it may do; here is only what takes files. desktop/automations.go does the same: a change to one goes
/// into both.
///
///     automations/<id>/  automation.json, instructions.md, SETUP.md, check, scripts/, state/, out/, runs/<run>/
enum Automations {
  private static let texts: Set<String> = ["automation.json", "instructions.md"]
  private static var top: URL { Paths.support.appendingPathComponent("automations") }

  private static func folder(_ id: String) throws -> URL {
    if !Connectors.plain(id) { throw Fail("Bad request") }
    return top.appendingPathComponent(id)
  }
  private static func made(_ u: URL) throws { try FileManager.default.createDirectory(at: u, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]) }
  private static func text(_ u: URL) -> Any { (try? Data(contentsOf: u)).flatMap { $0.count <= 256 << 10 ? String(decoding: $0, as: UTF8.self) : nil } ?? NSNull() }

  /// Makes a folder with the note for the agent that sets it up, or writes that note anew.
  static func make(_ id: String, note: String) throws -> [String: Any] {
    let dir = try folder(id)
    for d in ["scripts", "state", "out", "runs"] { try made(dir.appendingPathComponent(d)) }
    try Data(note.utf8).write(to: dir.appendingPathComponent("SETUP.md"), options: .atomic)
    return ["path": dir.path]
  }

  static func list() -> [[String: Any]] {
    ((try? FileManager.default.contentsOfDirectory(atPath: top.path)) ?? []).sorted().compactMap { id in
      guard let dir = try? folder(id) else { return nil }
      return ["id": id, "path": dir.path, "about": text(dir.appendingPathComponent("automation.json")), "instructions": text(dir.appendingPathComponent("instructions.md"))]
    }
  }

  static func write(_ id: String, _ name: String, _ text: String) throws -> Bool {
    guard texts.contains(name) else { throw Fail("Bad request") }
    try Data(text.utf8).write(to: try folder(id).appendingPathComponent(name), options: .atomic)
    return true
  }

  /// A fingerprint of all that decides what a run does: its files, but what runs write themselves, and the connectors
  /// it uses. `rest` leaves out the two texts that its page writes.
  static func print(_ id: String, use: [String], rest: Bool = false) throws -> String {
    var sum = SHA256()
    let mine = try folder(id)
    try add(&sum, mine, "auto", leaving: texts.filter { _ in rest }.union(["state", "state.before", "out", "runs", "SETUP.md", "seen.json"]))
    for c in Set(use).sorted() {
      guard Connectors.plain(c) else { throw Fail("Bad request") }
      try add(&sum, Paths.support.appendingPathComponent("connectors").appendingPathComponent(c), "connector " + c, leaving: Connectors.own.union(Connectors.told))
    }
    return sum.finalize().map { String(format: "%02x", $0) }.joined()
  }

  private static func add(_ sum: inout SHA256, _ dir: URL, _ name: String, leaving: Set<String>) throws {
    let fm = FileManager.default
    var files: [String] = []
    func walk(_ at: String) throws {
      for n in try fm.contentsOfDirectory(atPath: at.isEmpty ? dir.path : dir.path + "/" + at) {
        // What Python makes of a script by itself, and the Finder's own.
        if n == "__pycache__" || n == ".DS_Store" || (at.isEmpty && leaving.contains(n)) { continue }
        let p = at.isEmpty ? n : at + "/" + n, kind = try fm.attributesOfItem(atPath: dir.path + "/" + p)[.type] as? FileAttributeType
        if kind == .typeDirectory { try walk(p) } else { files.append(p) }
        if files.count > 20_000 { throw Fail("There are too many files in its folder to look after.") }
      }
    }
    if fm.fileExists(atPath: dir.path) { try walk("") }
    func put(_ s: String) { sum.update(data: Data(s.utf8)); sum.update(data: Data([0])) }
    put(name)
    for p in files.sorted(by: { Array($0.utf8).lexicographicallyPrecedes(Array($1.utf8)) }) {
      put(p)
      let full = dir.path + "/" + p
      if let to = try? fm.destinationOfSymbolicLink(atPath: full) { put("-> " + to) } else { sum.update(data: Data(SHA256.hash(data: try Data(contentsOf: URL(fileURLWithPath: full), options: .mappedIfSafe)))) }
    }
  }

  /// Makes a run's own folder, with what the run is told.
  static func begin(_ id: String, _ run: String, _ input: String, files: String?) throws -> Bool {
    guard Connectors.plain(run) else { throw Fail("Bad request") }
    let dir = try folder(id).appendingPathComponent("runs").appendingPathComponent(run)
    try made(dir)
    try Data(input.utf8).write(to: dir.appendingPathComponent("input.txt"), options: .atomic)
    if let files { try Data(files.utf8).write(to: dir.appendingPathComponent("files.txt"), options: .atomic) }
    return true
  }

  /// Sets aside what it remembers as a run begins, or puts that back where the run came to nothing. It is kept under the
  /// run's name, which it has only once it is whole, so a run never puts back what another one set aside.
  static func state(_ id: String, run: String, back: Bool) throws -> Bool {
    guard Connectors.plain(run) else { throw Fail("Bad request") }
    let fm = FileManager.default, dir = try folder(id), now = dir.appendingPathComponent("state"), all = dir.appendingPathComponent("state.before")
    let was = all.appendingPathComponent(run), part = all.appendingPathComponent(".part")
    if back {
      guard fm.fileExists(atPath: was.path) else { return false }
      if fm.fileExists(atPath: now.path) { try fm.removeItem(at: now) }
      try fm.moveItem(at: was, to: now)
    } else {
      if fm.fileExists(atPath: all.path) { try fm.removeItem(at: all) }
      try made(now)
      try made(all)
      try fm.copyItem(at: now, to: part)
      try fm.moveItem(at: part, to: was)
    }
    return true
  }

  /// Where folders really are, past every link, `..` and another spelling. Nothing for one that isn't there.
  static func real(_ paths: [String]) -> [Any] {
    paths.map { p in var dir: ObjCBool = false; return FileManager.default.fileExists(atPath: p, isDirectory: &dir) && dir.boolValue ? FS.real(p) : NSNull() }
  }

  private struct Seen: Codable { var key: String; var files: [String: String] }
  /// What is different in a folder that an automation watches since it was last looked after, which `seen.json` beside
  /// its files keeps: each file's size and time. With another `key` than the last time, all that is there counts as seen.
  /// `take` are files that are looked after now, as the page knows them, or as they are where it names no mark.
  static func files(_ id: String, folder path: String, key: String, names: [String], inside: Bool, gone: Bool, take: [String: Any]) throws -> [String: Any] {
    let kept = try folder(id).appendingPathComponent("seen.json"), began = Date()
    var now: [String: String] = [:], times: [String: Date] = [:], count = 0
    let keys: [URLResourceKey] = [.isRegularFileKey, .isDirectoryKey, .fileSizeKey, .contentModificationDateKey]
    func walk(_ dir: URL, _ under: String) throws {
      for u in try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: keys) {
        let n = u.lastPathComponent
        count += 1
        if count > 20_000 { throw Fail("There are too many files in the folder it watches.") }
        // Hidden ones, what a program keeps beside a file that is open, and downloads that aren't done.
        if n.hasPrefix(".") || n.hasPrefix("~$") || n == "node_modules" || ["crdownload", "part", "partial", "download", "tmp"].contains(u.pathExtension.lowercased()) { continue }
        guard let v = try? u.resourceValues(forKeys: Set(keys)) else { continue }
        if v.isDirectory == true {
          if inside { do { try walk(u, under + n + "/") } catch let e as Fail { throw e } catch {} }
        } else if v.isRegularFile == true, let size = v.fileSize, size > 0, let t = v.contentModificationDate, names.isEmpty || names.contains(where: { fnmatch($0, n, FNM_CASEFOLD) == 0 }) {
          now[under + n] = "\(size):\(Int(t.timeIntervalSince1970 * 1000))"
          times[under + n] = t
        }
      }
    }
    do { try walk(URL(fileURLWithPath: path), "") } catch let e as Fail { throw e } catch { return ["away": (error as NSError).code == NSFileReadNoPermissionError ? "denied" : "gone"] }

    let was = (try? Data(contentsOf: kept)).flatMap { try? JSONDecoder().decode(Seen.self, from: $0) }
    var seen = was?.key == key ? was! : Seen(key: key, files: now)
    for (p, mark) in take { let m = mark as? String ?? now[p] ?? ""; seen.files[p] = m.isEmpty ? nil : m }
    if !gone { seen.files = seen.files.filter { now[$0.key] != nil } } // one that comes back is new
    if was?.key != key || was!.files != seen.files { try JSONEncoder().encode(seen).write(to: kept, options: .atomic) }
    let other = now.filter { seen.files[$0.key] != $0.value }.map { [$0.key, seen.files[$0.key] == nil ? "new" : "changed", $0.value] } + seen.files.keys.filter { now[$0] == nil }.map { [$0, "gone", ""] }
    return ["changes": Array(other.sorted { $0[0] < $1[0] }.prefix(1000)), "newest": times.sorted { $0.value > $1.value }.prefix(3).map(\.key), "ms": Int(Date().timeIntervalSince(began) * 1000)]
  }

  /// Deletes the folders of runs that are no longer kept.
  static func clear(_ id: String, keep: [String]) throws -> Bool {
    let dir = try folder(id).appendingPathComponent("runs")
    for r in (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [] where Connectors.plain(r) && !keep.contains(r) { try FileManager.default.removeItem(at: dir.appendingPathComponent(r)) }
    return true
  }

  static func remove(_ id: String) throws -> Bool {
    let dir = try folder(id)
    if FileManager.default.fileExists(atPath: dir.path) { try FileManager.default.removeItem(at: dir) }
    return true
  }
}
