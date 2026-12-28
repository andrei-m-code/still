package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAWorkspaceThatCantBeReadIsNotAnEmptyOne(t *testing.T) {
	h := &host{data: t.TempDir()}
	if got := h.saved(); got != "" {
		t.Errorf("with no file: %q", got)
	}
	os.WriteFile(h.workspace(), []byte(`{"v":1}`), 0o600)
	if got := h.saved(); got != `{"v":1}` {
		t.Errorf("a workspace: %q", got)
	}
	// Bytes that are no text still reach the page as something.
	os.WriteFile(h.workspace(), []byte{'{', 0xff, 0xfe}, 0o600)
	var boot struct {
		WS string `json:"ws"`
	}
	script := strings.TrimSuffix(strings.TrimPrefix(string(h.bootScript()), "window.__STILL_BOOT__="), ";")
	if err := json.Unmarshal([]byte(script), &boot); err != nil || boot.WS == "" {
		t.Errorf("bytes that are no text: %q, %v", boot.WS, err)
	}
	// A folder in its place is there, and can't be read.
	os.Remove(h.workspace())
	os.Mkdir(h.workspace(), 0o700)
	if got := h.saved(); got == "" || json.Valid([]byte(got)) {
		t.Errorf("what can't be read: %q", got)
	}
}

func TestTheFirstSaveSetsAsideWhatIsNoWorkspace(t *testing.T) {
	saver := func() (*host, func(string)) {
		h := &host{data: t.TempDir(), saves: make(chan saving, 16)}
		go h.keepSaving()
		return h, func(text string) {
			t.Helper()
			done := make(chan error, 1)
			h.saves <- saving{text, func(err error) { done <- err }}
			if err := <-done; err != nil {
				t.Fatal(err)
			}
		}
	}
	holds := func(path, want string) {
		t.Helper()
		if raw, _ := os.ReadFile(path); string(raw) != want {
			t.Errorf("%s holds %q, want %q", filepath.Base(path), raw, want)
		}
	}
	const newer = `{"v":2,"from":"a newer Still"}`
	h, save := saver()
	aside := filepath.Join(h.data, "workspace.unreadable.json")
	os.WriteFile(h.workspace(), []byte(newer), 0o600)
	save("") // nothing to write: it only hears that what came before it is written
	holds(h.workspace(), newer)
	save(`{"v":1}`)
	holds(h.workspace(), `{"v":1}`)
	holds(aside, newer)
	os.WriteFile(h.workspace(), []byte("damaged later"), 0o600) // only the first save of a launch looks
	save(`{"v":1,"n":2}`)
	holds(h.workspace(), `{"v":1,"n":2}`)
	holds(aside, newer)

	h, save = saver()
	os.WriteFile(h.workspace(), []byte(`{"v":1,"projects":[]}`), 0o600)
	save(`{"v":1}`)
	if _, err := os.Stat(filepath.Join(h.data, "workspace.unreadable.json")); err == nil {
		t.Error("a workspace that reads was set aside")
	}
}

// What leave waits for comes only once the save before it is on disk.
func TestFlushedFollowsTheSave(t *testing.T) {
	h := &host{data: t.TempDir(), saves: make(chan saving, 16), flushed: make(chan struct{}, 1)}
	h.remote = newConnector(h.data, newOutbox())
	go h.keepSaving()
	h.saves <- saving{`{"v":1}`, func(error) {}}
	h.tell(shell{}, message{M: "flushed"})
	select {
	case <-h.flushed:
	case <-time.After(5 * time.Second):
		t.Fatal("it never came")
	}
	if raw, _ := os.ReadFile(h.workspace()); string(raw) != `{"v":1}` {
		t.Errorf("the workspace holds %q", raw)
	}
}
