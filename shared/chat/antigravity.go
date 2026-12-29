package chat

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// agyTools are Antigravity's tools by the names Claude has for the same, which is what a reader knows.
var agyTools = map[string]string{
	"run_command": "Bash", "read_file": "Read", "view_file": "Read", "write_file": "Write", "edit_file": "Edit",
	"grep_search": "Grep", "find_by_name": "Glob", "search_web": "WebSearch", "read_url_content": "WebFetch",
	"invoke_subagent": "Agent", "ask_question": "AskUserQuestion",
}

// ReadAntigravity is Read for a conversation of Antigravity's CLI: a line a step, in the same entries. A call has
// no id there. Its results are the steps right after it, in order, so a step's number says whose result it is.
func ReadAntigravity(path string, from, tail int) map[string]any {
	data, start, reset, short, ok := load(path, from, tail)
	if !ok {
		return map[string]any{"error": "missing"}
	}
	entries := []map[string]any{}
	model, last := "", bytes.LastIndexByte(data, '\n')
	var lines [][]byte
	if last >= 0 {
		lines = bytes.Split(data[:last], []byte("\n"))
	}
	for _, line := range lines {
		o := parse(line)
		at, _ := time.Parse(time.RFC3339, text(o["created_at"]))
		entry := func(e map[string]any) {
			if !at.IsZero() {
				e["at"] = at.UnixMilli()
			}
			entries = append(entries, e)
		}
		step, _ := o["step_index"].(float64)
		content := text(o["content"])
		switch text(o["type"]) {
		case "USER_INPUT":
			t := content
			if strings.Contains(t, "<USER_REQUEST>") { // around it is what the CLI adds: the time, changed settings
				t = between(t, "<USER_REQUEST>", "</USER_REQUEST>")
			}
			for _, m := range array(o["media"]) { // as the others write down a picture
				if strings.HasPrefix(text(object(m)["mime_type"]), "image/") {
					t = "[Image] " + strings.TrimSpace(t)
				}
			}
			if t = strings.TrimSpace(t); t != "" && text(o["source"]) == "USER_EXPLICIT" {
				entry(map[string]any{"r": "u", "t": cut(t, 12000)})
			}
		case "PLANNER_RESPONSE":
			if m := text(o["model"]); m != "" {
				model = m
			}
			if t := strings.TrimSpace(content); t != "" {
				entry(map[string]any{"r": "a", "t": cut(t, 12000)})
			}
			for i, c := range array(o["tool_calls"]) {
				entry(agyCall(object(c), fmt.Sprint(int(step)+1+i)))
			}
			if text(o["status"]) == "CANCELED" {
				entry(map[string]any{"r": "mark", "t": "Interrupted"})
			}
		case "GENERIC":
			t := agyResult(content)
			code, _ := o["exit_code"].(float64)
			e := map[string]any{"r": "res", "t": cut(t, 600), "err": code != 0 || text(o["status"]) == "ERROR", "id": fmt.Sprint(int(step))}
			if a := agyAnswers(t); len(a) > 0 {
				e["answers"] = a
			}
			if strings.HasPrefix(t, "Created the following subagent") {
				e = helper(fmt.Sprint(int(step)), between(t, `"conversationId":  "`, `"`), "running", 0, "")
			}
			entry(e)
		case "SYSTEM_MESSAGE": // a subagent says so when it is done; a command is a task of the conversation's, with a / in its name
			if from := between(content, " sender=", " "); from != "" && from != "system" && !strings.Contains(from, "/") {
				entry(helper("", from, "done", 0, between(content, " content=", "</SYSTEM_MESSAGE>")))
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

// agyCall is a tool call as an entry. Each argument is JSON of its own, inside a string.
func agyCall(c map[string]any, id string) map[string]any {
	args := map[string]any{}
	for k, v := range object(c["args"]) {
		var in any
		if s, ok := v.(string); ok && json.Unmarshal([]byte(s), &in) == nil {
			v = in
		}
		args[k] = v
	}
	first := func(keys ...string) string {
		for _, k := range keys {
			if v := strings.TrimSpace(text(args[k])); v != "" {
				line, _, _ := strings.Cut(v, "\n")
				return cut(strings.TrimRight(line, "\r"), 240)
			}
		}
		return ""
	}
	name := text(c["name"])
	if known := agyTools[name]; known != "" {
		name = known
	} else if name == "" {
		name = "Tool"
	}
	e := map[string]any{"r": "tool", "n": name, "id": id,
		"a": first("CommandLine", "Path", "AbsolutePath", "Role", "Query", "query", "Pattern", "Url", "toolSummary", "Prompt")}
	switch name {
	case "Edit":
		e["was"], e["is"] = cut(text(args["Target"]), 2000), cut(text(args["Replacement"]), 2000)
	case "Write":
		e["is"] = cut(text(args["Content"]), 2000)
	case "AskUserQuestion":
		var qs []any
		for i, v := range array(args["questions"]) {
			q := object(v)
			options := []any{}
			for _, l := range array(q["options"]) {
				options = append(options, map[string]any{"label": text(l)})
			}
			qs = append(qs, map[string]any{"question": text(q["question"]), "options": options, "multiSelect": flag(q["is_multi_select"])})
			if i == 0 {
				e["a"] = cut(text(q["question"]), 240)
			}
		}
		if len(qs) > 0 {
			e["q"] = qs
		}
	}
	return e
}

// agyResult is what a tool answered, without the times it is headed with.
func agyResult(s string) string {
	for {
		line, rest, _ := strings.Cut(s, "\n")
		if !strings.HasPrefix(line, "Created At: ") && !strings.HasPrefix(line, "Completed At: ") && !strings.HasPrefix(line, "Duration: ") {
			return strings.TrimSpace(s)
		}
		s = rest
	}
}

// agyAnswers are the answers to a call's questions, by their place: "A1: red, green".
func agyAnswers(s string) map[string]any {
	out := map[string]any{}
	for line := range strings.Lines(s) {
		k, v, ok := strings.Cut(strings.TrimSpace(line), ": ")
		if n := strings.TrimPrefix(k, "A"); ok && n != k && n != "" && strings.Trim(n, "0123456789") == "" {
			out[n] = v
		}
	}
	return out
}
