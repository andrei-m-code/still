import Foundation

/// An agent's conversation, read from its transcript: what a reader needs of it, and no more. Servers and the Windows
/// and Linux app do the same in shared/chat: a change to one goes into both.
enum Chat {
  typealias Record = [String: Any]
  /// The most of a transcript one read takes.
  private static let window = 32 << 20

  // MARK: where they are

  private static let lock = NSLock()
  private static var found: [String: String] = [:]

  /// The conversation of a session here, as a server answers `session.chat`.
  static func session(kind: String, id: String, from: Int, tail: Int) -> Record {
    guard let path = file(kind, id) else { return ["error": "missing"] }
    return read(path, kind: kind, from: from, tail: tail)
  }

  /// Asked every second or so while one shows, so where it was found is kept.
  private static func file(_ kind: String, _ id: String) -> String? {
    guard id.count >= 8, id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }) else { return nil }
    let key = kind + " " + id
    lock.lock(); let known = found[key]; lock.unlock()
    if let known, FileManager.default.fileExists(atPath: known) { return known }
    var path: String?
    switch kind {
    case "codex": path = (Codex.session(id) as? Record)?["path"] as? String
    case "agy": path = "\(Paths.home)/.gemini/antigravity-cli/brain/\(id)/.system_generated/logs/transcript.jsonl"
    default: path = claude(id)
    }
    guard let path, FileManager.default.fileExists(atPath: path) else { return nil }
    lock.lock(); found[key] = path; lock.unlock()
    return path
  }

  static func claude(_ id: String) -> String? {
    let dir = "\(NSHomeDirectory())/.claude/projects"
    return (try? FileManager.default.contentsOfDirectory(atPath: dir))?.lazy.map { "\(dir)/\($0)/\(id).jsonl" }.first { FileManager.default.fileExists(atPath: $0) }
  }

  // MARK: taking one along

  /// How much of a transcript's end is looked through for where its last summary begins.
  private static let most = 64 << 20

  /// The part of a Claude conversation it goes on from: the records since it was last summarized, with the messages the
  /// summary kept. All of it, when it never was. Claude's own bookkeeping, most of the file, stays out. The page takes
  /// what an export needs of it (carry.ts). It is "" where there is no such part.
  static func tail(_ path: String) -> String {
    guard let h = FileHandle(forReadingAtPath: path), let size = try? h.seekToEnd() else { return "" }
    defer { try? h.close() }
    let from = size > UInt64(most) ? size - UInt64(most) : 0
    guard (try? h.seek(toOffset: from)) != nil, let data = try? h.readToEnd() else { return "" }
    let nl = UInt8(ascii: "\n"), mark = Array("\"subtype\":\"compact_boundary\"".utf8), linked = Array("\"parentUuid\":".utf8), named = Array("\"uuid\":\"".utf8)
    return data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> String in
      let all = raw.count
      func find(_ what: [UInt8], _ a: Int, _ b: Int) -> Int? {
        guard b > a, let p = memmem(raw.baseAddress! + a, b - a, what, what.count) else { return nil }
        return UnsafeRawPointer(p) - raw.baseAddress!
      }
      var lines: [Range<Int>] = [], pos = 0
      while pos < all {
        let end = memchr(raw.baseAddress! + pos, Int32(nl), all - pos).map { UnsafeRawPointer($0) - raw.baseAddress! } ?? all
        lines.append(pos..<end)
        pos = end + 1
      }
      if from > 0, !lines.isEmpty { lines.removeFirst() } // cut in the middle
      var at = 0, kept = Set<String>(), whole = from == 0
      for (i, l) in lines.enumerated().reversed() where find(mark, l.lowerBound, l.upperBound) != nil {
        guard let o = try? JSONSerialization.jsonObject(with: Data(raw[l])) as? Record, o["type"] as? String == "system", o["subtype"] as? String == "compact_boundary" else { continue }
        let p = (o["compactMetadata"] as? Record)?["preservedMessages"] as? Record
        kept = Set((p?["uuids"] as? [String] ?? []) + (p?["allUuids"] as? [String] ?? []))
        at = i
        whole = true
        break
      }
      guard whole else { return "" }
      func id(_ l: Range<Int>) -> String {
        var a = l.lowerBound
        while let i = find(named, a, l.upperBound) {
          a = i + named.count
          if a + 36 < l.upperBound, raw[a + 36] == UInt8(ascii: "\"") { return String(decoding: raw[a..<a + 36], as: UTF8.self) }
        }
        return ""
      }
      var out = Data()
      for (i, l) in lines.enumerated() where find(linked, l.lowerBound, l.upperBound) != nil && (i >= at || !kept.isEmpty && kept.contains(id(l))) {
        out.append(contentsOf: raw[l])
        out.append(nl)
      }
      return String(decoding: out, as: UTF8.self)
    }
  }

  /// Puts a conversation that came with an import where Claude looks for those of the folder `cwd`. One that is here
  /// already, in any folder, is never written over.
  static func keep(_ id: String, cwd: String, text: String) throws {
    guard id.range(of: "^\(uuid)$", options: .regularExpression) != nil, !cwd.isEmpty, !text.isEmpty else { throw Fail("Bad request") }
    guard claude(id) == nil else { throw Fail("That conversation is here already.") }
    let name = String(cwd.utf16.map { u in u < 128 && (Character(UnicodeScalar(UInt8(u))).isLetter || Character(UnicodeScalar(UInt8(u))).isNumber) ? Character(UnicodeScalar(UInt8(u))) : "-" }.prefix(200))
    let dir = "\(NSHomeDirectory())/.claude/projects/\(name)"
    try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    try Data(text.utf8).write(to: URL(fileURLWithPath: "\(dir)/\(id).jsonl"), options: .withoutOverwriting)
    chmod("\(dir)/\(id).jsonl", 0o600)
  }

  // MARK: whose

  private static let uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
  private static func first(_ pattern: String, in text: String) -> String? {
    guard let m = try? NSRegularExpression(pattern: pattern).firstMatch(in: text, range: NSRange(text.startIndex..., in: text)), let r = Range(m.range(at: 1), in: text) else { return nil }
    return String(text[r])
  }
  private static func start(_ path: String, _ most: Int) -> String {
    guard let h = FileHandle(forReadingAtPath: path) else { return "" }
    defer { try? h.close() }
    return String(decoding: (try? h.read(upToCount: most)) ?? Data(), as: UTF8.self)
  }

  /// What can be read of the agent of that kind that runs as these processes (the one that was started, and those it
  /// runs as itself): the `id` of its conversation, or where that isn't kept or isn't there yet, the file it prints to
  /// (`out`). Nobody tells whose conversation is whose, but each agent leaves a trace of its own (`Whose` in shared/chat).
  static func whose(_ kind: String, _ pids: [Int]) -> Record {
    var out: Record = [:]
    let agy = "\(Paths.home)/.gemini/antigravity-cli"
    for pid in pids {
      let held = Procs.files(pid)
      var id: String?
      switch kind {
      case "claude": // it keeps a small file for each of its processes
        if let d = FileManager.default.contents(atPath: "\(NSHomeDirectory())/.claude/sessions/\(pid).json"), let o = try? JSONSerialization.jsonObject(with: d) as? Record { id = o["sessionId"] as? String }
      case "codex": // it keeps its conversation open, and that of a subagent, which is younger: ids begin with the time
        id = held.values.compactMap { first("^rollout-.*-(\(uuid))\\.jsonl$", in: ($0 as NSString).lastPathComponent) }.min()
      case "agy": // it begins a log with the id of its process, and names there the conversation it sends to
        let logs = ((try? FileManager.default.contentsOfDirectory(atPath: agy + "/log")) ?? []).filter { $0.hasPrefix("cli-") }.sorted().reversed()
        if let log = logs.prefix(60).first(where: { first("process with pid (\\d+)\\b", in: start("\(agy)/log/\($0)", 1 << 10)) == String(pid) }) {
          id = first("(?:Print mode: conversation=|Created conversation |Resuming conversation )(\(uuid))", in: start("\(agy)/log/\(log)", 1 << 20))
        }
      default: break
      }
      if out["out"] == nil, let to = [1, 2].lazy.compactMap({ held[$0] }).first(where: { kind != "agy" || !$0.hasPrefix(agy + "/log/") }) { out["out"] = to }
      if let id, UUID(uuidString: id) != nil, file(kind, id) != nil { out["id"] = id; break } // it is there once something is written
    }
    return out
  }

  // MARK: reading

  /// The conversation from byte offset `from`: prompts, replies, tool calls (with what an edit took out and put in, the
  /// questions asked and the plans and tasks made) and short results, and the "model" that answered last. "next" is
  /// where the following read starts. With `tail`, a first read takes only that much of the end, and "more" says so.
  static func read(_ path: String, kind: String = "claude", from: Int, tail: Int = 0) -> Record {
    guard let h = FileHandle(forReadingAtPath: path) else { return ["error": "missing"] }
    defer { try? h.close() }
    let size = Int((try? h.seekToEnd()) ?? 0), reset = from > size
    var start = reset ? 0 : max(from, 0)
    let short = start == 0 && tail > 0 && size > tail
    if short { start = size - tail }
    try? h.seek(toOffset: UInt64(start))
    var data = (try? h.read(upToCount: min(size - start, window))) ?? Data()
    if short, let i = data.firstIndex(of: 0x0A) { // from the middle of a line: that one is left to an earlier read
      start += data.distance(from: data.startIndex, to: i) + 1
      data = data[data.index(after: i)...]
    }
    var into = Reading()
    let last = data.lastIndex(of: 0x0A)
    if let last {
      for line in data[data.startIndex..<last].split(separator: 0x0A) {
        guard let o = (try? JSONSerialization.jsonObject(with: Data(line))) as? Record else { continue }
        into.at = time(text(o[kind == "agy" ? "created_at" : "timestamp"]))
        switch kind {
        case "agy": agy(o, &into)
        case "codex": codex(o, &into)
        default: claude(o, &into)
        }
      }
    }
    var next = start
    if let last { next += data.distance(from: data.startIndex, to: last) + 1 } else if data.count == window { next += window } // one line, longer than is read at once: passed over
    var out: Record = ["entries": into.entries, "next": next, "reset": reset]
    if short { out["more"] = true }
    if !into.model.isEmpty { out["model"] = into.model }
    return out
  }

  private struct Reading {
    var entries: [Record] = [], model = "", at: Int?, inherited = false
    var handbacks = Set<String>()
    mutating func add(_ e: Record) {
      var e = e
      if let at { e["at"] = at }
      entries.append(e)
    }
    mutating func say(_ role: String, _ t: String) { if !t.isEmpty { add(["r": role, "t": cut(t, 12000)]) } }
  }

  // MARK: Claude

  private static func claude(_ o: Record, _ into: inout Reading) {
    let kind = text(o["type"])
    func say(_ role: String, _ s: String) {
      var t = clean(s)
      if role == "u" {
        if t.hasPrefix("[Request interrupted") { into.say("mark", "Interrupted"); return }
        t = typed(t)
      }
      into.say(role, t)
    }
    if kind == "system", text(o["subtype"]) == "compact_boundary" { into.say("mark", "Earlier conversation compacted"); return }
    // What is typed while Claude works waits in a queue, and is kept as a record of its own.
    if kind == "attachment", let a = o["attachment"] as? Record, text(a["type"]) == "queued_command" {
      if let e = notice(text(a["prompt"])) { into.add(e); return }
      guard text(a["commandMode"]) == "prompt", human(a) else { return }
      if let t = a["prompt"] as? String { say("u", t) }
      for v in list(a["prompt"]) { say("u", text(v["text"])) }
      return
    }
    if let from = o["origin"] as? Record, text(from["kind"]) == "peer", flag(from["handback"]) { // what a subagent came back with
      into.add(helper("", text(from["from"]), "", 0, text(from["handbackReportText"])))
      return
    }
    guard kind == "user" || kind == "assistant", !flag(o["isMeta"]), !flag(o["isCompactSummary"]), let msg = o["message"] as? Record else { return }
    let role = kind == "user" ? "u" : "a"
    let m = text(msg["model"])
    if role == "a", !m.isEmpty, !m.hasPrefix("<") { into.model = m }
    let theirs = role == "a" || human(o) // not a notice from a task or another session
    if let t = msg["content"] as? String { if theirs { say(role, t) } else if let e = notice(t) { into.add(e) }; return }
    for b in list(msg["content"]) {
      switch text(b["type"]) {
      case "text": if theirs { say(role, text(b["text"])) }
      case "tool_use":
        let input = b["input"] as? Record ?? [:], name = text(b["name"]), id = text(b["id"])
        // A subagent's report to its caller reads as its final reply.
        if name == "SubagentHandback", let m = input["message"] as? String {
          if !id.isEmpty { into.handbacks.insert(id) }
          into.add(["r": "a", "t": cut(clean(m), 12000)])
          continue
        }
        var e: Record = ["r": "tool", "n": name.isEmpty ? "Tool" : name, "a": toolArg(input), "id": id]
        ran(&e, text(input["command"]))
        let (was, put) = change(input)
        if !was.isEmpty { e["was"] = cut(was, 2000) }
        if !put.isEmpty { e["is"] = cut(put, 2000) }
        ask(&e, name, input)
        into.add(e)
      case "tool_result":
        let id = text(b["tool_use_id"])
        if into.handbacks.contains(id) { continue }
        let t = b["content"] as? String ?? list(b["content"]).compactMap { text($0["type"]) == "text" ? text($0["text"]) : text($0["type"]) == "image" ? "[image]" : nil }.joined(separator: "\n")
        var e: Record = ["r": "res", "t": cut(clean(t), 600), "err": flag(b["is_error"]), "id": id]
        let r = o["toolUseResult"] as? Record ?? [:]
        if let answers = r["answers"] as? Record, !answers.isEmpty { e["answers"] = answers }
        let again = text(r["resumedAgentId"]) // one that had ended was written to
        if !again.isEmpty { e["agent"] = ["id": again, "state": "running"] }
        into.add(started(r, id) ?? e)
      default: break
      }
    }
  }

  /// A result that says how a subagent is doing: by the call that started it, by its own id, or both.
  private static func helper(_ call: String, _ id: String, _ state: String, _ ms: Double, _ said: String) -> Record {
    var a: Record = ["id": id]
    if !state.isEmpty { a["state"] = state }
    if ms > 0 { a["ms"] = Int(ms) }
    return ["r": "res", "id": call, "err": false, "t": cut(clean(said), 12000), "agent": a]
  }

  /// The result of a call for a subagent: one that runs on in the background has only been sent off, and what Claude is
  /// told of that is nothing to show.
  private static func started(_ r: Record, _ call: String) -> Record? {
    let id = text(r["agentId"])
    switch text(r["status"]) {
    case "async_launched": return helper(call, id, "running", 0, "")
    case "completed":
      let report = text((r["handbackReport"] as? Record)?["text"])
      return helper(call, id, "done", number(r["totalDurationMs"]), report.isEmpty ? list(r["content"]).map { text($0["text"]) }.first { !$0.isEmpty } ?? "" : report)
    default: return nil
    }
  }

  /// What Claude Code tells Claude of a subagent in the background. One that waits for something of its own isn't over.
  /// Its report is in the notice, or comes as a message of its own.
  private static func notice(_ s: String) -> Record? {
    let about = between(s, "<summary>", "</summary>")
    guard s.hasPrefix("<task-notification>"), about.hasPrefix("Agent \"") || about.hasPrefix("Background agent \"") else { return nil }
    let status = between(s, "<status>", "</status>")
    let state = status == "failed" ? "failed" : status == "stopped" || status == "killed" ? "stopped" : about.hasSuffix("\" finished") ? "done" : "running"
    var said = between(s, "<result>", "</result>")
    if state == "running" || said.hasPrefix("This agent's report was delivered to you") { said = "" }
    return helper(between(s, "<tool-use-id>", "</tool-use-id>"), between(s, "<task-id>", "</task-id>"), state, Double(between(s, "<duration_ms>", "</duration_ms>")) ?? 0, said)
  }

  /// Whether a message is a person's own, where the transcript says who sent it.
  private static func human(_ o: Record) -> Bool { (o["origin"] as? Record).map { text($0["kind"]) == "human" } ?? true }

  /// What a person would know of a message sent in their name: a command reads as it was typed, and what Claude Code
  /// wrote around one is left out.
  private static func typed(_ s: String) -> String {
    if s.hasPrefix("<command-") { return trim(between(s, "<command-name>", "</command-name>") + " " + between(s, "<command-args>", "</command-args>")) }
    if s.hasPrefix("<local-command-") || s.hasPrefix("<task-notification>") { return "" }
    // Lines that it puts before and after a longer paste, as which Still sends a message.
    return s.contains("<pasted_content ") ? trim(s.replacingOccurrences(of: "(?m)^</?pasted_content id=\"[^\"\\n]*\">\\n?", with: "", options: .regularExpression)) : s
  }

  private static func ask(_ e: inout Record, _ name: String, _ input: Record) {
    switch name {
    case "AskUserQuestion": if let q = input["questions"] as? [Any], !q.isEmpty { e["q"] = q }
    case "ExitPlanMode": e["plan"] = cut(text(input["plan"]), 12000)
    case "TodoWrite": if let t = input["todos"] as? [Any], !t.isEmpty { e["todos"] = t }
    case "TaskCreate", "TaskUpdate": e["task"] = ["id": text(input["taskId"]), "subject": cut(text(input["subject"]), 200), "status": text(input["status"])]
    default: break
    }
  }

  /// What a call that writes a file takes out of it and puts in.
  private static func change(_ i: Record) -> (String, String) {
    if i["new_string"] != nil { return (text(i["old_string"]), text(i["new_string"])) }
    let edits = i["edits"] as? [Any] ?? []
    if !edits.isEmpty {
      let all = edits.map { $0 as? Record ?? [:] }
      return (all.map { text($0["old_string"]) }.joined(separator: "\n"), all.map { text($0["new_string"]) }.joined(separator: "\n"))
    }
    return ("", text(i["file_path"]).isEmpty ? "" : text(i["content"]))
  }

  // MARK: Codex

  private static func codex(_ o: Record, _ into: inout Reading) {
    let p = o["payload"] as? Record ?? [:]
    switch text(o["type"]) {
    // A subagent's file may begin with its caller's, cut off where it was sent off.
    case "session_meta": if text(p["thread_source"]) == "subagent", !text(p["forked_from_id"]).isEmpty { into.inherited = true }
    case "turn_context": if !text(p["model"]).isEmpty { into.model = text(p["model"]) }
    case "compacted": into.say("mark", "Earlier conversation compacted")
    case "event_msg":
      if text(p["type"]) == "turn_aborted" {
        if into.inherited { into.entries = []; into.inherited = false } else { into.say("mark", "Interrupted") }
      }
      // Each is written once it is over, so a call comes together with its result.
      if text(p["type"]) == "item_completed", let item = p["item"] as? Record { codexItem(item, &into) }
    case "response_item" where text(p["type"]) == "agent_message":
      // What a subagent says to its caller. What the caller says to it can't be read.
      let all = parts(p["content"])
      if let at = all.range(of: "\nPayload:\n"), !trim(String(all[at.upperBound...])).isEmpty { into.add(helper(text(p["author"]), "", "", 0, String(all[at.upperBound...]))) }
    default: break
    }
  }

  private static func codexItem(_ item: Record, _ into: inout Reading) {
    let id = text(item["id"]), failed = ["failed", "declined"].contains(text(item["status"]))
    func did(_ name: String, _ arg: String, _ out: String, _ failed: Bool) {
      var e: Record = ["r": "tool", "n": name, "a": firstLine(arg), "id": id]
      if name == "Bash" { ran(&e, arg) }
      into.add(e)
      into.add(["r": "res", "t": cut(trim(out), 600), "err": failed, "id": id])
    }
    switch text(item["type"]) {
    case "UserMessage": into.say("u", trim(parts(item["content"])))
    case "AgentMessage": into.say("a", trim(parts(item["content"])))
    case "Plan": into.say("a", trim(text(item["text"])))
    case "CommandExecution":
      var words = (item["command"] as? [Any] ?? []).map(text)
      if words.count == 3, words[1] == "-lc" || words[1] == "-c" { words.removeFirst(2) } // what the shell was given
      let cmd = words.joined(separator: " ")
      if !cmd.isEmpty { did("Bash", cmd, text(item["aggregated_output"]), failed || number(item["exit_code"]) != 0) }
    case "FileChange":
      let changes = item["changes"] as? Record ?? [:]
      for (i, path) in changes.keys.sorted(by: { $0.utf8.lexicographicallyPrecedes($1.utf8) }).enumerated() {
        let c = changes[path] as? Record ?? [:], call = "\(id) \(i)"
        var e: Record = ["r": "tool", "n": "Edit", "a": cut(path, 240), "id": call], was = "", put = ""
        switch text(c["type"]) {
        case "add": e["n"] = "Write"; put = text(c["content"])
        case "delete": was = text(c["content"])
        default: (was, put) = sides(text(c["unified_diff"]))
        }
        if !was.isEmpty { e["was"] = cut(was, 2000) }
        if !put.isEmpty { e["is"] = cut(put, 2000) }
        into.add(e)
        into.add(["r": "res", "t": cut(trim(text(item["stderr"])), 600), "err": failed, "id": call])
      }
    case "McpToolCall":
      let name = text(item["tool"])
      did(name.isEmpty ? "Tool" : name, toolArg(item["arguments"] as? Record ?? [:]), parts((item["result"] as? Record)?["content"]), failed)
    case "WebSearch", "Extension": if !text(item["query"]).isEmpty { did("WebSearch", text(item["query"]), "", failed) }
    case "ImageGeneration": did("GenerateImage", text(item["revised_prompt"]), "", failed)
    case "SubAgentActivity": // known by its place among the others, "/root/read_the_docs", and by its conversation's id
      let who = text(item["agent_path"]), thread = text(item["agent_thread_id"])
      switch text(item["kind"]) {
      case "started":
        let name = who.components(separatedBy: "/").last!.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ")
        into.add(["r": "tool", "n": "Agent", "a": cut(name.prefix(1).uppercased() + name.dropFirst(), 240), "id": who])
        into.add(helper(who, thread, "running", 0, ""))
      case "interacted": into.add(helper(who, thread, "running", 0, "")) // written to, so it works again
      case "completed": into.add(helper(who, thread, "done", 0, ""))
      case "interrupted": into.add(helper(who, thread, "stopped", 0, ""))
      default: break
      }
    case "ImageView": did("Read", text(item["path"]), "", false)
    default: break
    }
  }

  private static func parts(_ v: Any?) -> String { list(v).map { text($0["text"]) }.filter { !$0.isEmpty }.joined(separator: "\n") }

  /// What a diff takes out and puts in.
  private static func sides(_ diff: String) -> (String, String) {
    var old: [String] = [], new: [String] = []
    for line in diff.components(separatedBy: "\n") where !line.hasPrefix("--- ") && !line.hasPrefix("+++ ") {
      if line.hasPrefix("-") { old.append(String(line.dropFirst())) } else if line.hasPrefix("+") { new.append(String(line.dropFirst())) }
    }
    return (old.joined(separator: "\n"), new.joined(separator: "\n"))
  }

  // MARK: Antigravity

  /// Antigravity's tools by the names Claude has for the same, which is what a reader knows.
  private static let agyTools = [
    "run_command": "Bash", "read_file": "Read", "view_file": "Read", "write_file": "Write", "edit_file": "Edit",
    "grep_search": "Grep", "find_by_name": "Glob", "search_web": "WebSearch", "read_url_content": "WebFetch",
    "invoke_subagent": "Agent", "ask_question": "AskUserQuestion", "update_steps": "TodoWrite", "send_message": "SendMessage",
    "generate_image": "GenerateImage", "manage_task": "TaskOutput", "manage_subagents": "TaskOutput",
  ]

  /// A line a step. A call has no id: its results are the steps right after it, in order, so a step's number says whose
  /// result it is.
  private static func agy(_ o: Record, _ into: inout Reading) {
    let step = Int(number(o["step_index"])), content = text(o["content"])
    switch text(o["type"]) {
    case "USER_INPUT":
      // Around it is what the CLI adds: the time, changed settings.
      let t = trim(content.contains("<USER_REQUEST>") ? between(content, "<USER_REQUEST>", "</USER_REQUEST>") : content)
      let pictures = list(o["media"]).filter { text($0["mime_type"]).hasPrefix("image/") }.count // as the others write them down
      if text(o["source"]) == "USER_EXPLICIT" { into.say("u", trim(String(repeating: "[Image] ", count: pictures) + t)) }
    case "PLANNER_RESPONSE":
      if !text(o["model"]).isEmpty { into.model = text(o["model"]) }
      into.say("a", trim(content))
      for (i, c) in (o["tool_calls"] as? [Any] ?? []).enumerated() { into.add(agyCall(c as? Record ?? [:], "\(step + 1 + i)")) }
      if text(o["status"]) == "CANCELED" { into.say("mark", "Interrupted") }
    case "GENERIC":
      let t = agyResult(content)
      var e: Record = ["r": "res", "t": cut(t, 600), "err": number(o["exit_code"]) != 0 || text(o["status"]) == "ERROR", "id": "\(step)"]
      let answers = agyAnswers(t)
      if !answers.isEmpty { e["answers"] = answers }
      if t.hasPrefix("Message sent to \"") { e["agent"] = ["id": between(t, "Message sent to \"", "\""), "state": "running"] } // one that had ended works again
      if t.hasPrefix("Created the following subagent") { e = helper("\(step)", between(t, "\"conversationId\":  \"", "\""), "running", 0, "") }
      into.add(e)
    case "SYSTEM_MESSAGE": // a subagent says so when it is done; a command is a task of the conversation's, with a / in its name
      let from = between(content, " sender=", " "), said = between(content, " content=", "</SYSTEM_MESSAGE>")
      if from.isEmpty || from == "system" || from.contains("/") { break }
      if step == 0, o["step_index"] != nil { into.say("u", trim(said)) } // what a subagent's conversation begins with: its task
      else { into.add(helper("", from, "done", 0, said)) }
    default: break
    }
  }

  /// An argument is JSON of its own, inside a string. A long one is cut off in the middle of that, and says so.
  private static func agyArg(_ v: Any) -> Any {
    guard let s = v as? String else { return v }
    func read(_ s: String) -> Any? { try? JSONSerialization.jsonObject(with: Data(s.utf8), options: .fragmentsAllowed) }
    if let v = read(s) { return v }
    guard s.hasPrefix("\""), let end = s.range(of: "\n<truncated ", options: .backwards)?.lowerBound else { return s }
    var body = s[..<end]
    for _ in 0..<12 where !body.isEmpty { // less what is left of an escape
      if let t = read(body + "\"") as? String { return t + "…" }
      body.removeLast()
    }
    return s
  }

  private static func agyCall(_ c: Record, _ id: String) -> Record {
    let args = (c["args"] as? Record ?? [:]).mapValues(agyArg)
    let known = text(c["name"]), said = firstLine(trim(text(args["toolSummary"])))
    var name = agyTools[known] ?? (known.isEmpty ? "Tool" : known), arg = ""
    for k in ["CommandLine", "Path", "AbsolutePath", "Role", "Query", "query", "Pattern", "Url", "Message", "Prompt"] where arg.isEmpty { arg = firstLine(trim(text(args[k]))) }
    if agyTools[known] == nil, !said.isEmpty { name = said; arg = "" } // any other says itself what it is for
    if name == "TaskOutput", text(args["Action"]) == "kill" { name = "TaskStop" }
    var e: Record = ["r": "tool", "n": name, "id": id, "a": arg]
    ran(&e, text(args["CommandLine"]))
    switch name {
    case "Edit":
      let edits = [args] + list(args["Edits"])
      func all(_ k: String) -> String { edits.count == 1 ? text(args[k]) : edits.dropFirst().map { text($0[k]) }.joined(separator: "\n") }
      e["was"] = cut(all("Target"), 2000); e["is"] = cut(all("Replacement"), 2000)
    case "TodoWrite":
      let todos = list(args["steps"]).map { v -> Record in
        ["content": cut(text(v["title"]), 240), "status": text(v["status"]) == "done" ? "completed" : text(v["status"])]
      }
      if !todos.isEmpty { e["todos"] = todos }
    case "Write": e["is"] = cut(text(args["Content"]), 2000)
    case "AskUserQuestion":
      let qs = args["questions"] as? [Any] ?? []
      if !qs.isEmpty {
        e["a"] = cut(text((qs[0] as? Record)?["question"]), 240)
        e["q"] = qs.map { v -> Record in
          let q = v as? Record ?? [:]
          return ["question": text(q["question"]), "options": (q["options"] as? [Any] ?? []).map { ["label": text($0)] }, "multiSelect": flag(q["is_multi_select"])]
        }
      }
    default: break
    }
    return e
  }

  /// What a tool answered, without the times it is headed with.
  private static func agyResult(_ s: String) -> String {
    var lines = s.components(separatedBy: "\n")
    while let first = lines.first, ["Created At: ", "Completed At: ", "Duration: "].contains(where: first.hasPrefix) { lines.removeFirst() }
    return trim(lines.joined(separator: "\n"))
  }

  /// The answers to a call's questions, by their place: "A1: red, green".
  private static func agyAnswers(_ s: String) -> Record {
    var out: Record = [:]
    for line in s.components(separatedBy: "\n").map(trim) {
      guard line.hasPrefix("A"), let colon = line.range(of: ": ") else { continue }
      let n = line[line.index(after: line.startIndex)..<colon.lowerBound]
      if !n.isEmpty, n.allSatisfy({ ("0"..."9").contains($0) }) { out[String(n)] = String(line[colon.upperBound...]) }
    }
    return out
  }

  // MARK: text

  /// `s`, or its first `n` characters and a mark that there were more.
  private static func cut(_ s: String, _ n: Int) -> String {
    if s.utf8.count <= n { return s }
    let u = s.unicodeScalars
    guard let i = u.index(u.startIndex, offsetBy: n, limitedBy: u.endIndex), i < u.endIndex else { return s }
    return String(u[..<i]) + "…"
  }

  /// Drops the bookkeeping Claude Code adds to messages, such as system reminders.
  private static func clean(_ s: String) -> String {
    var t = s
    while let a = t.range(of: "<system-reminder>"), let b = t.range(of: "</system-reminder>", range: a.upperBound..<t.endIndex) { t.removeSubrange(a.lowerBound..<b.upperBound) }
    return trim(t)
  }

  /// Keeps the whole of a command that names an agent, which may start one: what the page shows of it is a line, or
  /// what it was said to be for.
  private static func ran(_ e: inout Record, _ command: String) {
    if ["claude", "codex", "agy"].contains(where: command.contains) { e["run"] = cut(command, 12000) }
  }

  private static func toolArg(_ i: Record) -> String {
    for k in ["description", "command", "file_path", "path", "pattern", "url", "query", "skill", "task_id", "prompt"] where !text(i[k]).isEmpty { return firstLine(text(i[k])) }
    return cut(text((i["questions"] as? [Any])?.first.flatMap { ($0 as? Record)?["question"] }), 240) // what AskUserQuestion asks
  }

  private static func firstLine(_ s: String) -> String {
    let u = s.unicodeScalars.drop { $0 == "\r" || $0 == "\n" }
    var line = String(String.UnicodeScalarView(u.prefix { $0 != "\n" }))
    while line.unicodeScalars.last == "\r" { line.unicodeScalars.removeLast() }
    return cut(line, 240)
  }

  private static func between(_ s: String, _ open: String, _ shut: String) -> String {
    guard let a = s.range(of: open) else { return "" }
    return trim(String(s[a.upperBound..<(s.range(of: shut, range: a.upperBound..<s.endIndex)?.lowerBound ?? s.endIndex)]))
  }

  private static func trim(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }
  private static func text(_ v: Any?) -> String { v as? String ?? "" }
  private static func flag(_ v: Any?) -> Bool { v as? Bool ?? false }
  private static func number(_ v: Any?) -> Double { v as? Double ?? 0 }
  private static func list(_ v: Any?) -> [Record] { (v as? [Any] ?? []).compactMap { $0 as? Record } }

  private static let precise: ISO8601DateFormatter = { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f }()
  private static let plain = ISO8601DateFormatter()
  /// When a record was written, in milliseconds.
  private static func time(_ s: String) -> Int? {
    s.isEmpty ? nil : (precise.date(from: s) ?? plain.date(from: s)).map { Int(($0.timeIntervalSince1970 * 1000).rounded()) }
  }
}
