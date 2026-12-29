package main

import (
	"os"
	"strings"
	"syscall"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// What Windows starts at login, and where Task Manager's Startup page switches an entry off without taking it out.
const (
	runKey      = `Software\Microsoft\Windows\CurrentVersion\Run`
	runApproved = `Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run`
)

func loginItem(exe string) bool {
	k, err := registry.OpenKey(registry.CURRENT_USER, runKey, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer k.Close()
	if v, _, err := k.GetStringValue("Still"); err != nil || !strings.EqualFold(v, `"`+exe+`"`) {
		return false
	}
	a, err := registry.OpenKey(registry.CURRENT_USER, runApproved, registry.QUERY_VALUE)
	if err != nil {
		return true
	}
	defer a.Close()
	state, _, err := a.GetBinaryValue("Still")
	return err != nil || len(state) == 0 || state[0]&1 == 0 // an odd first byte is off
}

func setLoginItem(exe string, on bool) error {
	if a, err := registry.OpenKey(registry.CURRENT_USER, runApproved, registry.SET_VALUE); err == nil {
		a.DeleteValue("Still") // switched off in Task Manager: on again, or gone with the entry
		a.Close()
	}
	k, _, err := registry.CreateKey(registry.CURRENT_USER, runKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	if on {
		return k.SetStringValue("Still", `"`+exe+`"`)
	}
	if err := k.DeleteValue("Still"); err != nil && err != registry.ErrNotExist {
		return err
	}
	return nil
}

// fail says why the app can’t start: a windowed program has no console to say it in.
func fail(err error) {
	text, _ := windows.UTF16PtrFromString(err.Error())
	title, _ := windows.UTF16PtrFromString("Still")
	windows.MessageBox(0, text, title, windows.MB_ICONERROR)
	os.Exit(1)
}

// What SetThreadExecutionState takes.
const (
	esContinuous      = 0x80000000
	esSystemRequired  = 0x00000001
	esDisplayRequired = 0x00000002
)

var executionState = windows.NewLazySystemDLL("kernel32.dll").NewProc("SetThreadExecutionState")

func setExecutionState(flags uintptr) uintptr {
	was, _, _ := executionState.Call(flags)
	return was
}

// holdAwake keeps Windows from its idle sleep, or lets go. The hold belongs to the calling thread. What a closed
// lid does is the power plan's, which Still leaves alone.
func holdAwake(system, display bool) {
	flags := uintptr(esContinuous)
	if system {
		flags |= esSystemRequired
		if display {
			flags |= esDisplayRequired
		}
	}
	setExecutionState(flags)
}

func windowsBuild() uint32 {
	_, _, build := windows.RtlGetNtVersionNumbers()
	return build
}

// openTerminal opens a window of Windows Terminal in a folder, or of the shell where there is none. ShellExecute
// gives it a console of its own, which os/exec would leave with no input.
func openTerminal(dir, shell string) error {
	open := func(file, args string) error {
		f, err := windows.UTF16PtrFromString(file)
		if err != nil {
			return err
		}
		a, err := windows.UTF16PtrFromString(args)
		if err != nil {
			return err
		}
		d, err := windows.UTF16PtrFromString(dir)
		if err != nil {
			return err
		}
		return windows.ShellExecute(0, nil, f, a, d, windows.SW_SHOWNORMAL)
	}
	if open("wt.exe", terminalArgs(dir)) == nil {
		return nil
	}
	return open(shell, "")
}

// Windows Terminal takes a ";" in its arguments as the start of another command, and a folder's name may hold one.
func terminalArgs(dir string) string {
	return "-d " + syscall.EscapeArg(strings.ReplaceAll(dir, ";", `\;`))
}

// Explorer reads its command line its own way: the quotes go around the path only.
func explorerSelect(path string) *syscall.SysProcAttr {
	return &syscall.SysProcAttr{CmdLine: `explorer.exe /select,"` + path + `"`}
}

// hold is the lock one Still takes for another to wait for: only Linux has a Still with no window (boot.go).
func hold(string) *os.File { return nil }

func tryHold(string) (*os.File, bool) { return nil, true }
