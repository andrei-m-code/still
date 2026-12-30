import Foundation

/// Puts one question to an agent on this Mac and gives its answer: what Spotlight runs on (ui/src/ask.ts). The agent has
/// nothing to work with but the words: no tools, no files, none of the person's hooks or servers, in a folder that is
/// empty. shared/ask does the same for servers and the Windows and Linux app: a change to one goes into both.
enum Ask {
  static let most = 512 << 10

  private static let lock = NSLock()
  private static var running: [String: Process] = [:], off = Set<String>()

  /// Ends the agent that is at a question, or keeps it from beginning one that still waits for its turn.
  static func stop(_ id: String) {
    lock.lock(); defer { lock.unlock() }
    off.insert(id)
    running[id]?.terminate()
  }
  /// Ends all of them, as Still closes.
  static func stopAll() {
    lock.lock(); defer { lock.unlock() }
    for p in running.values { kill(p.processIdentifier, SIGKILL) }
  }
  private static func stopped(_ id: String) -> Bool { lock.lock(); defer { lock.unlock() }; return off.contains(id) }

  static func ask(_ id: String, _ kind: String, model: String, effort: String, system: String, prompt: String) throws -> [String: Any] {
    guard let name = ["claude": "Claude", "codex": "Codex"][kind], system.utf8.count + prompt.utf8.count <= most, !model.hasPrefix("-"), !effort.hasPrefix("-") else { throw Fail("Bad request") }
    defer { lock.lock(); running[id] = nil; off.remove(id); lock.unlock() }
    if stopped(id) { throw Fail("Stopped.") }
    guard let exe = Env.shared.which(kind) else { throw Fail("\(name) isn’t installed on that computer.") }
    let dir = Paths.support.appendingPathComponent("ask")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    var args: [String], input = prompt, env = Env.shared.full
    if kind == "claude" {
      // The person's own settings stay, since they may say how Claude signs in, but for what would run by them.
      args = ["-p", "--output-format", "json", "--tools", "", "--no-session-persistence", "--setting-sources", "user", "--settings", #"{"disableAllHooks":true}"#,
              "--strict-mcp-config", "--mcp-config", #"{"mcpServers":{}}"#, "--disable-slash-commands", "--system-prompt", system]
      if !model.isEmpty { args += ["--model", model] }
      if !effort.isEmpty { args += ["--effort", effort] }
      env["CLAUDE_CODE_DISABLE_CLAUDE_MDS"] = "1"
      env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"] = "1"
    } else {
      args = ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "-s", "read-only", "-c", #"approval_policy="never""#, "-c", #"web_search="disabled""#]
      for f in ["shell_tool", "unified_exec", "apps", "plugins", "multi_agent", "image_generation", "goals", "hooks", "browser_use", "computer_use", "view_image"] { args += ["-c", "features.\(f)=false"] }
      if !model.isEmpty { args += ["-m", model] }
      if !effort.isEmpty { args += ["-c", "model_reasoning_effort=\"\(effort.replacingOccurrences(of: "\"", with: ""))\""] }
      args.append("-")
      input = system + "\n\n" + prompt
    }
    let limit: TimeInterval = 90, began = Date()
    let r = run(exe, args, cwd: dir.path, env: env, input: Data(input.utf8), timeout: limit, maxOut: 8 << 20) { p in
      lock.lock(); defer { lock.unlock() }
      if off.contains(id) { p.terminate() } else { running[id] = p }
    }
    if stopped(id) { throw Fail("Stopped.") }
    let (text, said) = answer(kind, r.out)
    if !text.isEmpty { return ["text": text] }
    var why = said
    if why.isEmpty { why = Date().timeIntervalSince(began) >= limit ? "\(name) didn’t answer in time." : r.err.trimmingCharacters(in: .whitespacesAndNewlines) }
    if why.isEmpty { why = "\(name) gave no answer." }
    throw Fail(why.count > 400 ? why.prefix(400) + "…" : why)
  }

  /// Reads an agent's answer off what it printed, or what it says went wrong. What Codex says on the way is no answer:
  /// only a turn that it completed has one.
  private static func answer(_ kind: String, _ out: Data) -> (text: String, why: String) {
    var text = "", why = "", done = kind != "codex"
    for l in out.split(separator: 10) {
      guard let o = try? JSONSerialization.jsonObject(with: l) as? [String: Any] else { continue }
      let type = o["type"] as? String
      if kind == "claude" {
        guard type == "result", let s = o["result"] as? String else { continue }
        if o["is_error"] as? Bool == true { why = s } else { text = s }
      } else if type == "item.completed", let i = o["item"] as? [String: Any], i["type"] as? String == "agent_message" {
        text = i["text"] as? String ?? "" // the last is the answer
      } else if type == "turn.completed" { done = true }
      else if type == "error" { why = o["message"] as? String ?? why }
      else if type == "turn.failed" { why = (o["error"] as? [String: Any])?["message"] as? String ?? why }
    }
    if !done { text = "" }
    return (text.trimmingCharacters(in: .whitespacesAndNewlines), why.trimmingCharacters(in: .whitespacesAndNewlines))
  }
}
