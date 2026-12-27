//go:build !windows

package proc

import "os/exec"

// NoWindow is for Windows, where a console program can put up a window.
func NoWindow(*exec.Cmd) {}
