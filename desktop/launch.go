// The words a session's program is started with, for a Still with no window (nowindow.go): there the page isn't
// there to say them. They are `launch` in ui/src/actions.ts and what that calls, said again in Go: a change to one
// goes into both. Only this computer's own sessions are started here, with the page's settings as it saved them.
package main

import (
	"cmp"
	"encoding/json"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/andrei-m-code/still/shared/runs"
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
	// Codex is to ask before it leaves its sandbox (`askArgs` in the page).
	codexAsk  = []string{"-c", `approval_policy="on-request"`, "-c", `approvals_reviewer="user"`}
	argWord   = regexp.MustCompile(`"([^"]*)"|'([^']*)'|(\S+)`)
	efforts   = []string{"none", "low", "medium", "high", "xhigh", "max"}
	effortEnd = regexp.MustCompile(`^(.+)-(none|low|medium|high|xhigh|max)$`)
	pickerEnd = regexp.MustCompile(`\s*\([^()]*\)$`) // the effort in "Gemini Neon (High)"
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
	off := func(key string) bool { return slices.Contains(array(set["hide"]), any(key)) }
	return !off("usage."+who+".session") || !off("usage."+who+".week")
}

// callerOf is the worker as an agent is told to call it (`caller` in the page).
func callerOf(worker string) string {
	if regexp.MustCompile(`^[\w@%+=:,./-]+$`).MatchString(worker) {
		return worker
	}
	return `"` + worker + `"`
}

// The tools by which an agent has Still start others (crewArgs in the page) aren't given to it here: nobody would answer.

// asksStill says whether a session's agent may ask Still for a secret or to run a connector: it builds one, or uses them.
func asksStill(ws, s map[string]any) bool {
	return usesConnectors(ws, s) || slices.ContainsFunc(objects(ws["projects"]), func(p map[string]any) bool { return p["id"] == s["project"] && object(p["connector"]) != nil })
}

// usesConnectors says whether a session is one of those that use connectors, to which the connectors' folders are closed.
func usesConnectors(ws, s map[string]any) bool {
	return slices.ContainsFunc(objects(ws["projects"]), func(p map[string]any) bool { return p["id"] == s["project"] && flag(p["chats"], false) })
}

// chatRules are Claude's permissions in such a session, and chatProfile Codex's (`setConnectorRules` and `chatProfile` in
// the page). With no window nobody answers what a connector is asked for, so Codex isn't given the way to ask.
func (h *host) chatRules(worker string) map[string]any {
	at := "//" + strings.TrimPrefix(web(h.folder("connectors")), "/")
	return map[string]any{"allow": []any{"Bash(" + callerOf(worker) + " use:*)", "Read(./guides/**)"},
		"deny": []any{"Read(" + at + "/**)", "Edit(" + at + "/**)", "Edit(./CLAUDE.md)", "Edit(./AGENTS.md)", "Edit(./guides/**)"}}
}

