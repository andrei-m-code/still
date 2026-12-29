// The words a session's program is started with, for a Still with no window (nowindow.go): there the page isn't
// there to say them. They are `launch` in ui/src/actions.ts and what that calls, said again in Go: a change to one
// goes into both. Only this computer's own sessions are started here, with the page's settings as it saved them.
package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// launching is what a session's program is started as.
type launching struct {
	argv   []string
	vars   map[string]string
	titled bool  // the agent's terminal title carries the session's name
	dark   *bool // Claude was started in a dark theme, or a light one
}

// Codex says where it is through its terminal, for the run alone.
var codexCfg = []string{
	"-c", `tui.terminal_title=["run-state","thread-id","thread-title"]`,
	"-c", "tui.notifications=true", "-c", `tui.notification_method="osc9"`, "-c", `tui.notification_condition="always"`,
}

var (
	argWord   = regexp.MustCompile(`"([^"]*)"|'([^']*)'|(\S+)`)
	efforts   = []string{"none", "low", "medium", "high", "xhigh", "max"}
	effortEnd = regexp.MustCompile(`^(.+)-(none|low|medium|high|xhigh|max)$`)
)

// splitArgs takes Extra arguments apart as the page does: words, and what stands in quotes as one.
func splitArgs(s string) []string {
	out := []string{}
	for _, m := range argWord.FindAllStringSubmatch(s, -1) {
		switch m[0] {
		case `"` + m[1] + `"`:
			out = append(out, m[1])
		case "'" + m[2] + "'":
			out = append(out, m[2])
		default:
			out = append(out, m[3])
		}
	}
	return out
}

