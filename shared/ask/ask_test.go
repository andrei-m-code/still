package ask

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestAnswers(t *testing.T) {
	for _, c := range []struct{ kind, out, text, why string }{
		{"claude", `{"type":"result","is_error":false,"result":" {\"say\":\"hi\"}\n"}`, `{"say":"hi"}`, ""},
		{"claude", `{"type":"result","is_error":true,"result":"Not logged in · Please run /login"}`, "", "Not logged in · Please run /login"},
		{"codex", "{\"type\":\"thread.started\"}\n" + `{"type":"item.completed","item":{"type":"agent_message","text":"I’ll look."}}` + "\n" + `{"type":"item.completed","item":{"type":"agent_message","text":"hi"}}` + "\n{\"type\":\"turn.completed\"}\n", "hi", ""},
		{"codex", `{"type":"error","message":"Reconnecting"}` + "\n" + `{"type":"turn.failed","error":{"message":"No such model"}}`, "", "No such model"},
		{"codex", `{"type":"item.completed","item":{"type":"agent_message","text":"{\"do\":[]}"}}` + "\n" + `{"type":"turn.failed","error":{"message":"Out of tokens"}}`, "", "Out of tokens"},
		{"codex", `{"type":"item.completed","item":{"type":"agent_message","text":"I’ll look."}}`, "", ""}, // it was cut off
		{"claude", "a warning, and nothing else", "", ""},
	} {
		if text, why := Answer(c.kind, []byte(c.out)); text != c.text || why != c.why {
			t.Errorf("%s: got %q and %q of %s", c.kind, text, why, c.out)
		}
	}
}

// Claude gets how to answer as its instructions and the question on its input, in an empty folder, with no tools.
func TestAskClaude(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("a shell script stands in for Claude")
	}
	dir := t.TempDir()
	exe := filepath.Join(dir, "claude")
	script := `#!/bin/sh
case "$*" in *"--tools  --no-session"*"--system-prompt BE BRIEF --model haiku --effort low"*) ;; *) echo "args: $*" >&2; exit 1 ;; esac
[ -z "$(ls)" ] || exit 1
printf '{"type":"result","is_error":false,"result":"%s"}' "$(cat)"
`
	if err := os.WriteFile(exe, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	a := Asker{Dir: filepath.Join(dir, "ask"), Env: os.Environ(), Which: func(n string) []string {
		if n == "claude" {
			return []string{exe}
		}
		return nil
	}}
	if got, err := a.Ask(Question{Kind: "claude", Model: "haiku", Effort: "low", System: "BE BRIEF", Prompt: "what works?"}); err != nil || got != "what works?" {
		t.Fatalf("got %q, %v", got, err)
	}
	if _, err := a.Ask(Question{Kind: "claude", Prompt: "x"}); err == nil || !strings.HasPrefix(err.Error(), "args:") {
		t.Fatalf("what it said went wrong is lost: %v", err)
	}
	for _, q := range []Question{{Kind: "shell"}, {Kind: "agy"}, {Kind: "claude", Model: "--add-dir"}, {Kind: "claude", Prompt: strings.Repeat("x", Most+1)}} {
		if _, err := a.Ask(q); err == nil || err.Error() != "Bad request" {
			t.Errorf("%s %s: %v", q.Kind, q.Model, err)
		}
	}
	if _, err := a.Ask(Question{Kind: "codex", Prompt: "x"}); err == nil || err.Error() != "Codex isn’t installed on that computer." {
		t.Error(err)
	}
}

// A question that is stopped ends its agent at once.
func TestStop(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("a shell script stands in for Claude")
	}
	dir := t.TempDir()
	exe, began := filepath.Join(dir, "claude"), filepath.Join(dir, "began")
	if err := os.WriteFile(exe, []byte("#!/bin/sh\ntouch "+began+"\nexec sleep 30\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	a := Asker{Dir: filepath.Join(dir, "ask"), Env: os.Environ(), Which: func(string) []string { return []string{exe} }}
	for _, stop := range []func(){func() { Stop("one") }, StopAll} {
		os.Remove(began)
		got := make(chan error, 1)
		go func() { _, err := a.Ask(Question{ID: "one", Kind: "claude", Prompt: "x"}); got <- err }()
		for i := 0; i < 500; i++ {
			if _, err := os.Stat(began); err == nil {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}
		Stop("another")
		stop()
		select {
		case err := <-got:
			if err == nil || err.Error() != "Stopped." {
				t.Fatalf("got %v", err)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("it ran on")
		}
	}
}

func TestModels(t *testing.T) {
	dir := t.TempDir()
	if got := Models(dir); got == nil || len(got) != 0 {
		t.Fatalf("with no list: %v", got)
	}
	os.WriteFile(filepath.Join(dir, "models_cache.json"), []byte(`{"models":[{"slug":"a","display_name":"A","visibility":"list","default_reasoning_level":"low","supported_reasoning_levels":[{"effort":"low"},{"effort":"high"}]},{"slug":"b","visibility":"hide"},{"slug":"c","visibility":"list"}]}`), 0o600)
	got := Models(dir)
	if len(got) != 2 || got[0].Name != "A" || got[0].Effort != "low" || len(got[0].Efforts) != 2 || got[1].Name != "c" || got[1].Efforts == nil {
		t.Fatalf("got %+v", got)
	}
}

// The real ones, each asked once: STILL_ASK=claude,codex. It uses the person's limits.
func TestRealAgents(t *testing.T) {
	for _, kind := range strings.FieldsFunc(os.Getenv("STILL_ASK"), func(r rune) bool { return r == ',' }) {
		t.Run(kind, func(t *testing.T) {
			t.Parallel()
			a := Asker{Dir: t.TempDir(), Env: os.Environ(), Which: func(n string) []string {
				p, err := exec.LookPath(n)
				if err != nil {
					return nil
				}
				return []string{p}
			}}
			got, err := a.Ask(Question{Kind: kind, Effort: "low", System: `Answer with one JSON object, {"say": "..."}, and nothing else.`, Prompt: "Say hi."})
			if err != nil || !strings.Contains(got, `"say"`) {
				t.Fatalf("got %q, %v", got, err)
			}
			t.Log(got)
		})
	}
}