func (h *host) chatProfile() string {
	at, _ := json.Marshal(h.folder("connectors"))
	return `{extends=":workspace",filesystem={` + string(at) + `="deny",":workspace_roots"={"."="write","CLAUDE.md"="read","AGENTS.md"="read","guides"="read"}},network={enabled=false}}`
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
	if m == "" { // the effort has to fit the model it will take by itself
		on, _ = splitModel(h.agyOwn(ws))
	}
	var known []any
	for _, x := range objects(object(ws["agyModels"])["list"]) {
		if on != "" && text(x["id"]) == on {
			known = array(x["efforts"])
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

// agyOwn is the model Antigravity takes when it is given none (`agyOwn` in the page). It saves its choice as its
// picker shows it, "Gemini Neon (High)", which the page's list of its models gives an id; with none saved, it is
// what the page last saw it run on.
func (h *host) agyOwn(ws map[string]any) string {
	saved := text(object(h.agyDefaults())["model"])
	name := pickerEnd.ReplaceAllString(saved, "")
	if name == "" {
		return text(object(ws["agyOwn"])["model"])
	}
	list := objects(object(ws["agyModels"])["list"])
	for _, m := range list { // all of it is a model's name, or its id
		if text(m["name"]) == saved || text(m["id"]) == saved {
			return text(m["id"])
		}
	}
	for _, m := range list {
		if text(m["name"]) == name {
			return text(m["id"])
		}
	}
	return saved
}

// statusLine is the status line a person gave an agent themselves, which Still's runs under its own.
type statusLine struct {
	command string
	padding any
	look    map[string]any
}

// ownStatusLine is the one Claude would use in a folder: local project, then project, then user settings.
func (h *host) ownStatusLine(cwd string) *statusLine {
	for _, f := range []string{filepath.Join(cwd, ".claude", "settings.local.json"), filepath.Join(cwd, ".claude", "settings.json"), filepath.Join(h.home, ".claude", "settings.json")} {
		sl := object(readJSON(f)["statusLine"])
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
	sl := object(readJSON(filepath.Join(h.agyHome(), "settings.json"))["statusLine"])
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

// claudeLook is Claude's own theme made light or dark as the session's terminal is, keeping the variant its person
// picked (`claudeTheme` in the page). No window says how a color theme looks or what the system shows now: a color
// theme is as the page last started the session in it, and "as the system" as the page last saw the system.
func claudeLook(ws, set, s map[string]any, own string) string {
	id := cmp.Or(text(s["theme"]), text(set["theme"]))
	dark, colors := flag(ws["dark"], true), false
	switch id {
	case "light":
		dark = false
	case "dark":
		dark = true
	case "", "system":
	default:
		colors = true
		for _, r := range objects(s["runs"]) {
			if was, ok := r["dark"].(bool); ok {
				dark = was
			}
		}
	}
	variant := ""
	for _, end := range []string{"-daltonized", "-ansi"} {
		if strings.HasSuffix(own, end) {
			variant = end
		}
	}
	if colors && variant == "" { // Claude's ANSI theme draws with the terminal's palette, so it matches
		variant = "-ansi"
	}
	return map[bool]string{true: "dark", false: "light"}[dark] + variant
}

// agentAt is where an agent's program is, as a session would find it, else its name. A test puts its own there.
var agentAt = func(h *host, name string) string { return cmp.Or(h.env.Which(name), name) }

// launchOf is how a session starts: new, resumed into its conversation (with something to say, perhaps) or attached
// to Claude's background session. A new Claude conversation has its id by now.
func (h *host) launchOf(ws, s map[string]any, mode, say string) launching {
	set := object(ws["settings"])
	kind, id, cwd, worker := text(s["kind"]), text(s["claudeId"]), native(text(s["cwd"])), h.runs.Worker()
	l := launching{vars: map[string]string{}}
	resumed := mode == "resume" && id != ""
	switch kind {
	case "shell":
		l.argv = []string{h.shell, "-l"}
	case "process":
		l.argv = []string{h.shell, "-c", cmp.Or(text(s["command"]), "true")}
	case "codex":
		l.argv = []string{agentAt(h, "codex")}
		if resumed {
			l.argv = append(l.argv, "resume", id)
		}
		extra := splitArgs(text(set["codexArgs"]))
		ask := codexAsk
		if !runs.CodexOpen(h.codexHome()) || argNamed(extra, `^(-[asp]|--(ask-for-approval|sandbox|profile|permission-profile|full-auto|yolo|dangerously-[\w-]+)(=.*)?)$|approval_policy|approvals_reviewer|sandbox_mode|default_permissions`) {
			ask = nil
		}
		if usesConnectors(ws, s) { // it keeps to its limits, whatever Extra arguments say
			l.argv = slices.Concat(l.argv, codexCfg, codexAsk, []string{"-c", "permissions.still=" + h.chatProfile(), "-c", `default_permissions="still"`}, launchArgs(set, s, nil))
		} else {
			l.argv = slices.Concat(l.argv, codexCfg, ask, launchArgs(set, s, extra), extra)
		}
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
		theme, _ := h.claudeTheme().(string) // its person's own, which stays where Still isn't to change it
		if flag(set["claudeTheme"], true) {
			theme = claudeLook(ws, set, s, theme)
			cfg["theme"] = theme
		}
		if theme != "" {
			dark := strings.HasPrefix(theme, "dark")
			l.dark = &dark
		}
		if flag(set["claudeHooks"], true) {
			cfg["hooks"] = claudeHooks(worker)
		}
		if usesConnectors(ws, s) {
			cfg["permissions"] = h.chatRules(worker)
		} else if asksStill(ws, s) {
			cfg["permissions"] = map[string]any{"allow": []any{"Bash(" + callerOf(worker) + " secret:*)"}, "deny": []any{"Read(./secrets.env)", "Read(./accounts/**)"}}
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
		if usesConnectors(ws, s) { // it keeps to its limits, whatever Extra arguments say
			args = nil
		}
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
	if say != "" && resumed { // the agent takes it as its next prompt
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
		return h.agySession(id) != nil
	}
	return h.transcript(id) != nil
}
