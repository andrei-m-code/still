//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"syscall"
)

func fail(err error) {
	fmt.Fprintln(os.Stderr, "still:", err)
	os.Exit(1)
}

// holdAwake is not there yet for this system.
func holdAwake(system, display bool) {}

func windowsBuild() uint32 { return 0 }

func explorerSelect(string) *syscall.SysProcAttr { return nil }

func openTerminal(dir, _ string) error {
	cmd := exec.Command("x-terminal-emulator")
	cmd.Dir = dir
	return launch(cmd)
}
