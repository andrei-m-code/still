// Still from the moment the computer starts, where nobody may be there to log in. The system then starts Still
// itself with no window (`still --background`), as a service of its user that starts with the computer (systemd, and
// lingering for the user). That one is this computer on Still Cloud, and looks for newer versions of Still, as the
// one with a window does: it is the same program, and nothing else runs or is kept current beside it.
//
// There is one Still at a time. The one with a window holds a lock for as long as it runs, however it ends, and has
// the system start the other again, which waits for that lock before it does anything. Linux only: nowhere else may
// a program set such a service up without an administrator.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"os/signal"
	"os/user"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	bootUnit = "still.service"
	bootFlag = "--background"
)

var errBoot = errors.New("Sharing from startup couldn’t be set up.")

// The user's own systemd, the system's word on who lingers, and where it keeps that.
var (
	systemctl = func(args ...string) error { return quietly("systemctl", append([]string{"--user"}, args...)...) }
	loginctl  = func(args ...string) error { return quietly("loginctl", args...) }
	lingering = "/var/lib/systemd/linger"
)

// How often a Still with no window looks at how things stand, for newer versions, and again for those when the
// network wasn't there.
var bootBeat, bootLook, bootAgain = time.Minute, 6 * time.Hour, 10 * time.Minute

func quietly(name string, args ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, name, args...).Run()
}

func (s *server) unit() string { return filepath.Join(s.units, bootUnit) }

// window is the lock a Still with a window holds.
func (s *server) window() string { return filepath.Join(s.app, "window.lock") }

// unitText is the service: Still, with no window. Stopping it stops Still alone, whose server goes with it: what
// that started runs on, for the server of whichever Still comes next. systemd reads a % in any of it.
func (s *server) unitText() string {
	still := strings.ReplaceAll(s.still, `%`, `%%`)
	return "[Unit]\nDescription=Still, with no window: this computer on Still Cloud\nConditionPathExists=" + still + "\n\n" +
		"[Service]\nExecStart=\"" + still + "\" " + bootFlag + "\nRestart=always\nRestartSec=5\nKillMode=process\n\n" +
		"[Install]\nWantedBy=default.target\n"
}

// fits says whether systemd takes Still where it is: it refuses a program with a quote, a backslash or a control
// character in its path.
func (s *server) fits() bool {
	return s.still != "" && !strings.ContainsFunc(s.still, func(r rune) bool { return r < ' ' || r == 0x7f || strings.ContainsRune("\"'\\", r) })
}

// atBoot says whether the system starts Still with the computer.
func (s *server) atBoot() bool {
	if s.units == "" {
		return false
	}
	_, err := os.Stat(s.unit())
	return err == nil
}

// canBoot says whether it could: this computer is linked, and its user's systemd answers.
func (s *server) canBoot() bool {
	return s.units != "" && s.fits() && s.computer() != "" && systemctl("show", "--property=Version") == nil
}

// linger keeps this user's services running with nobody logged in, or no longer. Where nothing answers for the
// system's permission (a computer without polkit), an administrator's word does, if it takes no password.
func linger(on bool) error {
	verb := "disable-linger"
	if on {
		verb = "enable-linger"
	}
	if loginctl(verb) == nil {
		return nil
	}
	me, err := user.Current()
	if err != nil {
		return err
	}
	return quietly("sudo", "-n", "loginctl", verb, me.Username)
}

// setBoot has the system start Still with the computer, or no longer. Started now, it waits for this one to close.
func (s *server) setBoot(on bool) error {
	if s.units == "" || on && (s.computer() == "" || !s.fits()) {
		return errBoot
	}
	s.work.Lock()
	defer s.work.Unlock()
	if !on {
		s.unboot()
		return nil
	}
	lingers := false
	if me, err := user.Current(); err == nil {
		_, err = os.Stat(filepath.Join(lingering, me.Username))
		lingers = err == nil
	}
	written := os.MkdirAll(s.units, 0o755) == nil && os.WriteFile(s.unit(), []byte(s.unitText()), 0o644) == nil
	if systemctl("daemon-reload"); !written || systemctl("enable", "--now", bootUnit) != nil || !lingers && linger(true) != nil {
		s.unboot()
		return errBoot
	}
	if !lingers { // Still's doing, so Still's to undo
		os.WriteFile(filepath.Join(s.dir, "linger"), nil, 0o600)
	}
	return nil
}

