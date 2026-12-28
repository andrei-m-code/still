package proc

import (
	"os/exec"
	"testing"
	"time"
)

func TestAProgramThatTakesTooLongIsStopped(t *testing.T) {
	sleep, err := exec.LookPath("sleep")
	if err != nil {
		t.Skip("no sleep here")
	}
	if r := Run(sleep, []string{"5"}, Options{Timeout: 100 * time.Millisecond}); r.Code != -1 || r.Err != "Timed out." {
		t.Errorf("stopped: code %d, %q", r.Code, r.Err)
	}
	if r := Run(sleep, []string{"0"}, Options{}); r.Code != 0 || r.Err != "" {
		t.Errorf("in time: code %d, %q", r.Code, r.Err)
	}
}
