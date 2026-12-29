package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Opening at login is the system's to keep. On Linux that is an entry in the autostart folder, written for this
// program and taken away again.
func TestOpenAtLogin(t *testing.T) {
	dir, exe := t.TempDir(), `/home/me/My "Apps"/$still`
	if autostart(dir, exe) {
		t.Fatal("it is on before anybody asked")
	}
	if err := setAutostart(dir, exe, true); err != nil || !autostart(dir, exe) {
		t.Fatalf("switched on: %v, on %v", err, autostart(dir, exe))
	}
	raw, _ := os.ReadFile(filepath.Join(dir, "autostart", "app.still.Still.desktop"))
	if want := `Exec="/home/me/My \\"Apps\\"/\\$still"` + "\n"; !strings.Contains(string(raw), want) {
		t.Errorf("the entry starts %s, not %s", raw, want)
	}
	if autostart(dir, "/elsewhere/still") {
		t.Error("an entry for another copy counts for this one")
	}
	for range 2 { // off, and off again
		if err := setAutostart(dir, exe, false); err != nil || autostart(dir, exe) {
			t.Errorf("switched off: %v, on %v", err, autostart(dir, exe))
		}
	}

	// A test copy never puts itself there.
	h, on := &host{custom: true}, true
	if got, err := h.login(atLogin{}); err != nil || got.(map[string]any)["can"] != false || got.(map[string]any)["on"] != false {
		t.Errorf("a test copy says %v, %v", got, err)
	}
	if _, err := h.login(atLogin{On: &on}); err == nil {
		t.Error("a test copy set it")
	}
}
