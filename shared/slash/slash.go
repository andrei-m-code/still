// Package slash asks an agent on this computer which commands a person can write to it: the ones it answers for, and
// the skills and commands of the project and the person. Nothing here runs a model or leaves a conversation behind.
// native/Slash.swift does the same on the Mac: a change to one goes into both.
package slash

import (
	"bufio"
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/andrei-m-code/still/shared/proc"
)

// Command is one that can be written.
type Command struct {
	Name  string `json:"name"` // with the mark it starts with: /compact, or $pdf in Codex
	About string `json:"about,omitempty"`
	Hint  string `json:"hint,omitempty"` // what it takes, as the agent words it
}

// Asker is where, and with what, an agent is asked.
type Asker struct {
	Dir     string // the session's folder, whose commands count
	Home    string
	Env     []string
	Version string                     // Still's
	Which   func(name string) []string // how a program is started, or nil when it isn't installed
}

// List is what an agent answers, empty when it isn't there or doesn't say. Its built-in commands are in it only as far
// as it tells: the page knows the rest (ui/src/slash.ts).
func (a Asker) List(kind string) []Command {
	list := []Command{}
	add := func(name, about, hint string) {
		if name = strings.TrimSpace(name); len(name) > 1 && len(name) < 100 && !strings.ContainsAny(name, " \t\r\n") {
			list = append(list, Command{name, line(about, 240), line(hint, 100)})
		}
	}
	switch kind {
	case "claude":
		a.claude(add)
	case "codex":
		a.codex(add)
	case "agy":
		a.antigravity(add)
	}
	return list
}

// claude is asked as a program that is about to talk to it would, with the person's hooks and servers left out.
func (a Asker) claude(add func(name, about, hint string)) {
	cmd := a.Which("claude")
	if cmd == nil {
		return
	}
	args := append(slices.Clone(cmd[1:]), "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
		"--settings", `{"disableAllHooks":true}`, "--strict-mcp-config", "--mcp-config", `{"mcpServers":{}}`)
	out := proc.Run(cmd[0], args, proc.Options{Dir: a.Dir, Env: a.Env, Timeout: 20 * time.Second,
		Input: []byte(`{"type":"control_request","request_id":"1","request":{"subtype":"initialize"}}` + "\n")}).Out
	for l := range bytes.Lines(out) {
		var o struct {
			Type     string
			Response struct {
				Response struct {
					Commands []struct{ Name, Description, MenuDescription, DescriptionEnding, ArgumentHint string }
				}
			}
		}
		if json.Unmarshal(l, &o) != nil || o.Type != "control_response" {
			continue
		}
		for _, c := range o.Response.Response.Commands {
			about := c.MenuDescription
			if about == "" {
				about = strings.TrimSuffix(c.Description, c.DescriptionEnding)
			}
			// Its own machinery, and names it keeps only to say that they are gone.
			if strings.HasPrefix(c.Name, "_") || strings.HasPrefix(about, "(removed)") || strings.HasPrefix(about, "Renamed to") {
				continue
			}
			add("/"+c.Name, about, c.ArgumentHint)
		}
		return
	}
}

// codex names its skills, which are written with a dollar sign.
func (a Asker) codex(add func(name, about, hint string)) {
	cmd := a.Which("codex")
	if cmd == nil {
		return
	}
	raw, _ := json.Marshal(AskCodex(cmd, a.Dir, a.Env, a.Version, "skills/list", map[string]any{"cwds": []string{a.Dir}}))
	var r struct {
		Data []struct {
			Skills []struct {
				Name, Description, ShortDescription string
				Enabled                             bool
				Interface                           struct{ ShortDescription string }
			}
		}
	}
	json.Unmarshal(raw, &r)
	for _, d := range r.Data {
		for _, s := range d.Skills {
			if s.Enabled {
				add("$"+s.Name, first(s.Interface.ShortDescription, s.ShortDescription, s.Description), "")
			}
		}
	}
}

