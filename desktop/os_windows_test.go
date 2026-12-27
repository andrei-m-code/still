package main

import (
	"runtime"
	"testing"
)

// A folder's name must not add a command of its own to Windows Terminal's.
func TestTerminalArgs(t *testing.T) {
	for dir, want := range map[string]string{
		`C:\a`:              `-d C:\a`,
		`C:\my code\x;calc`: `-d "C:\my code\x\;calc"`,
	} {
		if got := terminalArgs(dir); got != want {
			t.Errorf("%s: %s, want %s", dir, got, want)
		}
	}
}

// Windows answers each call with what the thread held before it.
func TestHoldAwake(t *testing.T) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	holdAwake(true, true)
	if was := setExecutionState(esContinuous); was != esContinuous|esSystemRequired|esDisplayRequired {
		t.Fatalf("held %#x", was)
	}
	holdAwake(true, false)
	holdAwake(false, false)
	if was := setExecutionState(esContinuous); was != esContinuous {
		t.Fatalf("still held %#x", was)
	}
}
