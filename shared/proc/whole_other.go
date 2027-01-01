//go:build !windows

package proc

import (
	"os/exec"
	"syscall"
)

// Whole has a program end with all that it started, when its context does.
func Whole(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
}
