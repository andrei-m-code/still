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
	"invoke_subagent": "Agent", "ask_question": "AskUserQuestion", "update_steps": "TodoWrite", "send_message": "SendMessage",
	"generate_image": "GenerateImage", "manage_task": "TaskOutput", "manage_subagents": "TaskOutput",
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
			if to, ok := strings.CutPrefix(t, `Message sent to "`); ok { // a subagent that had ended works again
				e["agent"] = map[string]any{"id": strings.TrimSuffix(to, `".`), "state": "running"}
			}
			if strings.HasPrefix(t, "Created the following subagent") {
				e = helper(fmt.Sprint(int(step)), between(t, `"conversationId":  "`, `"`), "running", 0, "")
			}
			entry(e)
		case "SYSTEM_MESSAGE": // a subagent says so when it is done; a command is a task of the conversation's, with a / in its name
			from, said := between(content, " sender=", " "), between(content, " content=", "</SYSTEM_MESSAGE>")
			if from == "" || from == "system" || strings.Contains(from, "/") {
				break
			}
			if o["step_index"] == 0.0 { // what a subagent's conversation begins with: its task
				entry(map[string]any{"r": "u", "t": cut(strings.TrimSpace(said), 12000)})
				break
			}
			entry(helper("", from, "done", 0, said))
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

// agyArg reads an argument, which is JSON of its own inside a string. A long one is cut off in the middle of that,
// and says so.
func agyArg(v any) any {
	s, ok := v.(string)
	if !ok {
		return v
	}
	var in any
	if json.Unmarshal([]byte(s), &in) == nil {
		return in
	}
	at := strings.LastIndex(s, "\n<truncated ")
	for end := at; strings.HasPrefix(s, `"`) && end > 0 && end > at-12; end-- { // less what is left of an escape
		if json.Unmarshal([]byte(s[:end]+`"`), &in) == nil {
			return text(in) + "…"
		}
	}
	return v
}

// agyCall is a tool call as an entry.
func agyCall(c map[string]any, id string) map[string]any {
	args := map[string]any{}
	for k, v := range object(c["args"]) {
		args[k] = agyArg(v)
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
	e := map[string]any{"r": "tool", "id": id, "a": first("CommandLine", "Path", "AbsolutePath", "Role", "Query", "query", "Pattern", "Url", "Message", "Prompt")}
	if known := agyTools[name]; known != "" {
		name = known
	} else if said := first("toolSummary"); said != "" { // any other says itself what it is for
		name, e["a"] = said, ""
	} else if name == "" {
		name = "Tool"
	}
	if name == "TaskOutput" && text(args["Action"]) == "kill" {
		name = "TaskStop"
	}
	e["n"] = name
	ran(e, text(args["CommandLine"]))
	switch name {
	case "Edit":
		was, is := text(args["Target"]), text(args["Replacement"])
		for i, v := range array(args["Edits"]) {
			if i > 0 {
				was, is = was+"\n", is+"\n"
			}
			was, is = was+text(object(v)["Target"]), is+text(object(v)["Replacement"])
		}
		e["was"], e["is"] = cut(was, 2000), cut(is, 2000)
	case "TodoWrite":
		var todos []any
		for _, v := range array(args["steps"]) {
			status := text(object(v)["status"])
			if status == "done" {
				status = "completed"
			}
			todos = append(todos, map[string]any{"content": cut(text(object(v)["title"]), 240), "status": status})
		}
		if len(todos) > 0 {
			e["todos"] = todos
		}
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
