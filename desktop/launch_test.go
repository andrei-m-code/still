package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/andrei-m-code/still/shared/runs"
)

// launchHost is a host that can say how sessions start, in a home of its own. Its worker is only a name.
func launchHost(t *testing.T, files map[string]string) *host {
	t.Helper()
	h := fixture(t, files)
	dir, err := os.MkdirTemp(shortTemp(), "still-l-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	worker := filepath.Join(dir, "still-session")
	if err := os.WriteFile(worker, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if h.runs, err = runs.New(filepath.Join(dir, "runs"), worker); err != nil {
		t.Fatal(err)
	}
	h.shell = "/bin/sh"
	return h
}

// shortTemp is where a folder's path stays short enough for a worker's socket.
func shortTemp() string {
	if _, err := os.Stat("/tmp"); err == nil {
		return "/tmp"
	}
	return ""
}

func parsed(t *testing.T, text string) map[string]any {
	t.Helper()
	var v map[string]any
	if err := json.Unmarshal([]byte(text), &v); err != nil {
		t.Fatalf("not JSON: %v\n%s", err, text)
	}
	return v
}

// after is what follows a word among the arguments, or "" when it isn't there.
func after(argv []string, word string) string {
	for i, a := range argv {
		if a == word && i+1 < len(argv) {
			return argv[i+1]
		}
	}
	return ""
}

// The words a Still with no window starts sessions with are the page's (`launch` in ui/src/actions.ts).
func TestLaunchWords(t *testing.T) {
	if os.PathSeparator != '/' {
		t.Skip("a Still with no window is Linux's")
	}
	h := launchHost(t, map[string]string{
		".claude/settings.json":                 `{"theme":"dark-daltonized","statusLine":{"type":"command","command":"my 'own' line","padding":2}}`,
		".gemini/antigravity-cli/settings.json": `{"model":"Gemini 3 Pro (High)","statusLine":{"type":"command","command":"agy-line","enabled":true,"refresh":5}}`,
	})
	worker := "'" + h.runs.Worker() + "'"
	ws := parsed(t, `{"v":1,"dark":false,"settings":{"theme":"system","claudeHooks":true,"claudeTheme":true,"claudeArgs":"--verbose \"two words\"",
		"claudeModel":"opus","claudeEffort":"high","codexArgs":"","codexModel":"gpt-5","codexEffort":"low","agyArgs":"","hide":[]},
		"agyModels":{"at":1,"list":[{"id":"gemini-3-pro","name":"Gemini 3 Pro","efforts":["low","high"]}]}}`)
	set := ws["settings"].(map[string]any)

	// Claude, new: its id, its name, Still's settings for the run, then the model, the effort and Extra arguments.
	s := parsed(t, `{"kind":"claude","name":"Fix it","cwd":"/nowhere","claudeId":"c1"}`)
	l := h.launchOf(ws, s, "new", "")
	if filepath.Base(l.argv[0]) != "claude" || !reflect.DeepEqual(l.argv[1:5], []string{"--session-id", "c1", "--name", "Fix it"}) ||
		!reflect.DeepEqual(l.argv[7:], []string{"--model", "opus", "--effort", "high", "--verbose", "two words"}) || l.argv[5] != "--settings" {
		t.Fatalf("a new Claude starts as %q", l.argv)
	}
	cfg := parsed(t, l.argv[6])
	line := cfg["statusLine"].(map[string]any)
	if cfg["theme"] != "light-daltonized" || line["command"] != worker+` statusline 'my '\''own'\'' line'` || line["padding"] != 2.0 {
		t.Errorf("its settings are %s", l.argv[6])
	}
	hooks := cfg["hooks"].(map[string]any)
	pre := hooks["PreToolUse"].([]any)[0].(map[string]any)
	stop := hooks["Stop"].([]any)[0].(map[string]any)["hooks"].([]any)[0].(map[string]any)
	if len(hooks) != 9 || pre["matcher"] != "AskUserQuestion|ExitPlanMode|Agent|Task" || stop["command"] != worker+" hook" || stop["timeout"] != 5.0 {
		t.Errorf("its hooks are %v", hooks)
	}
	if !l.titled || l.dark == nil || *l.dark {
		t.Errorf("titled %v, dark %v", l.titled, l.dark)
	}
	// Still's own light or dark says which of Claude's themes it is, whatever the system shows, and only a color
	// theme takes Claude's ANSI one.
	for theme, want := range map[string]string{"light": "light", "dark": "dark", "system": "light", "midnight": "light-ansi"} {
		if got := claudeLook(ws, map[string]any{"theme": theme}, map[string]any{}, "dark"); got != want {
			t.Errorf("with Still's theme %s, Claude's is %s, not %s", theme, got, want)
		}
	}
	if got := claudeLook(ws, map[string]any{"theme": "dark"}, map[string]any{}, "light-daltonized"); got != "dark-daltonized" {
		t.Errorf("its person's variant became %s", got)
	}

	// Resumed with something to say, in the colors its last run had, and with a model of its own.
	s = parsed(t, `{"kind":"claude","name":"Fix it","cwd":"/nowhere","claudeId":"c1","model":"sonnet","effort":"","theme":"midnight",
		"runs":[{"id":"r1","dark":false},{"id":"r2","dark":true}]}`)
	l = h.launchOf(ws, s, "resume", "Continue where you left off.")
	if !reflect.DeepEqual(l.argv[1:3], []string{"--resume", "c1"}) || after(l.argv, "--model") != "sonnet" || after(l.argv, "--effort") != "" ||
		!reflect.DeepEqual(l.argv[len(l.argv)-2:], []string{"--", "Continue where you left off."}) {
		t.Errorf("a resumed Claude starts as %q", l.argv)
	}
	if cfg = parsed(t, after(l.argv, "--settings")); cfg["theme"] != "dark-daltonized" || l.dark == nil || !*l.dark {
		t.Errorf("its theme is %v", cfg["theme"])
	}

	// Extra arguments that name the model or the session win, hooks can be off, and limits that don't show aren't read.
	set["claudeArgs"], set["claudeHooks"], set["hide"] = "--model haiku -n Mine", false, []any{"usage.claude.session", "usage.claude.week"}
	l = h.launchOf(ws, parsed(t, `{"kind":"claude","name":"Fix it","cwd":"/nowhere","claudeId":"c1"}`), "new", "")
	cfg = parsed(t, after(l.argv, "--settings"))
	if strings.Count(strings.Join(l.argv, " "), "--model") != 1 || after(l.argv, "--name") != "" || l.titled || cfg["hooks"] != nil || cfg["statusLine"] != nil {
		t.Errorf("with its own arguments Claude starts as %q", l.argv)
	}
	// With Claude's theme left alone and nothing else to set, no settings are given.
	set["claudeTheme"] = false
	if l = h.launchOf(ws, parsed(t, `{"kind":"claude","name":"x","cwd":"/nowhere","claudeId":"c1"}`), "new", ""); after(l.argv, "--settings") != "" || l.dark == nil || !*l.dark {
		t.Errorf("left alone, Claude starts as %q, dark %v", l.argv, l.dark)
	}
	// Its background session is only attached to.
	if l = h.launchOf(ws, parsed(t, `{"kind":"claude","name":"x","cwd":"/nowhere","claudeId":"c1","bg":"b7"}`), "bg", ""); !reflect.DeepEqual(l.argv[1:], []string{"attach", "b7"}) {
		t.Errorf("a background session is attached as %q", l.argv)
	}

	// Codex goes back into its thread, and says where it is through its title.
	l = h.launchOf(ws, parsed(t, `{"kind":"codex","name":"x","cwd":"/nowhere","claudeId":"t-1"}`), "resume", "Go on.")
	want := append(append([]string{"resume", "t-1"}, codexCfg...), "-c", `approval_policy="on-request"`, "-c", `approvals_reviewer="user"`, "--model", "gpt-5", "-c", `model_reasoning_effort="low"`, "--", "Go on.")
	if filepath.Base(l.argv[0]) != "codex" || !reflect.DeepEqual(l.argv[1:], want) || !l.titled {
		t.Errorf("Codex resumes as %q", l.argv)
	}
	if l = h.launchOf(ws, parsed(t, `{"kind":"codex","name":"x","cwd":"/nowhere"}`), "resume", "Go on."); l.argv[1] != "-c" || l.argv[len(l.argv)-1] == "Go on." {
		t.Errorf("with no thread yet Codex starts as %q", l.argv)
	}

	// It is left to Extra arguments, or to Codex's own config, when it asks.
	for _, own := range []string{"-a never", "--sandbox=read-only", "--yolo", `-c 'approval_policy="never"'`, "-p work"} {
		set["codexArgs"] = own
		if l = h.launchOf(ws, parsed(t, `{"kind":"codex","name":"x","cwd":"/nowhere"}`), "new", ""); slices.Contains(l.argv, codexAsk[1]) {
			t.Errorf("with %s Codex starts as %q", own, l.argv)
		}
	}
	set["codexArgs"] = ""
	if l = launchHost(t, map[string]string{".codex/config.toml": "approval_policy = \"never\"\n"}).launchOf(ws, parsed(t, `{"kind":"codex","name":"x","cwd":"/nowhere"}`), "new", ""); slices.Contains(l.argv, codexAsk[1]) {
		t.Errorf("with its config Codex starts as %q", l.argv)
	}

	// Antigravity gets an effort its model comes in, and the person's own status line under Still's.
	l = h.launchOf(ws, parsed(t, `{"kind":"agy","name":"x","cwd":"/nowhere","claudeId":"a-1","model":"gemini-3-pro","effort":"medium"}`), "resume", "Go on.")
	if !reflect.DeepEqual(l.argv[1:4], []string{"--conversation", "a-1", "--settings"}) ||
		!reflect.DeepEqual(l.argv[5:], []string{"--model", "gemini-3-pro", "--effort", "low", "--prompt-interactive", "Go on."}) {
		t.Errorf("Antigravity resumes as %q", l.argv)
	}
	line = parsed(t, l.argv[4])["statusLine"].(map[string]any)
	if line["command"] != worker+" statusline --env" || line["refresh"] != 5.0 || line["enabled"] != nil || l.vars["STILL_STATUSLINE"] != "agy-line" || l.vars["AGY_CLI_OSC7501"] != "on" {
		t.Errorf("its status line is %v, with %v", line, l.vars)
	}
	// With no model named, the effort fits the one it takes by itself: the one its picker names, else the one the
	// page last saw it run on.
	if own := h.agyOwn(ws); own != "gemini-3-pro" {
		t.Errorf("Antigravity's own model is %q", own)
	}
	if own := launchHost(t, nil).agyOwn(map[string]any{"agyOwn": map[string]any{"model": "gemini-4-neon"}}); own != "gemini-4-neon" {
		t.Errorf("with none saved, Antigravity's own model is %q", own)
	}
	l = h.launchOf(ws, parsed(t, `{"kind":"agy","name":"x","cwd":"/nowhere","effort":"max"}`), "new", "")
	if after(l.argv, "--model") != "" || after(l.argv, "--effort") != "high" {
		t.Errorf("with its own model Antigravity starts as %q", l.argv)
	}

	// A shell is a login shell, and a process its command.
	if l = h.launchOf(ws, parsed(t, `{"kind":"shell","cwd":"/nowhere"}`), "new", ""); !reflect.DeepEqual(l.argv, []string{"/bin/sh", "-l"}) {
		t.Errorf("a shell starts as %q", l.argv)
	}
	if l = h.launchOf(ws, parsed(t, `{"kind":"process","cwd":"/nowhere","command":"npm run dev"}`), "resume", "x"); !reflect.DeepEqual(l.argv, []string{"/bin/sh", "-c", "npm run dev"}) {
		t.Errorf("a process starts as %q", l.argv)
	}

	for text, want := range map[string][]string{
		`a "b c" 'd e' f`: {"a", "b c", "d e", "f"},
		`"" x"y`:          {"", `x"y`},
		`"open`:           {`"open`},
		"":                {},
	} {
		if got := splitArgs(text); !reflect.DeepEqual(got, want) {
			t.Errorf("%q splits into %q, not %q", text, got, want)
		}
	}
}
