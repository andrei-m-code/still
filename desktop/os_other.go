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

// loginItem is whether a Linux desktop starts Still at login: an entry in its autostart folder.
func loginItem(exe string) bool {
	dir, err := os.UserConfigDir()
	return err == nil && autostart(dir, exe)
}

func setLoginItem(exe string, on bool) error {
	dir, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	return setAutostart(dir, exe, on)
}

func windowsBuild() uint32 { return 0 }

func explorerSelect(string) *syscall.SysProcAttr { return nil }

func openTerminal(dir, _ string) error {
	cmd := exec.Command("x-terminal-emulator")
	cmd.Dir = dir
	return launch(cmd)
}

// hold takes the lock on file, waiting for whoever has it, and keeps it until the file is closed or this program
// ends, in whatever way.
func hold(file string) *os.File {
	f, err := os.OpenFile(file, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil
	}
	for {
		switch err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err {
		case nil:
			return f
		case syscall.EINTR:
		default:
			f.Close()
			return nil
		}
	}
}

// tryHold takes that lock if nobody has it, to give it back shortly: free says whether nobody had. A file that
// can't be opened is nobody's.
func tryHold(file string) (f *os.File, free bool) {
	f, err := os.OpenFile(file, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, true
	}
	for {
		switch err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err {
		case nil:
			return f, true
		case syscall.EINTR:
		default:
			f.Close()
			return nil, err != syscall.EWOULDBLOCK
		}
	}
}
