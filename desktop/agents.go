// What the page asks about the agents themselves: usage limits, Codex's models and threads, their defaults,
// background agents and their conversations, and listening ports. As native/System.swift answers on the Mac.
package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	asker "github.com/andrei-m-code/still/shared/ask"
	"github.com/andrei-m-code/still/shared/chat"
	"github.com/andrei-m-code/still/shared/proc"
	"github.com/andrei-m-code/still/shared/runs"
	"github.com/andrei-m-code/still/shared/slash"
)

// agentCall answers such a request. ok is false for any other.
func (h *host) agentCall(m string, raw json.RawMessage) (result any, ok bool, err error) {
	switch m {
	case "claude.usage":
		return h.claudeUsage(), true, nil
	case "claude.usage.refresh":
		return h.claudeUsageFetch(), true, nil
	case "claude.agents":
		return h.claudeAgents(), true, nil
	case "claude.chat":
		a := arg[struct {
			Path string
			From int
		}](raw)
		return chat.Read(native(a.Path), a.From, 0), true, nil
	case "session.chat": // of a session here; one on a server is asked of that server
		a := arg[struct {
			Kind, ID   string
			From, Tail int
		}](raw)
		return h.conversation(a.Kind, a.ID, a.From, min(a.Tail, 8<<20)), true, nil
	case "agent.defaults":
		switch arg[pathArg](raw).Kind {
		case "codex":
			return h.codexDefaults(), true, nil
		case "agy":
			return h.agyDefaults(), true, nil
		}
		return h.claudeDefaults(), true, nil
	case "codex.usage":
		return h.codexUsage(), true, nil
	case "codex.usage.history":
		return h.codexHistory(), true, nil
	case "codex.account":
		return h.codexAccount(), true, nil
	case "codex.models":
		return asker.Models(h.codexHome()), true, nil
	case "codex.session":
		return h.codexSession(arg[struct{ ID string }](raw).ID), true, nil
	case "agy.usage":
		return h.agyUsage(), true, nil
	case "agy.models":
		return h.agyModels(), true, nil
	case "agent.commands": // of a session here, as above
		a := arg[struct{ Kind, Cwd string }](raw)
		return slash.Asker{Dir: native(a.Cwd), Home: h.home, Env: h.env.For(false, nil), Version: version, Which: h.program}.List(a.Kind), true, nil
	case "ai.ask": // Spotlight's question, to an agent here
		text, err := asker.Asker{Dir: filepath.Join(h.data, "ask"), Env: h.env.For(false, nil), Which: h.program}.Ask(arg[asker.Question](raw))
		return map[string]string{"text": text}, true, err
	case "ai.stop":
		asker.Stop(arg[struct{ ID string }](raw).ID)
		return true, true, nil
	case "agy.session":
		return h.agySession(arg[struct{ ID string }](raw).ID), true, nil
	case "shells.busy":
		return shellsBusy(arg[struct {
			PIDs map[string]int `json:"pids"`
		}](raw).PIDs), true, nil
	case "procs.below":
		return procsBelow(arg[struct {
			PIDs map[string]int `json:"pids"`
		}](raw).PIDs), true, nil
	case "procs.talk": // what can be read of an agent that one of them started
		a := arg[struct {
			Kind string
			PIDs []int `json:"pids"`
		}](raw)
		t := chat.Homes{Claude: filepath.Join(h.home, ".claude"), Codex: h.codexHome(), Antigravity: filepath.Join(h.home, ".gemini", "antigravity-cli")}.Whose(a.Kind, a.PIDs)
		t.Out = web(t.Out)
		return t, true, nil
	case "ports":
		a := arg[struct {
			PIDs     map[string]int `json:"pids"`
			SkipRoot []string
		}](raw)
		return scanPorts(a.PIDs, a.SkipRoot), true, nil
	}
	return nil, false, nil
}

// program is the command that runs an agent, or nothing when it isn't there.
func (h *host) program(name string) []string {
	if p := h.env.Which(name); p != "" {
		if cmd, err := runs.Launch(p); err == nil {
			return cmd
		}
	}
	return nil
}

// agent runs an agent's command and waits for what it prints.
func (h *host) agent(cmd []string, dir string, timeout time.Duration, args ...string) proc.Output {
	return proc.Run(cmd[0], append(cmd[1:len(cmd):len(cmd)], args...), proc.Options{Dir: dir, Env: h.env.For(false, nil), Timeout: timeout})
}

// getenv is a variable as a session would have it.
func (h *host) getenv(name string) string {
	for _, kv := range h.env.For(false, nil) {
		if k, v, ok := strings.Cut(kv, "="); ok && (k == name || runtime.GOOS == "windows" && strings.EqualFold(k, name)) {
			return v
		}
	}
	return ""
}

// ---------------------------------------------------------------- reading JSON that others write

func readJSON(path string) map[string]any {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	return parse(raw)
}

func parse(raw []byte) (o map[string]any) {
	if json.Unmarshal(raw, &o) != nil {
		return nil
	}
	return o
}

func object(v any) map[string]any { o, _ := v.(map[string]any); return o }
func array(v any) []any           { a, _ := v.([]any); return a }

// objects are the objects of a list.
func objects(v any) (out []map[string]any) {
	for _, x := range array(v) {
		if o := object(x); o != nil {
			out = append(out, o)
		}
	}
	return out
}

func text(v any) string { s, _ := v.(string); return s }

// number is a number however it was read, or set here since: a workspace that is written back keeps its own as they
// were written.
func number(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case json.Number:
		f, err := n.Float64()
		return f, err == nil
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	}
	return 0, false
}

// flag is a yes or no, or def where it isn't said.
func flag(v any, def bool) bool {
	if b, ok := v.(bool); ok {
		return b
	}
	return def
}

// millis reads an ISO 8601 time as the page counts it.
func millis(v any) (float64, bool) {
	t, err := time.Parse(time.RFC3339, text(v))
	if err != nil {
		return 0, false
	}
	return float64(t.UnixMicro()) / 1000, true
}