func shq(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

func argNamed(args []string, re string) bool {
	is := regexp.MustCompile(re)
	return slices.ContainsFunc(args, is.MatchString)
}

// usageShown says whether an agent's limits show in the sidebar, which is what its status line is read for.
func usageShown(set map[string]any, who string) bool {
	hidden, _ := set["hide"].([]any)
	off := func(key string) bool { return slices.Contains(hidden, any(key)) }
	return !off("usage."+who+".session") || !off("usage."+who+".week")
}

// chosen is a session's own model or effort, or the one set for its agent in Settings. Empty leaves it to the agent.
func chosen(set, s map[string]any, what string) string {
	if v, ok := s[strings.ToLower(what)].(string); ok {
		return v
	}
	agent := "claude"
	if k := text(s["kind"]); k == "codex" || k == "agy" {
		agent = k
	}
	return text(set[agent+what])
}

// launchArgs are the model and effort as arguments. Extra arguments that name either win.
func launchArgs(set, s map[string]any, extra []string) []string {
	out := []string{}
	if m := chosen(set, s, "Model"); m != "" && !argNamed(extra, `^(-m|--model(=.*)?)$`) {
		out = append(out, "--model", m)
	}
	if e := chosen(set, s, "Effort"); e != "" && !argNamed(extra, `^--effort(=.*)?$|model_reasoning_effort`) {
		if text(s["kind"]) == "codex" {
			out = append(out, "-c", `model_reasoning_effort="`+e+`"`)
		} else {
			out = append(out, "--effort", e)
		}
	}
	return out
}

func splitModel(id string) (string, string) {
	if m := effortEnd.FindStringSubmatch(id); m != nil {
		return m[1], m[2]
	}
	return id, ""
}

// fitEffort is an effort the model takes: the one asked for, else the nearest below it, else its lowest. Unchanged
// for a model that isn't known.
func fitEffort(effort string, known []any) string {
	if effort == "" || known == nil || slices.Contains(known, any(effort)) {
		return effort
	}
	at := slices.Index(efforts, effort)
	for i := len(known) - 1; i >= 0; i-- {
		if slices.Index(efforts, text(known[i])) < at {
			return text(known[i])
		}
	}
	if len(known) > 0 {
		return text(known[0])
	}
	return ""
}

// agyArgs are the same for Antigravity, which won't start with an effort its model doesn't come in. Its models are
// as the page last listed them: asking it takes seconds.
func (h *host) agyArgs(ws, set, s map[string]any, extra []string) []string {
	has := func(name string) bool { return argNamed(extra, `^--?`+name+`(=.*)?$`) }
	effort := chosen(set, s, "Effort")
	if has("model") {
		if effort != "" && !has("effort") {
			return []string{"--effort", effort}
		}
		return []string{}
	}
	m := chosen(set, s, "Model")
	base, baked := splitModel(m)
	on := base
	if m == "" {
		own, _ := h.agyDefaults().(map[string]any)
		on, _ = splitModel(text(own["model"]))
	}
	var known []any
	if list, _ := obj(ws["agyModels"])["list"].([]any); on != "" {
		for _, x := range list {
			if text(obj(x)["id"]) == on {
				known, _ = obj(x)["efforts"].([]any)
			}
		}
	}
	e := ""
	if !has("effort") {
		if effort == "" {
			effort = baked
		}
		e = fitEffort(effort, known)
	}
	out := []string{}
	if m != "" {
		if e != "" || has("effort") {
			out = append(out, "--model", base)
		} else {
			out = append(out, "--model", m)
		}
	}
	if e != "" {
		out = append(out, "--effort", e)
	}
	return out
}

func obj(v any) map[string]any { m, _ := v.(map[string]any); return m }

// statusLine is the status line a person gave an agent themselves, which Still's runs under its own.
type statusLine struct {
	command string
	padding any
	look    map[string]any
}

// ownStatusLine is the one Claude would use in a folder: local project, then project, then user settings.
func (h *host) ownStatusLine(cwd string) *statusLine {
	for _, f := range []string{filepath.Join(cwd, ".claude", "settings.local.json"), filepath.Join(cwd, ".claude", "settings.json"), filepath.Join(h.home, ".claude", "settings.json")} {
		sl := obj(readJSON(f)["statusLine"])
		if cmd := text(sl["command"]); text(sl["type"]) == "command" && strings.TrimSpace(cmd) != "" {
			out := &statusLine{command: cmd}
			if _, ok := number(sl["padding"]); ok {
				out.padding = sl["padding"]
			}
			return out
		}
	}
	return nil
}

// agyStatusLine is the one a person gave Antigravity, if it is on.
func (h *host) agyStatusLine() *statusLine {
	sl := obj(readJSON(filepath.Join(h.agyHome(), "settings.json"))["statusLine"])
	cmd := text(sl["command"])
	if strings.TrimSpace(cmd) == "" || !flag(sl["enabled"], true) {
		return nil
	}
	look := map[string]any{}
	for k, v := range sl {
		if k != "command" && k != "type" && k != "enabled" {
			look[k] = v
		}
	}
	return &statusLine{command: cmd, look: look}
}

// claudeHooks has Claude tell Still's worker what it does, for the run alone.
func claudeHooks(worker string) map[string]any {
	on := func(matcher string) []any {
		h := map[string]any{"hooks": []any{map[string]any{"type": "command", "command": shq(worker) + " hook", "timeout": 5}}}
		if matcher != "" {
			h["matcher"] = matcher
		}
		return []any{h}
	}
	out := map[string]any{"PreToolUse": on("AskUserQuestion|ExitPlanMode|Agent|Task")}
	for _, name := range []string{"SessionStart", "UserPromptSubmit", "Notification", "Stop", "SessionEnd", "SubagentStart", "SubagentStop", "PostToolUse"} {
		out[name] = on("")
	}
	return out
}

// claudeLook is Claude's own theme, light or dark as the session's terminal is. No window says which that is, so
// it is as the session's last run had it, else as the page last saw the system.
func (h *host) claudeLook(ws, set, s map[string]any) (theme string, dark *bool) {
	own, _ := h.claudeTheme().(string)
	if !flag(set["claudeTheme"], true) {
		if own != "" {
			is := strings.HasPrefix(own, "dark")
			dark = &is
		}
		return "", dark
	}
	is := flag(ws["dark"], true)
	for _, r := range runsOf(s) {
		if d, ok := r["dark"].(bool); ok {
			is = d
		}
	}
	variant := ""
	for _, end := range []string{"-daltonized", "-ansi"} {
		if strings.HasSuffix(own, end) {
			variant = end
		}
	}
	id := text(s["theme"])
	if id == "" {
		id = text(set["theme"])
	}
	if id != "" && id != "system" && variant == "" { // a color theme: Claude's ANSI theme draws with its palette
		variant = "-ansi"
	}
	theme = map[bool]string{true: "dark", false: "light"}[is] + variant
	return theme, &is
}

func runsOf(s map[string]any) []map[string]any {
	list, _ := s["runs"].([]any)
	out := make([]map[string]any, 0, len(list))
	for _, r := range list {
		if m := obj(r); m != nil {
			out = append(out, m)
		}
	}
	return out
}

func orName(path, name string) string {
	if path == "" {
		return name
	}
	return path
}

// agentAt is where an agent's program is, as a session would find it, else its name. A test puts its own there.
var agentAt = func(h *host, name string) string { return orName(h.env.Which(name), name) }

// launchOf is how a session starts: new, resumed into its conversation (with something to say, perhaps) or attached
// to Claude's background session. A new Claude conversation has its id by now.
func (h *host) launchOf(ws, s map[string]any, mode, say string) launching {
	set := obj(ws["settings"])
	if set == nil {
		set = map[string]any{}
	}
	kind, id, cwd, worker := text(s["kind"]), text(s["claudeId"]), native(text(s["cwd"])), h.runs.Worker()
	l := launching{vars: map[string]string{}}
	resumed := mode == "resume" && id != ""
	switch kind {
	case "shell":
		l.argv = []string{h.shell, "-l"}
	case "process":
		l.argv = []string{h.shell, "-c", orName(text(s["command"]), "true")}
	case "codex":
		l.argv = []string{agentAt(h, "codex")}
		if resumed {
			l.argv = append(l.argv, "resume", id)
		}
		extra := splitArgs(text(set["codexArgs"]))
		l.argv = slices.Concat(l.argv, codexCfg, launchArgs(set, s, extra), extra)
		l.titled = true
	case "agy":
		own := h.agyStatusLine()
		line := map[string]any{"type": "command", "command": shq(worker) + " statusline", "stack_with_default": true}
		if own != nil { // the person's own command travels as a variable
			line = map[string]any{"type": "command", "command": shq(worker) + " statusline --env"}
			for k, v := range own.look {
				line[k] = v
			}
			l.vars["STILL_STATUSLINE"] = own.command
		}
		l.vars["AGY_CLI_OSC7501"] = "on"
		cfg, _ := json.Marshal(map[string]any{"statusLine": line})
		l.argv = []string{agentAt(h, "agy")}
		if resumed {
			l.argv = append(l.argv, "--conversation", id)
		}
		extra := splitArgs(text(set["agyArgs"]))
		l.argv = slices.Concat(l.argv, []string{"--settings", string(cfg)}, h.agyArgs(ws, set, s, extra), extra)
		l.titled = true
	default:
		claude := agentAt(h, "claude")
		if bg := text(s["bg"]); mode == "bg" && bg != "" {
			l.argv = []string{claude, "attach", bg}
			break
		}
		cfg := map[string]any{}
		theme, dark := h.claudeLook(ws, set, s)
		if l.dark = dark; theme != "" {
			cfg["theme"] = theme
		}
		if flag(set["claudeHooks"], true) {
			cfg["hooks"] = claudeHooks(worker)
		}
		if usageShown(set, "claude") { // its status line carries the account's limits; the person's own runs under it
			line := map[string]any{"type": "command", "command": shq(worker) + " statusline"}
			if own := h.ownStatusLine(cwd); own != nil {
				line["command"] = shq(worker) + " statusline " + shq(own.command)
				if own.padding != nil {
					line["padding"] = own.padding
				}
			}
			cfg["statusLine"] = line
		}
		settings := []string{}
		if len(cfg) > 0 {
			raw, _ := json.Marshal(cfg)
			settings = []string{"--settings", string(raw)}
		}
		args := splitArgs(text(set["claudeArgs"]))
		extra := slices.Concat(launchArgs(set, s, args), args)
		name := []string{"--name", text(s["name"])}
		if argNamed(extra, `^(-n|--name(=.*)?)$`) {
			name = nil
		}
		how := "--session-id"
		if resumed {
			how = "--resume"
		}
		l.argv = slices.Concat([]string{claude, how, id}, name, settings, extra)
		l.titled = len(name) > 0
	}
	if say != "" && resumed && mode != "bg" { // the agent takes it as its next prompt
		l.argv = append(l.argv, map[bool]string{true: "--prompt-interactive", false: "--"}[kind == "agy"], say)
	}
	return l
}

// hasConversation says whether an agent has the session's conversation saved here to go back into.
func (h *host) hasConversation(s map[string]any) bool {
	id := text(s["claudeId"])
	switch text(s["kind"]) {
	case "codex":
		return h.codexSession(id) != nil
	case "agy":
		raw, _ := json.Marshal(map[string]string{"id": id})
		return h.agySession(raw) != nil
	}
	return h.transcript(id) != nil
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}
