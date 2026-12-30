package chat

import (
	"bytes"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"
)

// ReadCodex is Read for a conversation of Codex, its rollout file: a line a record, in the same entries. What was
// said and done is in its items, each written once it is over, so a call comes together with its result.
func ReadCodex(path string, from, tail int) map[string]any {
	data, start, reset, short, ok := load(path, from, tail)
	if !ok {
		return map[string]any{"error": "missing"}
	}
	entries := []map[string]any{}
	model, last := "", bytes.LastIndexByte(data, '\n')
	inherited := false
	var lines [][]byte
	if last >= 0 {
		lines = bytes.Split(data[:last], []byte("\n"))
	}
	for _, line := range lines {
		o := parse(line)
		p := object(o["payload"])
		at, _ := time.Parse(time.RFC3339, text(o["timestamp"]))
		entry := func(e map[string]any) {
			if !at.IsZero() {
				e["at"] = at.UnixMilli()
			}
			entries = append(entries, e)
		}
		switch text(o["type"]) {
		case "session_meta": // a subagent's file may begin with its caller's, cut off where it was sent off
			inherited = inherited || text(p["thread_source"]) == "subagent" && text(p["forked_from_id"]) != ""
		case "turn_context":
			if m := text(p["model"]); m != "" {
				model = m
			}
		case "compacted":
			entry(map[string]any{"r": "mark", "t": "Earlier conversation compacted"})
		case "event_msg":
			switch text(p["type"]) {
			case "turn_aborted":
				if inherited {
					entries, inherited = []map[string]any{}, false
					break
				}
				entry(map[string]any{"r": "mark", "t": "Interrupted"})
			case "item_completed":
				codexItem(object(p["item"]), entry)
			}
		case "response_item":
			if text(p["type"]) != "agent_message" {
				break
			}
			// What a subagent says to its caller. What the caller says to it can't be read.
			if _, said, ok := strings.Cut(parts(p["content"]), "\nPayload:\n"); ok && strings.TrimSpace(said) != "" {
				entry(helper(text(p["author"]), "", "", 0, said))
			}
		}
	}
	a := map[string]any{"entries": entries, "next": start + last + 1, "reset": reset}
	if last < 0 && len(data) == window { // one line, longer than is read at once: passed over
		a["next"] = start + len(data)
	}
	if short {
		a["more"] = true
	}
	if model != "" {
		a["model"] = model
	}
	return a
}

func codexItem(item map[string]any, entry func(map[string]any)) {
	id := text(item["id"])
	say := func(role, t string) {
		if t = strings.TrimSpace(t); t != "" {
			entry(map[string]any{"r": role, "t": cut(t, 12000)})
		}
	}
	did := func(name, arg, out string, failed bool) {
		e := map[string]any{"r": "tool", "n": name, "a": firstLine(arg), "id": id}
		if name == "Bash" {
			ran(e, arg)
		}
		entry(e)
		entry(map[string]any{"r": "res", "t": cut(strings.TrimSpace(out), 600), "err": failed, "id": id})
	}
	status := text(item["status"])
	failed := status == "failed" || status == "declined"
	switch text(item["type"]) {
	case "UserMessage":
		say("u", parts(item["content"]))
	case "AgentMessage":
		say("a", parts(item["content"]))
	case "Plan":
		say("a", text(item["text"]))
	case "CommandExecution":
		var words []string
		for _, w := range array(item["command"]) {
			words = append(words, text(w))
		}
		if len(words) == 3 && (words[1] == "-lc" || words[1] == "-c") { // what the shell was given
			words = words[2:]
		}
		if cmd := strings.Join(words, " "); cmd != "" {
			code, _ := item["exit_code"].(float64)
			did("Bash", cmd, text(item["aggregated_output"]), failed || code != 0)
		}
	case "FileChange":
		changes := object(item["changes"])
		var paths []string
		for path := range changes {
			paths = append(paths, path)
		}
		slices.Sort(paths)
		for i, path := range paths {
			c, call := object(changes[path]), fmt.Sprint(id, " ", i)
			e := map[string]any{"r": "tool", "n": "Edit", "a": cut(path, 240), "id": call}
			was, is := "", ""
			switch text(c["type"]) {
			case "add":
				e["n"], is = "Write", text(c["content"])
			case "delete":
				was = text(c["content"])
			default:
				was, is = sides(text(c["unified_diff"]))
			}
			if was != "" {
				e["was"] = cut(was, 2000)
			}
			if is != "" {
				e["is"] = cut(is, 2000)
			}
			entry(e)
			entry(map[string]any{"r": "res", "t": cut(strings.TrimSpace(text(item["stderr"])), 600), "err": failed, "id": call})
		}
	case "McpToolCall":
		name := text(item["tool"])
		if name == "" {
			name = "Tool"
		}
		did(name, toolArg(object(item["arguments"])), parts(object(item["result"])["content"]), failed)
	case "WebSearch", "Extension":
		if q := text(item["query"]); q != "" {
			did("WebSearch", q, "", failed)
		}
	case "ImageGeneration":
		did("GenerateImage", text(item["revised_prompt"]), "", failed)
	case "SubAgentActivity": // known by its place among the others, "/root/read_the_docs", and by its conversation's id
		who, thread := text(item["agent_path"]), text(item["agent_thread_id"])
		switch text(item["kind"]) {
		case "started":
			name := []rune(strings.NewReplacer("_", " ", "-", " ").Replace(who[strings.LastIndex(who, "/")+1:]))
			if len(name) > 0 {
				name[0] = unicode.ToUpper(name[0])
			}
			entry(map[string]any{"r": "tool", "n": "Agent", "a": cut(string(name), 240), "id": who})
			entry(helper(who, thread, "running", 0, ""))
		case "interacted": // written to, so it works again
			entry(helper(who, thread, "running", 0, ""))
		case "completed":
			entry(helper(who, thread, "done", 0, ""))
		case "interrupted":
			entry(helper(who, thread, "stopped", 0, ""))
		}
	case "ImageView":
		did("Read", text(item["path"]), "", false)
	}
}

// parts is the text of a message that comes in pieces.
func parts(v any) string {
	var out []string
	for _, p := range array(v) {
		if t := text(object(p)["text"]); t != "" {
			out = append(out, t)
		}
	}
	return strings.Join(out, "\n")
}

// sides is what a diff takes out and puts in.
func sides(diff string) (was, is string) {
	var old, new []string
	for line := range strings.SplitSeq(diff, "\n") {
		switch {
		case strings.HasPrefix(line, "--- ") || strings.HasPrefix(line, "+++ "):
		case strings.HasPrefix(line, "-"):
			old = append(old, line[1:])
		case strings.HasPrefix(line, "+"):
			new = append(new, line[1:])
		}
	}
	return strings.Join(old, "\n"), strings.Join(new, "\n")
}

// firstLine is the first line of what a tool was given that says anything.
func firstLine(s string) string {
	first, _, _ := strings.Cut(strings.TrimLeft(s, "\r\n"), "\n")
	return cut(strings.TrimRight(first, "\r"), 240)
}
