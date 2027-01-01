package proc

import (
	"os/exec"
	"strconv"
)

// Whole has a program end with all that it started, when its context does.
func Whole(cmd *exec.Cmd) {
	NoWindow(cmd)
	cmd.Cancel = func() error {
		end := exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(cmd.Process.Pid))
		NoWindow(end)
		if end.Run() == nil {
			return nil
		}
		return cmd.Process.Kill()
	}
}
