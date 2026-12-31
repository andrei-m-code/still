package chat

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"testing"
	"time"
)

// TestMain also stands in for an agent that keeps a file open.
func TestMain(m *testing.M) {
	if len(os.Args) > 2 && os.Args[1] == "hold" {
		for _, p := range os.Args[2:] {
			if _, err := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0); err != nil {
				os.Exit(1)
			}
		}
		os.Stdout.WriteString("ready\n")
		time.Sleep(20 * time.Second)
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func TestWhose(t *testing.T) {
	dir := t.TempDir()
	h := Homes{filepath.Join(dir, "claude"), filepath.Join(dir, "codex"), filepath.Join(dir, "agy")}
	put := func(text string, at ...string) string {
		t.Helper()
		p := filepath.Join(append([]string{dir}, at...)...)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	same := func(what string, got Talk, id, file string) {
		t.Helper()
		if got.ID != id || got.File != file {
			t.Errorf("%s: %+v, not %s in %s", what, got, id, file)
		}
	}
	const one, two = "01a2c950-bcaf-7c91-bdc3-e79239900001", "01a2c951-0000-7c91-bdc3-e79239900002"
	const gone = 1 << 30

	same("nothing there", h.Whose("claude", []int{gone}), "", "")
	put(`{"pid":7,"sessionId":"`+one+`"}`, "claude", "sessions", strconv.Itoa(gone)+".json")
	same("Claude's, not written yet", h.Whose("claude", []int{gone}), "", "")
	file := put("{}\n", "claude", "projects", "-x", one+".jsonl")
	same("Claude's", h.Whose("claude", []int{gone}), one, file)
	same("Claude's behind what started it", h.Whose("claude", []int{gone + 1, gone}), one, file)
	put(`{"sessionId":"../../x"}`, "claude", "sessions", strconv.Itoa(gone+2)+".json")
	same("no id at all", h.Whose("claude", []int{gone + 2}), "", "")

	const log = "I1230 18:26:03 server.go:4861] Starting language server process with pid "
	put(log+"1073741824\nI1230 session.go:298] Print mode: conversation="+one+", sending message\n", "agy", "log", "cli-20261230_182603.log")
	put(log+"107374182\nPrint mode: conversation="+two+", sending message\n", "agy", "log", "cli-20261230_182604.log")
	same("Antigravity's, not written yet", h.Whose("agy", []int{gone}), "", "")
	file = put("{}\n", "agy", "brain", one, ".system_generated", "logs", "transcript.jsonl")
	same("Antigravity's", h.Whose("agy", []int{gone}), one, file)

	if want, _ := time.Parse(time.RFC3339, "2026-12-30T23:37:21Z"); begun(one).Sub(want).Abs() > 2*time.Hour {
		t.Errorf("when it began: %s", begun(one))
	}
	if runtime.GOOS == "windows" { // it doesn't tell what files a process holds
		return
	}
	mine, helper := put("", "codex", "sessions", "2026", "12", "30", "rollout-2026-12-30T18-37-21-"+one+".jsonl"), put("", "codex", "sessions", "2026", "12", "30", "rollout-2026-12-30T18-38-00-"+two+".jsonl")
	out, _ := os.Create(filepath.Join(dir, "printed.txt"))
	defer out.Close()
	c := exec.Command(os.Args[0], "hold", helper, mine)
	c.Stdout = out
	if err := c.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { c.Process.Kill(); c.Wait() }()
	for range 100 {
		if raw, _ := os.ReadFile(out.Name()); len(raw) > 0 {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	real := func(p string) string { r, _ := filepath.EvalSymlinks(p); return r }
	got := h.Whose("codex", []int{c.Process.Pid})
	same("Codex's, not its subagent's", got, one, real(mine))
	if got.Out != real(out.Name()) {
		t.Errorf("what it prints: %q", got.Out)
	}
	if got := h.Whose("claude", []int{c.Process.Pid}); got.ID != "" || got.Out != real(out.Name()) {
		t.Errorf("one that keeps no conversation: %+v", got)
	}
}
