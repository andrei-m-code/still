// Package chat reads an agent's conversation from its transcript: what a reader needs of it, and no more. The Mac app
// does the same in native/Chat.swift: a change to one goes into both.
package chat

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// window is the most of a transcript one read takes.
const window = 32 << 20

// Of reads the conversation of an agent, by the kind of its session, the way that agent writes it down.
func Of(kind, path string, from, tail int) map[string]any {
	switch kind {
	case "agy":
		return ReadAntigravity(path, from, tail)
	case "codex":
		return ReadCodex(path, from, tail)
	}
	return Read(path, from, tail)
}

// Read returns the conversation in the transcript (JSONL) at path from byte offset from: prompts, replies,
// tool calls (with what an edit took out and put in, the questions asked and the plans and tasks made), how the
// subagents it started are doing (an "agent" on a result: its id, its state and how long it took in "ms") and
// short tool results, and the "model" that answered last. "next" is where the following read starts. With tail above 0, a first
// read takes only that much of the end, and "more" says there is something before it.
func Read(path string, from, tail int) map[string]any {
	data, start, reset, short, ok := load(path, from, tail)
	if !ok {
		return map[string]any{"error": "missing"}
	}
	entries := []map[string]any{}
	model, at := "", int64(0) // the last to answer, and when the record being read was written
	answer := func(next int) map[string]any {
		a := map[string]any{"entries": entries, "next": next, "reset": reset}
		if short {
			a["more"] = true
		}
		if model != "" {
			a["model"] = model
		}
		return a
	}
	entry := func(e map[string]any) {
		if at > 0 {
			e["at"] = at
		}
		entries = append(entries, e)
	}
	last := bytes.LastIndexByte(data, '\n')
	if last < 0 {
		if len(data) == window { // one line, longer than is read at once: passed over, or every read would stop at it
			return answer(start + len(data))
		}
		return answer(start)
	}
	handbacks := map[string]bool{}
	add := func(role, t string) {
		if t != "" {
			entry(map[string]any{"r": role, "t": cut(t, 12000)})
		}
	}
	say := func(role, t string) {
		if t = clean(t); role == "u" {
			if strings.HasPrefix(t, "[Request interrupted") {
				add("mark", "Interrupted")
				return
			}
			t = typed(t)
		}
		add(role, t)
	}
	for _, line := range bytes.Split(data[:last], []byte("\n")) {
		o := parse(line)
		kind := text(o["type"])
		at = 0
		if t, err := time.Parse(time.RFC3339, text(o["timestamp"])); err == nil {
			at = t.UnixMilli()
		}
		if kind == "system" && text(o["subtype"]) == "compact_boundary" {
			add("mark", "Earlier conversation compacted")
			continue
		}
		// What is typed while Claude works waits in a queue, and is kept as a record of its own.
		if a := object(o["attachment"]); kind == "attachment" && text(a["type"]) == "queued_command" {
			if e := notice(text(a["prompt"])); e != nil {
				entry(e)
				continue
			}
			if text(a["commandMode"]) == "prompt" && human(a) {
				if t, ok := a["prompt"].(string); ok {
					say("u", t)
				}
				for _, v := range array(a["prompt"]) {
					say("u", text(object(v)["text"]))
				}
			}
			continue
		}
		if from := object(o["origin"]); text(from["kind"]) == "peer" && flag(from["handback"]) { // what a subagent came back with
			entry(helper("", text(from["from"]), "", 0, text(from["handbackReportText"])))
			continue
		}
		msg := object(o["message"])
		if (kind != "user" && kind != "assistant") || flag(o["isMeta"]) || flag(o["isCompactSummary"]) || msg == nil {
			continue
		}
		role := "a"
		if kind == "user" {
			role = "u"
		} else if m := text(msg["model"]); m != "" && !strings.HasPrefix(m, "<") {
			model = m
		}
		theirs := role == "a" || human(o) // not a notice from a task or another session
		if t, ok := msg["content"].(string); ok {
			if theirs {
				say(role, t)
			} else if e := notice(t); e != nil {
				entry(e)
			}
			continue
		}
		for _, v := range array(msg["content"]) {
			b := object(v)
			switch text(b["type"]) {
			case "text":
				if theirs {
					say(role, text(b["text"]))
				}
			case "tool_use":
				input := object(b["input"])
				// A subagent's report to its caller reads as its final reply.
				if m, ok := input["message"].(string); ok && text(b["name"]) == "SubagentHandback" {
					if id := text(b["id"]); id != "" {
						handbacks[id] = true
					}
					entry(map[string]any{"r": "a", "t": cut(clean(m), 12000)})
					continue
				}
				name := text(b["name"])
				if name == "" {
					name = "Tool"
				}
				e := map[string]any{"r": "tool", "n": name, "a": toolArg(input), "id": text(b["id"])}
				ran(e, text(input["command"]))
				was, is := change(input)
				if was != "" {
					e["was"] = cut(was, 2000)
				}
				if is != "" {
					e["is"] = cut(is, 2000)
				}
				ask(e, name, input)
				entry(e)
			case "tool_result":
				if id := text(b["tool_use_id"]); id != "" && handbacks[id] {
					continue
				}
				t, ok := b["content"].(string)
				if !ok {
					var parts []string
					for _, p := range array(b["content"]) {
						switch part := object(p); text(part["type"]) {
						case "text":
							parts = append(parts, text(part["text"]))
						case "image":
							parts = append(parts, "[image]")
						}
					}
					t = strings.Join(parts, "\n")
				}
				e := map[string]any{"r": "res", "t": cut(clean(t), 600), "err": flag(b["is_error"]), "id": text(b["tool_use_id"])}
				if answers := object(object(o["toolUseResult"])["answers"]); len(answers) > 0 {
					e["answers"] = answers
				}
				if id := text(object(o["toolUseResult"])["resumedAgentId"]); id != "" { // one that had ended was written to
					e["agent"] = map[string]any{"id": id, "state": "running"}
				}
				if h := started(object(o["toolUseResult"]), text(b["tool_use_id"])); h != nil {
					e = h
				}
				entry(e)
			}
		}
	}
	return answer(start + last + 1)
}

