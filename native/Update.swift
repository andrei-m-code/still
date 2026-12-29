import AppKit
import CryptoKit

/// New versions of Still. A release's SHA256SUMS names its files, and so its version, and says what each must hash
/// to: it is all that is read to look for one. It counts only with a signature by the key releases are made with, so
/// that publishing a release here takes more than getting into where they are kept. The new app is fetched and checked while this one runs, and takes
/// its place whenever this one quits, once its sessions have ended: until then this app's own files (the page, the
/// worker every session starts with) stay as they are. desktop/update.go is the same for Windows and Linux.
enum Update {
  /// STILL_RELEASES is another place to look, for tests, as in scripts/install.sh.
  static let releases = ProcessInfo.processInfo.environment["STILL_RELEASES"] ?? "https://github.com/andrei-m-code/still/releases/latest/download"
  static let current = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"

  /// The public half of the key SHA256SUMS is signed with, and which only the Mac releases are made on has
  /// (scripts/package.sh). desktop/update.go has the same. A test copy may be given another for a made-up release.
  private static let key = (hidden ? ProcessInfo.processInfo.environment["STILL_RELEASES_KEY"] : nil)
    ?? "BA7bwqAJPuKhIzjprtGMJ68kRI8Z8o6phGnBK7gDLUwsrWJBiQwNDSFJpUb0vrJFlAUNPKlyv8gz3sw5eK8WDik="

  struct Release { let version, file, hash: String }
  /// A new version that is here and checked. `reopen`: Still is quitting for it, and opens again, `behind` what is
  /// in front and `unasked` about working agents when it does so by itself.
  struct Ready { let version: String, app: URL; var reopen = false, behind = false, unasked = false }
  /// Fetching goes one at a time.
  static let queue = DispatchQueue(label: "still.update", qos: .utility)
  private static let folder = Paths.support.appendingPathComponent("update")

  /// The latest release, if it is newer than this app.
  static func newer() throws -> Release? {
    // A test copy that replaced itself would replace what was built to be tested.
    if hidden && ProcessInfo.processInfo.environment["STILL_RELEASES"] == nil { return nil }
    let sums = try get("SHA256SUMS")
    guard let raw = Data(base64Encoded: key), let key = try? P256.Signing.PublicKey(x963Representation: raw),
          let signature = try? P256.Signing.ECDSASignature(derRepresentation: try get("SHA256SUMS.sig")), key.isValidSignature(signature, for: sums)
    else { throw Fail("The latest release isn’t signed by Still.") }
    for line in String(decoding: sums, as: UTF8.self).split(separator: "\n") {
      let part = line.split(separator: " ")
      guard part.count == 2, let m = part[1].wholeMatch(of: #/Still-([0-9.]+)\.zip/#) else { continue }
      let v = String(m.1)
      return v.compare(current, options: .numeric) == .orderedDescending ? Release(version: v, file: String(part[1]), hash: String(part[0])) : nil
    }
    throw Fail("The latest release has no app for this computer.")
  }

  private static func get(_ file: String) throws -> Data {
    guard let url = URL(string: releases + "/" + file) else { throw Fail("Still’s downloads can’t be reached.") }
    let session = URLSession(configuration: .ephemeral)
    defer { session.finishTasksAndInvalidate() }
    let done = DispatchSemaphore(value: 0)
    var got: Data?
    session.dataTask(with: url) { d, r, _ in
      if (r as? HTTPURLResponse)?.statusCode ?? 200 == 200 { got = d }
      done.signal()
    }.resume()
    done.wait()
    guard let got else { throw Fail("Still’s downloads can’t be reached.") }
    return got
  }

  /// Fetches the new app and leaves it, checked, in the data folder, where it can wait for weeks: the system clears
  /// its temporary folders. `held` is one that is here already, and stays when it is still the newest.
  static func fetch(_ held: Ready?) throws -> Ready {
    guard let r = try newer() else { throw Fail("There is no newer version of Still.") }
    if let held, held.version == r.version { return held }
    let app = Bundle.main.bundleURL, fm = FileManager.default
    // An app opened from a disk image or straight from Downloads runs from a place that can't be written.
    guard fm.isWritableFile(atPath: app.path), fm.isWritableFile(atPath: app.deletingLastPathComponent().path)
    else { throw Fail("Still can’t replace itself where it is.") }
    let data = try get(r.file)
    guard SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == r.hash else { throw Fail("The download doesn’t match its checksum.") }
    let dir = folder.appendingPathComponent(r.version) // never where an older one waits, which may go in meanwhile
    do {
      try? fm.removeItem(at: dir)
      try fm.createDirectory(at: dir, withIntermediateDirectories: true)
      let zip = dir.appendingPathComponent("new.zip"), new = dir.appendingPathComponent("Still.app")
      try data.write(to: zip)
      guard run("/usr/bin/ditto", ["-x", "-k", zip.path, dir.path], timeout: 60).code == 0, whole(new),
            let info = NSDictionary(contentsOf: new.appendingPathComponent("Contents/Info.plist")),
            info["CFBundleIdentifier"] as? String == Bundle.main.bundleIdentifier, info["CFBundleShortVersionString"] as? String == r.version
      else { throw Fail("The download is damaged.") }
      try? fm.removeItem(at: zip)
      return Ready(version: r.version, app: new)
    } catch {
      try? fm.removeItem(at: dir)
      throw error
    }
  }

  private static func whole(_ app: URL) -> Bool { run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app.path], timeout: 60).code == 0 }

  /// Puts the new app where this one is, and when it is to reopen, opens whichever is there once this one is gone.
  /// The old one is moved aside first and comes back if the new one can't take its place.
  static func install(_ new: Ready) {
    let app = Bundle.main.bundleURL, old = folder.appendingPathComponent("old.app"), fm = FileManager.default
    do {
      guard whole(new.app) else { throw Fail("it is no longer whole") }
      try? fm.removeItem(at: old)
      try fm.moveItem(at: app, to: old)
      do { try fm.moveItem(at: new.app, to: app) } catch {
        try? fm.removeItem(at: app) // half of it, from another disk
        try fm.moveItem(at: old, to: app)
        throw error
      }
    } catch { NSLog("Still couldn’t be replaced: \(error)") }
    if fm.fileExists(atPath: app.path) { try? fm.removeItem(at: folder) }
    if hidden || !new.reopen { return } // a test copy would come back on the screen, with the user's own data
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/bin/sh")
    p.arguments = ["-c", "while kill -0 \"$0\" 2>/dev/null; do sleep 0.1; done; exec open -n \"$@\"", String(getpid())] + (new.behind ? ["-g", app.path] : [app.path])
    try? p.run()
  }
}
