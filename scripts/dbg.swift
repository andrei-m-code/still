// Talks to a Still started with STILL_DEBUG=1 (`make build/still-dbg`).
//
//   still-dbg eval '<js>'       runs the script as the body of an async function in the page and prints
//                               what it returns. The page exposes window.__s: actions, store, terms,
//                               runCommand, setTheme.
//   still-dbg snap <out.png>    saves a snapshot of the page. The native sidebar material is not in it.
//
// DBG_CHANNEL=<name> reaches only a copy started with STILL_DEBUG_CHANNEL=<name>. It waits up to 10 minutes.
import Foundation

let a = CommandLine.arguments
guard a.count >= 3, ["eval", "snap"].contains(a[1]) else {
  FileHandle.standardError.write("usage: still-dbg eval <js> | still-dbg snap <out.png>\n".data(using: .utf8)!)
  exit(2)
}
let out = a[1] == "snap" ? a[2] : NSTemporaryDirectory() + "still-dbg-\(getpid()).out"
try? FileManager.default.removeItem(atPath: out)
var info: [String: Any] = ["cmd": a[1], "out": out]
if a[1] == "eval" { info["js"] = a[2] }
let name = ProcessInfo.processInfo.environment["DBG_CHANNEL"].map { "app.still.debug." + $0 } ?? "app.still.debug"
DistributedNotificationCenter.default().postNotificationName(.init(name), object: nil, userInfo: info, deliverImmediately: true)
for _ in 0..<6000 where !FileManager.default.fileExists(atPath: out) { usleep(100_000) }
guard FileManager.default.fileExists(atPath: out) else {
  FileHandle.standardError.write("still-dbg: no answer from \(name)\n".data(using: .utf8)!)
  exit(1)
}
if a[1] == "eval" {
  print(String(decoding: (try? Data(contentsOf: URL(fileURLWithPath: out))) ?? Data(), as: UTF8.self))
  try? FileManager.default.removeItem(atPath: out)
}