// helper is a result that says how a subagent is doing: by the call that started it, by its own id, or both.
func helper(call, id, state string, ms float64, said string) map[string]any {
	a := map[string]any{"id": id}
	if state != "" {
		a["state"] = state
	}
	if ms > 0 {
		a["ms"] = int64(ms)
	}
	return map[string]any{"r": "res", "id": call, "err": false, "t": cut(clean(said), 12000), "agent": a}
}

// started is the result of a call for a subagent: one that runs on in the background has only been sent off, and
// what Claude is told of that is nothing to show.
func started(r map[string]any, call string) map[string]any {
	id := text(r["agentId"])
	switch text(r["status"]) {
	case "async_launched":
		return helper(call, id, "running", 0, "")
	case "completed":
		said := text(object(r["handbackReport"])["text"])
		for _, p := range array(r["content"]) {
			if t := text(object(p)["text"]); said == "" {
				said = t
			}
		}
		ms, _ := r["totalDurationMs"].(float64)
		return helper(call, id, "done", ms, said)
	}
	return nil
}

// notice reads what Claude Code tells Claude of a subagent in the background. One that waits for something of its
// own isn't over. Its report is in the notice, or comes as a message of its own.
func notice(s string) map[string]any {
	about := between(s, "<summary>", "</summary>")
	if !strings.HasPrefix(s, "<task-notification>") || !strings.HasPrefix(about, `Agent "`) && !strings.HasPrefix(about, `Background agent "`) {
		return nil
	}
	state := "running"
	switch status := between(s, "<status>", "</status>"); {
	case status == "failed":
		state = "failed"
	case status == "stopped" || status == "killed":
		state = "stopped"
	case strings.HasSuffix(about, `" finished`):
		state = "done"
	}
	said := between(s, "<result>", "</result>")
	if state == "running" || strings.HasPrefix(said, "This agent's report was delivered to you") {
		said = ""
	}
	ms, _ := strconv.ParseFloat(between(s, "<duration_ms>", "</duration_ms>"), 64)
	return helper(between(s, "<tool-use-id>", "</tool-use-id>"), between(s, "<task-id>", "</task-id>"), state, ms, said)
}

// load reads a transcript from byte offset from, or with tail above 0 a first time its end alone (short). start is
// where the data begins, and reset says that the file is another than the one read before.
func load(path string, from, tail int) (data []byte, start int, reset, short, ok bool) {
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.IsDir() {
		return
	}
	size := int(st.Size())
	reset = from > size
	if !reset {
		start = max(from, 0)
	}
	short = start == 0 && tail > 0 && size > tail
	if short {
		start = size - tail
	}
	data = make([]byte, min(size-start, window))
	n, err := f.ReadAt(data, int64(start))
	if err != nil && err != io.EOF {
		return
	}
	data = data[:n]
	if short { // from the middle of a line: that one is left to an earlier read
		if i := bytes.IndexByte(data, '\n'); i >= 0 {
			data, start = data[i+1:], start+i+1
		}
	}
	return data, start, reset, short, true
}