// unboot takes the service away again.
func (s *server) unboot() {
	if !s.atBoot() {
		return
	}
	systemctl("disable", "--now", bootUnit)
	os.Remove(s.unit())
	systemctl("daemon-reload")
	if os.Remove(filepath.Join(s.dir, "linger")) == nil {
		linger(false)
	}
}

// mine takes the lock of a Still with a window. One with no window does what it does with the saved workspace
// under that lock (nowindow.go), so this waits until it is done, and nothing more is done there after: the page
// reads the workspace once this has returned.
func (s *server) mine() {
	s.first.Do(func() {
		if s.units != "" {
			s.lock = hold(s.window())
		}
	})
}

// alone makes this, a Still with a window, the only one: it takes the lock, and has the system start the other
// again, written as this version would, which ends what that one ran and leaves it waiting for the lock. It is asked
// for as Still opens, and waited for by what the two would otherwise both do: run this computer's server, and fetch
// a new version.
func (s *server) alone() {
	s.only.Do(func() {
		if s.mine(); s.units == "" || !s.atBoot() {
			return
		}
		if was, _ := os.ReadFile(s.unit()); string(was) != s.unitText() && os.WriteFile(s.unit(), []byte(s.unitText()), 0o644) == nil {
			systemctl("daemon-reload")
		}
		systemctl("restart", bootUnit)
	})
}

// updates says whether Update automatically is on in Settings, as the page keeps it.
func (h *host) updates() bool {
	var ws struct{ Settings struct{ Updates *bool } }
	if raw, err := os.ReadFile(h.workspace()); err == nil {
		_ = json.Unmarshal(raw, &ws)
	}
	return ws.Settings.Updates == nil || *ws.Settings.Updates
}

// background is Still with no window, for as long as the system runs it. It waits for a Still with a window to be
// gone, and then is this computer on Still Cloud, as that one's account had it, with the newest server, and keeps
// this computer's own sessions (nowindow.go): what the computer's going down cut off comes back, and what their
// person asks of them from another device is done. A newer Still takes this one's place at once, whoever put it
// there, and the system starts that. Told to stop (a Still with a window opens, or the computer shuts down), it
// leaves everything running.
func (h *host) background() {
	s := h.remote.server
	s.units = "" // the service's own Still neither holds the lock nor starts itself again
	exe, _ := os.Executable()
	was, _ := os.Stat(exe)
	current := func() bool { // one that is missing for a moment is on its way
		now, err := os.Stat(exe)
		return was == nil || err != nil || os.SameFile(was, now)
	}
	if f := hold(s.window()); f != nil {
		f.Close()
	}
	stop := make(chan struct{})
	go h.tendSessions(stop)
	var leaving sync.Mutex // a new version's files are put in place whole
	gone := make(chan os.Signal, 1)
	signal.Notify(gone, syscall.SIGTERM, os.Interrupt)
	go func() {
		<-gone
		s.work.Lock() // nothing is started from here on
		s.close(false)
		leaving.Lock()
		os.Exit(0)
	}()
	for next, first := time.Now(), true; current(); first = false {
		look := !time.Now().Before(next)
		if at := h.remote.signedIn(); at != nil {
			if look && !first {
				s.renew(at.URL)
			}
			s.early(at.URL, mark(at.Token)) // also one that ended by itself
		}
		if look {
			next = time.Now().Add(bootLook)
			if h.updates() {
				if _, err := h.prepare(); err == nil {
					break
				} else if err == errNoReach {
					next = time.Now().Add(bootAgain)
				}
			}
		}
		time.Sleep(bootBeat)
	}
	close(stop)
	tending.Lock() // what is being started is, with the worker that is here, and nothing after it
	s.close(false)
	leaving.Lock()
	h.install()
}
