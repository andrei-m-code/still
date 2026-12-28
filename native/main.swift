import AppKit

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
// STILL_HIDDEN=1 (development checks): no Dock icon, no menu bar, an invisible window that ignores the mouse.
let hidden = ProcessInfo.processInfo.environment["STILL_HIDDEN"] == "1"
// STILL_DEBUG=1 (development): the page shows `window.__s`, the Web Inspector opens, and a local tool may take
// snapshots and run script (`installDebugHooks`).
let debug = ProcessInfo.processInfo.environment["STILL_DEBUG"] == "1"
app.setActivationPolicy(hidden ? .accessory : .regular)
app.run()
