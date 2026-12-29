import AppKit
import CryptoKit

/// New versions of Still. A release's SHA256SUMS names its files, and so its version, and says what each must hash
/// to: it is all that is read to look for one. The new app is fetched and checked while this one runs, and takes
/// its place once this one has ended its sessions and is on its way out: until then this app's own files (the
/// page, the worker every session starts with) stay as they are. desktop/update.go is the same for Windows and Linux.
enum Update {
  /// STILL_RELEASES is another place to look, for tests, as in scripts/install.sh.
  static let releases = ProcessInfo.processInfo.environment["STILL_RELEASES"] ?? "https://github.com/andrei-m-code/still/releases/latest/download"
  static let current = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"

  struct Release { let version, file, hash: String }

  /// The latest release, if it is newer than this app.
  static func newer() throws -> Release? {
    for line in String(decoding: try get("SHA256SUMS"), as: UTF8.self).split(separator: "\n") {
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

  /// Fetches the new app and leaves it, checked, in a folder of its own on the disk this one is on.
  static func fetch() throws -> URL {
    guard let r = try newer() else { throw Fail("There is no newer version of Still.") }
    let app = Bundle.main.bundleURL, fm = FileManager.default
    // An app opened from a disk image or straight from Downloads runs from a place that can't be written.
    guard fm.isWritableFile(atPath: app.path), fm.isWritableFile(atPath: app.deletingLastPathComponent().path),
          let dir = try? fm.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: app, create: true)
    else { throw Fail("Still can’t replace itself where it is.") }
    do {
      let data = try get(r.file)
      guard SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == r.hash else { throw Fail("The download doesn’t match its checksum.") }
      let zip = dir.appendingPathComponent("new.zip"), new = dir.appendingPathComponent("Still.app")
      try data.write(to: zip)
      guard run("/usr/bin/ditto", ["-x", "-k", zip.path, dir.path], timeout: 60).code == 0,
            run("/usr/bin/codesign", ["--verify", "--deep", "--strict", new.path], timeout: 60).code == 0,
            let info = NSDictionary(contentsOf: new.appendingPathComponent("Contents/Info.plist")),
            info["CFBundleIdentifier"] as? String == Bundle.main.bundleIdentifier, info["CFBundleShortVersionString"] as? String == r.version
      else { throw Fail("The download is damaged.") }
      return new
    } catch {
      try? fm.removeItem(at: dir)
      throw error
    }
  }

  static func drop(_ new: URL) { try? FileManager.default.removeItem(at: new.deletingLastPathComponent()) }

  /// Puts the new app where this one is, and opens whichever is there once this one is gone. The old one is moved
  /// aside first and comes back if the new one can't take its place.
  static func install(_ new: URL) {
    let app = Bundle.main.bundleURL, old = new.deletingLastPathComponent().appendingPathComponent("old.app"), fm = FileManager.default
    do {
      try fm.moveItem(at: app, to: old)
      do { try fm.moveItem(at: new, to: app) } catch { try fm.moveItem(at: old, to: app); throw error }
    } catch { NSLog("Still couldn’t be replaced: \(error)") }
    if fm.fileExists(atPath: app.path) { drop(new) }
    if hidden { return } // a test copy would come back on the screen, with the user's own data
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/bin/sh")
    p.arguments = ["-c", "while kill -0 \"$0\" 2>/dev/null; do sleep 0.1; done; exec open -n \"$1\"", String(getpid()), app.path]
    try? p.run()
  }
}
