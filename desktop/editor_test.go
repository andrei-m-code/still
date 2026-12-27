package main

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/andrei-m-code/still/server/internal/runs"
)

func TestChosenEditor(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("the rule about .exe is Windows'")
	}
	dir := t.TempDir()
	for _, name := range []string{"ed.exe", "ed.cmd", "other.bat"} {
		if err := os.WriteFile(filepath.Join(dir, name), nil, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	h := &host{env: &runs.Env{}}
	if got := h.editor(filepath.Join(dir, "ed.exe")); got != filepath.Join(dir, "ed.exe") {
		t.Errorf("a full path to a program: %q", got)
	}
	for _, chosen := range []string{filepath.Join(dir, "ed.cmd"), filepath.Join(dir, "other.bat"), filepath.Join(dir, "gone.exe"), dir} {
		if got := h.editor(chosen); got != "" {
			t.Errorf("%s was taken as %q", chosen, got)
		}
	}
}
