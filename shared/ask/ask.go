// Package ask puts one question to an agent on this computer and gives its answer: what Spotlight runs on
// (ui/src/ask.ts). The agent has nothing to work with but the words: no tools, no files, none of the person's hooks or
// servers, in a folder that is empty. native/Ask.swift does the same on the Mac: a change to one goes into both.
package ask

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/andrei-m-code/still/shared/proc"
)

// Question is what is asked. `System` says how to answer, and comes before what is asked. `ID` is what Stop knows it by.
type Question struct {
	ID, Kind, Model, Effort, System, Prompt string
}

// Asker is where, and with what, an agent is asked.
type Asker struct {
	Dir   string // an empty folder, made when it isn't there
	Env   []string
	Which func(name string) []string // how a program is started, or nil when it isn't installed
}

// Most is the longest question there is, and Limit how long an agent has for it.
const (
	Most  = 512 << 10
	Limit = 90 * time.Second
)

var running sync.Map // what ends each question that is being answered, by its id

// Stop ends the agent that is at a question. An id nobody asked with is none.
func Stop(id string) {
	if end, ok := running.Load(id); ok {
		end.(context.CancelFunc)()
	}
}

// StopAll ends all of them, as whoever asked goes.
func StopAll() {
	running.Range(func(id, _ any) bool { Stop(id.(string)); return true })
}

var names = map[string]string{"claude": "Claude", "codex": "Codex"}

// Ask is the agent's answer, or why there is none, in English.
func (a Asker) Ask(q Question) (string, error) {
	name := names[q.Kind]
	if name == "" || len(q.System)+len(q.Prompt) > Most || strings.HasPrefix(q.Model, "-") || strings.HasPrefix(q.Effort, "-") {
		return "", errors.New("Bad request")
	}
	cmd := a.Which(q.Kind)
	if cmd == nil {
		return "", errors.New(name + " isn’t installed on that computer.")
	}
	if err := os.MkdirAll(a.Dir, 0o700); err != nil {
		return "", err
	}
	ctx, end := context.WithCancel(context.Background())
	defer end()
	if q.ID != "" {
		running.Store(q.ID, end)
		defer running.Delete(q.ID)
	}
	args, input, env := command(q)
	out := proc.Run(cmd[0], append(slices.Clone(cmd[1:]), args...), proc.Options{Ctx: ctx, Dir: a.Dir, Env: append(slices.Clone(a.Env), env...), Input: input, Timeout: Limit, MaxOut: 8 << 20})
	text, why := Answer(q.Kind, out.Out)
	switch {
	case ctx.Err() != nil:
		why = "Stopped."
	case text != "":
		return text, nil
	case why != "":
	case out.Err == "Timed out.":
		why = name + " didn’t answer in time."
	default:
		if why = strings.TrimSpace(out.Err); why == "" {
			why = name + " gave no answer."
		}
	}
	if r := []rune(why); len(r) > 400 {
		why = string(r[:400]) + "…"
	}
	return "", errors.New(why)
}

// command is how each agent is started for it, and what it reads.
func command(q Question) (args []string, input []byte, env []string) {
	if q.Kind == "claude" {
		// The person's own settings stay, since they may say how Claude signs in, but for what would run by them.
		args = []string{"-p", "--output-format", "json", "--tools", "", "--no-session-persistence", "--setting-sources", "user", "--settings", `{"disableAllHooks":true}`,
			"--strict-mcp-config", "--mcp-config", `{"mcpServers":{}}`, "--disable-slash-commands", "--system-prompt", q.System}
		if q.Model != "" {
			args = append(args, "--model", q.Model)
		}
		if q.Effort != "" {
			args = append(args, "--effort", q.Effort)
		}
		return args, []byte(q.Prompt), []string{"CLAUDE_CODE_DISABLE_CLAUDE_MDS=1", "CLAUDE_CODE_DISABLE_AUTO_MEMORY=1"}
	}
	args = []string{"exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "-s", "read-only", "-c", `approval_policy="never"`, "-c", `web_search="disabled"`}
	for _, f := range []string{"shell_tool", "unified_exec", "apps", "plugins", "multi_agent", "image_generation", "goals", "hooks", "browser_use", "computer_use", "view_image"} {
		args = append(args, "-c", "features."+f+"=false")
	}
	if q.Model != "" {
		args = append(args, "-m", q.Model)
	}
	if q.Effort != "" {
		args = append(args, "-c", `model_reasoning_effort="`+strings.ReplaceAll(q.Effort, `"`, "")+`"`)
	}
	return append(args, "-"), []byte(q.System + "\n\n" + q.Prompt), nil
}

// Answer reads an agent's answer off what it printed, or what it says went wrong. What Codex says on the way is no
// answer: only a turn that it completed has one.
func Answer(kind string, out []byte) (text, why string) {
	done := kind != "codex"
	for l := range bytes.Lines(out) {
		var o struct {
			Type    string
			IsError bool `json:"is_error"`
			Result  json.RawMessage
			Message json.RawMessage
			Error   struct{ Message string }
			Item    struct{ Type, Text string }
		}
		if json.Unmarshal(l, &o) != nil {
			continue
		}
		switch kind {
		case "claude":
			var s string
			if o.Type != "result" || json.Unmarshal(o.Result, &s) != nil {
				continue
			}
			if o.IsError {
				why = s
			} else {
				text = s
			}
		case "codex":
			switch o.Type {
			case "item.completed":
				if o.Item.Type == "agent_message" {
					text = o.Item.Text // the last is the answer
				}
			case "error":
				json.Unmarshal(o.Message, &why)
			case "turn.completed":
				done = true
			case "turn.failed":
				why = o.Error.Message
			}
		}
	}
	if !done {
		text = ""
	}
	return strings.TrimSpace(text), strings.TrimSpace(why)
}

// Models is the list Codex keeps for its own picker, in its folder `home`: Codex.models in native/System.swift.
func Models(home string) []Model {
	var cache struct {
		Models []struct {
			Slug, Visibility string
			Name             string                    `json:"display_name"`
			Effort           string                    `json:"default_reasoning_level"`
			Levels           []struct{ Effort string } `json:"supported_reasoning_levels"`
		}
	}
	raw, _ := os.ReadFile(filepath.Join(home, "models_cache.json"))
	json.Unmarshal(raw, &cache)
	out := []Model{}
	for _, m := range cache.Models {
		if m.Slug == "" || m.Visibility != "list" {
			continue
		}
		efforts := []string{}
		for _, l := range m.Levels {
			if l.Effort != "" {
				efforts = append(efforts, l.Effort)
			}
		}
		out = append(out, Model{ID: m.Slug, Name: cmp.Or(m.Name, m.Slug), Efforts: efforts, Effort: m.Effort})
	}
	return out
}

// Model is one of them, with the efforts it takes and the one it takes unasked.
type Model struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Efforts []string `json:"efforts"`
	Effort  string   `json:"effort"`
}
