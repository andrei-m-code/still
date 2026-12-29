import Foundation

/// The commands an agent on this Mac takes: the ones it answers for, and the skills and commands of the project and the
/// person. Nothing here runs a model or leaves a conversation behind. shared/slash does the same for servers and the
/// Windows and Linux app: a change to one goes into both.
enum Slash {
  static func list(_ kind: String, cwd: String) -> [[String: String]] {
    var out: [[String: String]] = []
    func add(_ name: String, _ about: String, _ hint: String) {
      let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
      guard name.count > 1, name.count < 100, !name.contains(where: \.isWhitespace) else { return }
      var c = ["name": name]
      if case let a = line(about, 240), !a.isEmpty { c["about"] = a }
      if case let h = line(hint, 100), !h.isEmpty { c["hint"] = h }
      out.append(c)
    }
    switch kind {
    case "claude": claude(cwd, add)
    case "codex": codex(cwd, add)
    case "agy": antigravity(cwd, add)
    default: break
    }
    return out
  }

  /// Claude is asked as a program that is about to talk to it would, with the person's hooks and servers left out.
  private static func claude(_ cwd: String, _ add: (String, String, String) -> Void) {
    guard let claude = Env.shared.which("claude") else { return }
    let args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
                "--settings", #"{"disableAllHooks":true}"#, "--strict-mcp-config", "--mcp-config", #"{"mcpServers":{}}"#]
    let ask = #"{"type":"control_request","request_id":"1","request":{"subtype":"initialize"}}"# + "\n"
    for l in run(claude, args, cwd: cwd, input: Data(ask.utf8), timeout: 20).out.split(separator: 10) {
      guard let o = try? JSONSerialization.jsonObject(with: l) as? [String: Any], o["type"] as? String == "control_response" else { continue }
      let r = (o["response"] as? [String: Any])?["response"] as? [String: Any]
      for c in r?["commands"] as? [[String: Any]] ?? [] {
        let name = c["name"] as? String ?? "", end = c["descriptionEnding"] as? String ?? ""
        var about = c["menuDescription"] as? String ?? ""
        if about.isEmpty { about = c["description"] as? String ?? ""; if !end.isEmpty, about.hasSuffix(end) { about.removeLast(end.count) } }
        // Its own machinery, and names it keeps only to say that they are gone.
        if name.hasPrefix("_") || about.hasPrefix("(removed)") || about.hasPrefix("Renamed to") { continue }
        add("/" + name, about, c["argumentHint"] as? String ?? "")
      }
      return
    }
  }

  /// Codex names its skills, which are written with a dollar sign.
  private static func codex(_ cwd: String, _ add: (String, String, String) -> Void) {
    for d in Codex.ask("skills/list", ["cwds": [cwd]], cwd: cwd)?["data"] as? [[String: Any]] ?? [] {
      for s in d["skills"] as? [[String: Any]] ?? [] where s["enabled"] as? Bool == true {
        let all = [(s["interface"] as? [String: Any])?["shortDescription"], s["shortDescription"], s["description"]]
        add("$" + (s["name"] as? String ?? ""), all.compactMap { $0 as? String }.first { !line($0, 1).isEmpty } ?? "", "")
      }
    }
  }

  /// Antigravity tells only a client that opens a conversation, which would stay in its list, so its skills are read
  /// where it looks for them: from the folder up to the repository's, then in the person's own.
  private static func antigravity(_ cwd: String, _ add: (String, String, String) -> Void) {
    let fm = FileManager.default
    var dirs: [String] = [], d = cwd
    for _ in 0..<20 where d.hasPrefix("/") {
      dirs += [d + "/.agents/skills", d + "/.agent/skills"]
      let up = (d as NSString).deletingLastPathComponent
      if fm.fileExists(atPath: d + "/.git") || up == d { break }
      d = up
    }
    var seen = Set<String>()
    for dir in dirs + [Paths.home + "/.gemini/config/skills"] {
      for name in (try? fm.contentsOfDirectory(atPath: dir))?.sorted() ?? [] where !seen.contains(name) {
        let path = "\(dir)/\(name)/SKILL.md"
        var st = stat()
        guard stat(path, &st) == 0, st.st_mode & S_IFMT == S_IFREG, let f = FileHandle(forReadingAtPath: path) else { continue }
        seen.insert(name)
        add("/" + name, described(String(decoding: (try? f.read(upToCount: 8 << 10)) ?? Data(), as: UTF8.self)), "")
      }
    }
  }

  /// The description in a skill's front matter: on its line, or on the indented ones under it.
  private static func described(_ text: String) -> String {
    let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
    guard lines[0] == "---" else { return "" }
    var words: [String] = [], on = false
    for l in lines.dropFirst() {
      if on, l.hasPrefix(" ") || l.hasPrefix("\t") { words.append(l.trimmingCharacters(in: .whitespaces)); continue }
      if on || l == "---" { break }
      if l.hasPrefix("description:") {
        on = true
        let v = l.dropFirst(12).trimmingCharacters(in: .whitespaces)
        if let c = v.first, c != ">", c != "|" { words.append(v) }
      }
    }
    return words.joined(separator: " ").trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
  }

  /// A text on one line, cut at `n` characters.
  private static func line(_ s: String, _ n: Int) -> String {
    let s = s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    return s.count > n ? s.prefix(n).trimmingCharacters(in: .whitespaces) + "…" : s
  }
}