// AskCodex asks Codex's app server one thing and closes it. Nil when it doesn't answer.
func AskCodex(cmd []string, dir string, env []string, version, method string, params any) map[string]any {
	c := exec.Command(cmd[0], append(slices.Clone(cmd[1:]), "app-server")...)
	proc.NoWindow(c)
	c.Dir, c.Env = dir, env
	c.WaitDelay = 2 * time.Second
	in, err := c.StdinPipe()
	if err != nil {
		return nil
	}
	out, err := c.StdoutPipe()
	if err != nil || c.Start() != nil {
		return nil
	}
	send := func(v any) {
		b, _ := json.Marshal(v)
		in.Write(append(b, '\n')) // it may be gone by the time we write
	}
	answer := make(chan map[string]any, 1)
	go func() {
		var result map[string]any
		defer func() { answer <- result }()
		send(map[string]any{"id": 0, "method": "initialize", "params": map[string]any{"clientInfo": map[string]any{"name": "still", "title": "Still", "version": version}}})
		lines := bufio.NewScanner(out)
		lines.Buffer(nil, 8<<20)
		for lines.Scan() {
			var o struct {
				ID     *float64
				Result map[string]any
			}
			if json.Unmarshal(lines.Bytes(), &o) != nil || o.ID == nil {
				continue
			}
			if *o.ID == 1 {
				result = o.Result
				return
			}
			send(map[string]any{"method": "initialized"})
			ask := map[string]any{"id": 1, "method": method}
			if params != nil {
				ask["params"] = params
			}
			send(ask)
		}
	}()
	var r map[string]any
	select {
	case r = <-answer:
	case <-time.After(20 * time.Second):
	}
	// Closing its input ends it. It gets a moment before it is stopped.
	in.Close()
	ended := make(chan struct{})
	go func() { c.Wait(); close(ended) }()
	select {
	case <-ended:
	case <-time.After(time.Second):
		c.Process.Kill()
		<-ended
	}
	return r
}

// antigravity tells only a client that opens a conversation, which would stay in its list, so its skills are read where
// it looks for them: from the folder up to the repository's, then in the person's own.
func (a Asker) antigravity(add func(name, about, hint string)) {
	dirs := []string{}
	for d, n := a.Dir, 0; filepath.IsAbs(d) && n < 20; n++ {
		dirs = append(dirs, filepath.Join(d, ".agents", "skills"), filepath.Join(d, ".agent", "skills"))
		_, err := os.Stat(filepath.Join(d, ".git"))
		up := filepath.Dir(d)
		if err == nil || up == d {
			break
		}
		d = up
	}
	seen := map[string]bool{}
	for _, dir := range append(dirs, filepath.Join(a.Home, ".gemini", "config", "skills")) {
		found, _ := os.ReadDir(dir)
		for _, e := range found {
			if text, ok := head(filepath.Join(dir, e.Name(), "SKILL.md")); ok && !seen[e.Name()] {
				seen[e.Name()] = true
				add("/"+e.Name(), described(text), "")
			}
		}
	}
}

// head is the start of a plain file, where a skill says what it is.
func head(path string) (string, bool) {
	if st, err := os.Stat(path); err != nil || !st.Mode().IsRegular() {
		return "", false
	}
	f, err := os.Open(path)
	if err != nil {
		return "", false
	}
	defer f.Close()
	b := make([]byte, 8<<10)
	n, _ := f.Read(b)
	return string(b[:n]), true
}

// described is the description in a skill's front matter: on its line, or on the indented ones under it.
func described(text string) string {
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	if lines[0] != "---" {
		return ""
	}
	words, on := []string{}, false
	for _, l := range lines[1:] {
		if on && (strings.HasPrefix(l, " ") || strings.HasPrefix(l, "\t")) {
			words = append(words, strings.TrimSpace(l))
			continue
		}
		if on || l == "---" {
			break
		}
		if v, ok := strings.CutPrefix(l, "description:"); ok {
			on = true
			if v = strings.TrimSpace(v); v != "" && !strings.ContainsAny(v[:1], ">|") {
				words = append(words, v)
			}
		}
	}
	return strings.Trim(strings.Join(words, " "), `"'`)
}

func first(all ...string) string {
	for _, s := range all {
		if strings.TrimSpace(s) != "" {
			return s
		}
	}
	return ""
}

// line is a text on one line, cut at n characters.
func line(s string, n int) string {
	s = strings.Join(strings.Fields(s), " ")
	if r := []rune(s); len(r) > n {
		return strings.TrimSpace(string(r[:n])) + "…"
	}
	return s
}
