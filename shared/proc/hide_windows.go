package proc

import (
	"os/exec"
	"syscall"
)

// NoWindow keeps a console program started by a windowed app from putting up a console of its own.
func NoWindow(cmd *exec.Cmd) {
	const createNoWindow = 0x08000000
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
}
