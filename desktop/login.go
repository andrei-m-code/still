package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Whether Still opens when its user logs in. The system keeps that itself (the Run key on Windows, an autostart
// entry on Linux), where it can be taken away as well: so it is asked each time, and Still saves nothing of it.
// native/Login.swift is the same for the Mac.

// login answers whether Still opens at login, after setting it when on is given. A test copy can't: it would open
// at its user's every login.
func (h *host) login(on *bool) (any, error) {
	exe, err := os.Executable()
	can := err == nil && !h.custom && !h.hidden
	if on != nil {
		if !can {
			return nil, fmt.Errorf("Bad request")
		}
		if err := setLoginItem(exe, *on); err != nil {
			return nil, fmt.Errorf("Open at login couldn’t be changed: %v", err)
		}
	}
	return map[string]any{"can": can, "on": can && loginItem(exe)}, nil
}

// The entry a Linux desktop starts at login: scripts/install.sh's menu entry, in the folder for that.
func autostartEntry(exe string) string {
	// A path in quotes, as an Exec line takes it: once for the command line, once more for the file.
	quoted := strings.NewReplacer(`\`, `\\\\`, `"`, `\\"`, "`", "\\\\`", `$`, `\\$`, `%`, `%%`).Replace(exe)
	return "[Desktop Entry]\nType=Application\nName=Still\nExec=\"" + quoted + "\"\nIcon=app.still.Still\nTerminal=false\n"
}

func autostart(dir, exe string) bool {
	was, err := os.ReadFile(filepath.Join(dir, "autostart", "app.still.Still.desktop"))
	return err == nil && string(was) == autostartEntry(exe)
}

func setAutostart(dir, exe string, on bool) error {
	file := filepath.Join(dir, "autostart", "app.still.Still.desktop")
	if !on {
		if err := os.Remove(file); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return err
	}
	return os.WriteFile(file, []byte(autostartEntry(exe)), 0o644)
}
