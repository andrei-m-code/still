// This computer on Still Cloud from the moment it starts. The still-server that Still otherwise runs beside itself
// is then run by the system, as a service of its user that starts with the computer (systemd, and lingering for the
// user), so the computer is reached before anyone has logged in and while Still is closed. Still starts it, stops
// it and gives it newer builds, as it does with its own. Linux only: nowhere else may a program set such a service
// up without an administrator.
package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strings"
	"time"

	"github.com/andrei-m-code/still/shared/runs"
)

const bootUnit = "still-share.service"

var errBoot = errors.New("Sharing from startup couldn’t be set up.")

// The user's own systemd, the system's word on who lingers, and where it keeps that.
var (
	systemctl = func(args ...string) error { return quietly("systemctl", append([]string{"--user"}, args...)...) }
	loginctl  = func(args ...string) error { return quietly("loginctl", args...) }
	lingering = "/var/lib/systemd/linger"
)

func quietly(name string, args ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, name, args...).Run()
}

func (s *server) unit() string { return filepath.Join(s.units, bootUnit) }

// unitText is the service: the server on this computer's folder, with no port open. It isn't started while sharing
// is switched off, nor once Still's folder is gone, and stopping it stops the server alone: what it started runs
// on, as when a newer build takes its place.
//
// systemd reads a % in any of it, and a $ in every word but the program's.
func (s *server) unitText() string {
	plain := strings.NewReplacer(`%`, `%%`)
	word := strings.NewReplacer(`%`, `%%`, `$`, `$$`)
	return "[Unit]\nDescription=Still: this computer on Still Cloud\n" +
		"ConditionPathExists=" + plain.Replace(s.program("still-server")) + "\nConditionPathExists=!" + plain.Replace(s.held()) + "\n\n" +
		"[Service]\nExecStart=\"" + plain.Replace(s.program("still-server")) + "\" serve --data \"" + word.Replace(s.dir) + "\" --listen none --app \"" + word.Replace(s.app) + "\"\n" +
		"Restart=always\nRestartSec=5\nKillMode=process\n\n[Install]\nWantedBy=default.target\n"
}

// fits says whether systemd takes a program in this folder: it refuses one with a quote, a backslash or a control
// character in its path.
func (s *server) fits() bool {
	return !strings.ContainsFunc(s.dir, func(r rune) bool { return r < ' ' || r == 0x7f || strings.ContainsRune("\"'\\", r) })
}

// atBoot says whether the system runs the server.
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
	return asAdmin("sudo", "-n", "loginctl", verb, me.Username)
}

// active asks systemd whether the service runs, every few seconds at most: the page asks after this computer every
// ten.
func (s *server) active() bool {
	s.mu.Lock()
	was, known := s.was, time.Since(s.asked) < 5*time.Second
	s.mu.Unlock()
	if known {
		return was
	}
	was = systemctl("is-active", "--quiet", bootUnit) == nil
	s.mu.Lock()
	s.was, s.asked = was, time.Now()
	s.mu.Unlock()
	return was
}

// service starts the service, stops it or starts it again, and forgets what systemd last said of it.
func (s *server) service(verb string) error {
	err := systemctl(verb, bootUnit)
	s.mu.Lock()
	s.asked = time.Time{}
	s.mu.Unlock()
	return err
}

// rewrite writes the service as this build of Still would, and says whether it had been written otherwise.
func (s *server) rewrite() bool {
	text := s.unitText()
	if was, _ := os.ReadFile(s.unit()); string(was) == text {
		return false
	}
	if os.MkdirAll(s.units, 0o755) != nil || os.WriteFile(s.unit(), []byte(text), 0o644) != nil {
		return false
	}
	systemctl("daemon-reload")
	return true
}

// setBoot hands the server to the system, or takes it back to run beside Still.
func (s *server) setBoot(on bool, cloud string) error {
	if s.units == "" || on && (s.computer() == "" || !s.fits()) {
		return errBoot
	}
	s.work.Lock()
	defer s.work.Unlock()
	if !on {
		s.unboot()
		return s.up(cloud)
	}
	if err := s.fetch(cloud); err != nil {
		return err
	}
	s.stop(false) // the one beside Still: what it started runs on, under the system's
	lingers := false
	if me, err := user.Current(); err == nil {
		_, err = os.Stat(filepath.Join(lingering, me.Username))
		lingers = err == nil
	}
	if s.rewrite(); !s.atBoot() || systemctl("enable", bootUnit) != nil || !lingers && linger(true) != nil {
		s.unboot()
		s.up(cloud)
		return errBoot
	}
	if !lingers { // Still's doing, so Still's to undo
		os.WriteFile(filepath.Join(s.dir, "linger"), nil, 0o600)
	}
	return s.up(cloud)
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
	s.mu.Lock()
	s.asked = time.Time{}
	s.mu.Unlock()
}

// endOwn ends what the server started: stopped by the system, it leaves that running.
func (s *server) endOwn() {
	if m, err := runs.New(filepath.Join(s.dir, "runs"), s.program("still-worker")); err == nil {
		endRuns(m)
	}
}
