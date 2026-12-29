import Foundation
import ServiceManagement

/// Whether Still opens when its user logs in. macOS keeps that itself, among the Login Items in System Settings,
/// where it can be switched off as well: so it is asked each time, and Still saves nothing of it.
/// desktop/login.go is the same for Windows and Linux.
enum Login {
  /// A test copy has the bundle id of the user's Still: it would put itself among their Login Items.
  private static var can: Bool { Paths.custom == nil && !hidden }
  static var state: [String: Any] { ["can": can, "on": can && SMAppService.mainApp.status == .enabled] }

  static func set(_ on: Bool) throws -> [String: Any] {
    guard can else { throw Fail("Bad request") }
    let app = SMAppService.mainApp
    do {
      if on { if app.status != .enabled { try app.register() } }
      else if app.status == .enabled || app.status == .requiresApproval { try app.unregister() }
    } catch {
      // Switched off in System Settings, it is switched on again only there.
      guard app.status == .requiresApproval else { throw Fail("Open at login couldn’t be changed: \(error.localizedDescription)") }
    }
    if on && app.status == .requiresApproval {
      DispatchQueue.main.async { SMAppService.openSystemSettingsLoginItems() }
      throw Fail("Still is switched off among the Login Items in System Settings. Switch it on there.")
    }
    return state
  }
}
