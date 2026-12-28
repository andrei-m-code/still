//go:build unix

package files

import (
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

func TestAPipeIsNotOpenedAsAFile(t *testing.T) {
	pipe := filepath.Join(t.TempDir(), "pipe")
	if err := syscall.Mkfifo(pipe, 0o600); err != nil {
		t.Skip(err)
	}
	done := make(chan struct{})
	go func() { // opening it would wait for someone to write
		defer close(done)
		f := &Files{}
		for _, path := range []string{pipe, "/dev/null"} {
			if c := f.Read(path, 100); c.Error != "Not a file" {
				t.Errorf("reading %s: %+v", path, c)
			}
			if s := f.Write(path, "x", nil); s.Error != "Not a file" {
				t.Errorf("writing %s: %+v", path, s)
			}
		}
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("still waiting for the pipe's other end")
	}
}
