package main

import (
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
)

// Whether Still opens when its user logs in. The system keeps that itself (the Run key on Windows, an autostart
// entry on Linux), where it can be taken away as well: so it is asked each time, and Still saves nothing of it.
// native/Login.swift is the same for the Mac.
//
// A Linux computer that starts with nobody at its keyboard stops at its login screen, where nothing of a user's
// opens. So there are two more there, the system's to keep as well: the login screen lets this user in by itself
// (Auto, autologin.go), and Still runs from the moment it starts, with no window (Boot, boot.go).
type atLogin struct{ On, Auto, Boot *bool }

// login answers how those stand, after setting what set names: on, and auto and boot where this computer has them.
// A test copy can set none: it would open at its user's every login.
func (h *host) login(set atLogin) (any, error) {
	exe, err := os.Executable()
	can := err == nil && !h.custom && !h.hidden
	if !can && (set.On != nil || set.Auto != nil || set.Boot != nil) {
		return nil, fmt.Errorf("Bad request")
	}
	if set.On != nil {
		if err := setLoginItem(exe, *set.On); err != nil {
			return nil, fmt.Errorf("Open at login couldn’t be changed: %v", err)
		}
	}
	out := map[string]any{"can": can, "on": can && loginItem(exe)}
	if !can || runtime.GOOS != "linux" {
		return out, nil
	}
	if me, err := user.Current(); err == nil && loginScreen("/") != "" {
		if set.Auto != nil {
			if err := setAutoLogin("/", me.Username, *set.Auto); err != nil {
				return nil, err
			}
		}
		out["auto"] = autoLoginOn("/", me.Username)
	}
	if set.Boot != nil {
		if err := h.remote.server.setBoot(*set.Boot); err != nil {
			return nil, err
		}
	}
	if s := h.remote.server; s.canBoot() {
		out["boot"] = s.atBoot()
	}
	return out, nil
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