// human says whether a message is a person's own, where the transcript says who sent it.
func human(o map[string]any) bool {
	from := object(o["origin"])
	return from == nil || text(from["kind"]) == "human"
}

// typed is what a person would know of a message sent in their name: a command reads as it was typed, and
// what Claude Code wrote around one is left out.
func typed(s string) string {
	if strings.HasPrefix(s, "<command-") {
		return strings.TrimSpace(between(s, "<command-name>", "</command-name>") + " " + between(s, "<command-args>", "</command-args>"))
	}
	if strings.HasPrefix(s, "<local-command-") || strings.HasPrefix(s, "<task-notification>") {
		return ""
	}
	if strings.Contains(s, "<pasted_content ") {
		return strings.TrimSpace(pasted.ReplaceAllString(s, ""))
	}
	return s
}

// pasted is a line that Claude Code puts before and after a longer paste, as which Still sends a message.
var pasted = regexp.MustCompile(`(?m)^</?pasted_content id="[^"\n]*">\n?`)

func between(s, open, shut string) string {
	_, rest, ok := strings.Cut(s, open)
	if !ok {
		return ""
	}
	in, _, _ := strings.Cut(rest, shut)
	return strings.TrimSpace(in)
}

// cut is s, or its first n characters and a mark that there were more.
func cut(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for i := range s {
		if n == 0 {
			return s[:i] + "…"
		}
		n--
	}
	return s
}

// clean drops the bookkeeping Claude Code adds to messages, such as system reminders.
func clean(s string) string {
	const open, shut = "<system-reminder>", "</system-reminder>"
	for {
		a := strings.Index(s, open)
		if a < 0 {
			break
		}
		b := strings.Index(s[a+len(open):], shut)
		if b < 0 {
			break
		}
		s = s[:a] + s[a+len(open)+b+len(shut):]
	}
	return strings.TrimSpace(s)
}

// toolArg is the line that says what a tool was asked to do.
func toolArg(input map[string]any) string {
	for _, k := range []string{"description", "command", "file_path", "path", "pattern", "url", "query", "skill", "task_id", "prompt"} {
		if v := text(input[k]); v != "" {
			return firstLine(v)
		}
	}
	for _, q := range array(input["questions"]) { // what AskUserQuestion asks
		return cut(text(object(q)["question"]), 240)
	}
	return ""
}

// ran keeps the whole of a command that names an agent, which may start one: what the page shows of it is a line, or
// what it was said to be for.
func ran(e map[string]any, command string) {
	if strings.Contains(command, "claude") || strings.Contains(command, "codex") || strings.Contains(command, "agy") {
		e["run"] = cut(command, 12000)
	}
}

// ask adds what a call puts to its reader: questions, a plan to approve, or a list of tasks.
func ask(e map[string]any, name string, input map[string]any) {
	switch name {
	case "AskUserQuestion":
		if q := array(input["questions"]); len(q) > 0 {
			e["q"] = q
		}
	case "ExitPlanMode":
		e["plan"] = cut(text(input["plan"]), 12000)
	case "TodoWrite":
		if todos := array(input["todos"]); len(todos) > 0 {
			e["todos"] = todos
		}
	case "TaskCreate", "TaskUpdate":
		e["task"] = map[string]any{"id": text(input["taskId"]), "subject": cut(text(input["subject"]), 200), "status": text(input["status"])}
	}
}

// change is what a call that writes a file takes out of it and puts in.
func change(input map[string]any) (was, is string) {
	if _, edit := input["new_string"]; edit {
		return text(input["old_string"]), text(input["new_string"])
	}
	if edits := array(input["edits"]); len(edits) > 0 {
		var old, new []string
		for _, e := range edits {
			old, new = append(old, text(object(e)["old_string"])), append(new, text(object(e)["new_string"]))
		}
		return strings.Join(old, "\n"), strings.Join(new, "\n")
	}
	if text(input["file_path"]) != "" {
		return "", text(input["content"])
	}
	return "", ""
}

// ---------------------------------------------------------------- reading JSON that others write

func parse(raw []byte) (o map[string]any) {
	if json.Unmarshal(raw, &o) != nil {
		return nil
	}
	return o
}

func object(v any) map[string]any { o, _ := v.(map[string]any); return o }
func array(v any) []any           { a, _ := v.([]any); return a }
func text(v any) string           { s, _ := v.(string); return s }
func flag(v any) bool             { b, _ := v.(bool); return b }
