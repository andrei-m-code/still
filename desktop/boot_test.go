package main

import (
	"os"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Sharing from startup hands the server to the system: Still's own stops, a service of the user's is written,
// switched on and kept through logouts, and from then on Still only starts and stops that. Taken back, the server
// runs beside Still again and nothing of the service is left.
func TestShareFromStartup(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the stand-in is a shell script")
	}
	me, err := user.Current()
	if err != nil {
		t.Skip("nobody to linger")
	}
	var asked []string
	active := false
	realCtl, realLogin, realLinger := systemctl, loginctl, lingering
	t.Cleanup(func() { systemctl, loginctl, lingering = realCtl, realLogin, realLinger })
	systemctl = func(args ...string) error {
		switch args[0] {
		case "is-active":
			if !active {
				return os.ErrNotExist
			}
			return nil
		case "start", "restart":
			active = true
		case "stop", "disable":
			active = false
		}
		asked = append(asked, strings.Join(args, " "))
		return nil
	}
	loginctl = func(args ...string) error { asked = append(asked, "loginctl "+strings.Join(args, " ")); return nil }
	lingering = t.TempDir()
	said := func() string { got := strings.Join(asked, ", "); asked = nil; return got }

	// A build is here already, and Still Cloud doesn't answer: the one that is here will do.
	data, nowhere := filepath.Join(t.TempDir(), `My Still $1 100%`), "http://127.0.0.1:1"
	bin := filepath.Join(data, "server", "bin")
	os.MkdirAll(bin, 0o700)
	os.WriteFile(filepath.Join(bin, "still-server"), []byte(standIn), 0o755)
	os.WriteFile(filepath.Join(bin, "still-worker"), []byte("#!/bin/sh\n"), 0o755)
	read := func(name string) string {
		raw, _ := os.ReadFile(filepath.Join(data, "server", name))
		return string(raw)
	}
	soon := func(what string, ok func() bool) {
		t.Helper()
		for i := 0; !ok(); i++ {
			if i == 250 {
				t.Fatalf("it never happened: %s", what)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	units := filepath.Join(t.TempDir(), "systemd", "user")
	open := func() *server {
		s := newServer(data)
		s.units = units
		return s
	}
	s := open()
	defer func() { s.unboot(); s.leave(false) }()

	// Nothing to share until this computer is linked, and nowhere but where the system has such services.
	if s.canBoot() || s.setBoot(true, nowhere) != errBoot || s.atBoot() {
		t.Error("a computer that isn't linked shares from startup")
	}
	os.WriteFile(filepath.Join(data, "server", "cloud.json"), []byte(`{"computer":"one"}`), 0o600)
	if elsewhere := newServer(data); elsewhere.canBoot() || elsewhere.setBoot(true, nowhere) != errBoot {
		t.Error("it is offered where the system has no such service")
	}
	quoted := newServer(filepath.Join(t.TempDir(), `my "own"`))
	quoted.units = filepath.Join(t.TempDir(), "user")
	os.MkdirAll(quoted.dir, 0o700)
	os.WriteFile(filepath.Join(quoted.dir, "cloud.json"), []byte(`{"computer":"one"}`), 0o600)
	if quoted.canBoot() || quoted.setBoot(true, nowhere) != errBoot {
		t.Error("it is offered for a folder systemd takes no program from")
	}
	if !s.canBoot() {
		t.Fatal("linked, it isn't offered")
	}
	s.start(nowhere)
	soon("it serves beside Still", func() bool { return read("args") != "" })
	said()

	// Switched on: the one beside Still stops and ends nothing, and the system's starts.
	if err := s.setBoot(true, nowhere); err != nil || !s.atBoot() || !s.on() {
		t.Fatalf("switched on: %v, at startup %v, on %v", err, s.atBoot(), s.on())
	}
	if got := read("said"); got != "gone\n" {
		t.Errorf("the one beside Still heard %q", got)
	}
	if got, want := said(), "daemon-reload, enable still-share.service, loginctl enable-linger, start still-share.service"; got != want {
		t.Errorf("the system was asked:\n%s, not\n%s", got, want)
	}
	unit, _ := os.ReadFile(filepath.Join(units, bootUnit))
	dir := strings.ReplaceAll(filepath.Join(data, "server"), "%", "%%")
	word := strings.ReplaceAll(dir, "$", "$$")
	for _, want := range []string{
		`ExecStart="` + dir + `/bin/still-server" serve --data "` + word + `" --listen none --app "` + filepath.Dir(word) + `"` + "\n",
		"ConditionPathExists=" + dir + "/bin/still-server\nConditionPathExists=!" + dir + "/off\n",
		"KillMode=process\n", "WantedBy=default.target\n",
	} {
		if !strings.Contains(string(unit), want) {
			t.Errorf("the service lacks %s:\n%s", want, unit)
		}
	}
	if strings.Contains(string(unit), "--with-app") {
		t.Error("the system's server would stop when its input closes")
	}
	if _, err := os.Stat(filepath.Join(data, "server", "linger")); err != nil {
		t.Error("that Still made its user linger isn't kept")
	}

	// It runs: asking again asks the system for nothing, and Still closing leaves it. Switched on twice is on.
	s.start(nowhere)
	s.quit()
	if got := said(); got != "" || !s.on() {
		t.Errorf("left alone, the system was asked %q, on %v", got, s.on())
	}
	if err := s.setBoot(true, nowhere); err != nil || !s.atBoot() || !s.on() {
		t.Errorf("switched on again: %v, at startup %v, on %v", err, s.atBoot(), s.on())
	}
	said()

	// Sharing switched off stops it, which holds for the next start of the computer too. Switched on, it starts.
	s.share(false, nowhere)
	if got := said(); got != "stop still-share.service" || s.on() || s.shared() {
		t.Errorf("sharing switched off asked %q, on %v", got, s.on())
	}
	s.start(nowhere)
	if s.on() {
		t.Error("it started though sharing is off")
	}
	s.share(true, nowhere)
	if got := said(); got != "start still-share.service" || !s.on() {
		t.Errorf("sharing switched on asked %q, on %v", got, s.on())
	}

	// Still opens again: what the system runs is left running, unless it was written by another build of Still.
	next := open()
	next.start(nowhere)
	if got := said(); got != "" {
		t.Errorf("opening Still asked the system %q", got)
	}
	os.WriteFile(filepath.Join(units, bootUnit), []byte("[Service]\nExecStart=/old\n"), 0o644)
	next = open()
	next.start(nowhere)
	if got := said(); got != "daemon-reload, restart still-share.service" {
		t.Errorf("a service written otherwise asked %q", got)
	}
	if now, _ := os.ReadFile(filepath.Join(units, bootUnit)); string(now) != string(unit) {
		t.Error("it wasn't written anew")
	}

	// Switched off: nothing of it is left, the user lingers no more, and the server runs beside Still again.
	os.Remove(filepath.Join(data, "server", "args"))
	if err := s.setBoot(false, nowhere); err != nil || s.atBoot() {
		t.Fatalf("switched off: %v, at startup %v", err, s.atBoot())
	}
	if got, want := said(), "disable --now still-share.service, daemon-reload, loginctl disable-linger"; got != want {
		t.Errorf("the system was asked:\n%s, not\n%s", got, want)
	}
	if _, err := os.Stat(filepath.Join(units, bootUnit)); err == nil {
		t.Error("the service is still there")
	}
	soon("it serves beside Still again", func() bool { return read("args") != "" })
	if got := read("args"); !s.on() || !strings.Contains(got, "--with-app") {
		t.Errorf("beside Still it runs %v, with %s", s.on(), got)
	}

	// A user who lingered before lingers after. And signing out leaves nothing shared from startup.
	os.WriteFile(filepath.Join(lingering, me.Username), nil, 0o644)
	if err := s.setBoot(true, nowhere); err != nil || !s.on() {
		t.Fatalf("switched on again: %v", err)
	}
	said()
	s.leave(true)
	if got, want := said(), "stop still-share.service, disable --now still-share.service, daemon-reload"; got != want || s.atBoot() || s.on() {
		t.Errorf("signing out asked:\n%s, not\n%s\nat startup %v, on %v", got, want, s.atBoot(), s.on())
	}
}

// The same with the system itself, on a Linux whose systemd may be changed for a moment (STILL_SYSTEMD=1, in a
// virtual machine): systemd takes the service as written, for a folder with every character that needs care,
// stopping it leaves what the server started, it doesn't start while sharing is off, and nothing is left behind.
// Never ask `systemd-analyze --user verify` about it: that takes the running systemd's own socket away.
func TestShareFromStartupOnSystemd(t *testing.T) {
	if os.Getenv("STILL_SYSTEMD") == "" {
		t.Skip("changes the system's services: STILL_SYSTEMD=1, on a Linux to try it on")
	}
	me, err := user.Current()
	cfg, err2 := os.UserConfigDir()
	if err != nil || err2 != nil {
		t.Fatal(err, err2)
	}
	user := func(args ...string) bool { return quietly("systemctl", append([]string{"--user"}, args...)...) == nil }
	lingers := func() bool { _, err := os.Stat(filepath.Join(lingering, me.Username)); return err == nil }
	alive := func(file string) bool {
		pid, _ := os.ReadFile(file)
		return len(pid) > 1 && quietly("kill", "-0", strings.TrimSpace(string(pid))) == nil
	}
	lingered := lingers()

	// The stand-in serves until it is told to go, beside something it started that has left it, as a session's
	// worker does.
	data, nowhere := filepath.Join(t.TempDir(), `My Still $1 100%`), "http://127.0.0.1:1"
	dir := filepath.Join(data, "server")
	os.MkdirAll(filepath.Join(dir, "bin"), 0o700)
	os.WriteFile(filepath.Join(dir, "bin", "still-server"), []byte("#!/bin/sh\n[ \"$1\" = serve ] || exit 0\necho \"$@\" > \"$3/args\"\nsetsid sleep 300 > /dev/null 2>&1 &\necho $! > \"$3/worker\"\nexec sleep 300\n"), 0o755)
	os.WriteFile(filepath.Join(dir, "bin", "still-worker"), []byte("#!/bin/sh\n"), 0o755)
	os.WriteFile(filepath.Join(dir, "cloud.json"), []byte(`{"computer":"one"}`), 0o600)
	args, worker := filepath.Join(dir, "args"), filepath.Join(dir, "worker")
	s := newServer(data)
	s.units = filepath.Join(cfg, "systemd", "user")
	t.Cleanup(func() {
		s.unboot()
		s.leave(false)
		if pid, _ := os.ReadFile(worker); len(pid) > 1 {
			quietly("kill", strings.TrimSpace(string(pid)))
		}
	})
	soon := func(what string, ok func() bool) {
		t.Helper()
		for i := 0; !ok(); i++ {
			if i == 250 {
				t.Fatalf("it never happened: %s", what)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	if !s.canBoot() {
		t.Fatal("this user's systemd doesn't answer")
	}

	if err := s.setBoot(true, nowhere); err != nil {
		t.Fatal("switched on: ", err)
	}
	soon("the system runs it", func() bool { return user("is-active", "--quiet", bootUnit) && alive(worker) })
	if got, _ := os.ReadFile(args); strings.TrimSpace(string(got)) != "serve --data "+dir+" --listen none --app "+data {
		t.Errorf("the system started it with %s", got)
	}
	if !user("is-enabled", "--quiet", bootUnit) || !lingers() || !s.on() {
		t.Errorf("enabled %v, lingering %v, on %v", user("is-enabled", "--quiet", bootUnit), lingers(), s.on())
	}

	// Still closing leaves it. Sharing switched off stops the server and not what it started, and holds.
	s.quit()
	if !user("is-active", "--quiet", bootUnit) {
		t.Error("it stopped when Still closed")
	}
	s.share(false, nowhere)
	os.Remove(args)
	if user("is-active", "--quiet", bootUnit) || !alive(worker) {
		t.Errorf("sharing off: the server runs %v, what it started lives %v", user("is-active", "--quiet", bootUnit), alive(worker))
	}
	user("start", bootUnit)
	time.Sleep(300 * time.Millisecond)
	if _, err := os.Stat(args); err == nil || user("is-active", "--quiet", bootUnit) {
		t.Error("the system started it though sharing is off")
	}
	s.share(true, nowhere)
	soon("sharing on starts it", func() bool { return user("is-active", "--quiet", bootUnit) })

	// Taken back, nothing of it is left, and it runs beside Still.
	if err := s.setBoot(false, nowhere); err != nil {
		t.Fatal("switched off: ", err)
	}
	if _, err := os.Stat(s.unit()); err == nil || user("is-enabled", "--quiet", bootUnit) || user("is-active", "--quiet", bootUnit) || lingers() != lingered {
		t.Errorf("left behind: the file %v, enabled %v, active %v, lingering %v (before: %v)", err == nil, user("is-enabled", "--quiet", bootUnit), user("is-active", "--quiet", bootUnit), lingers(), lingered)
	}
	soon("it runs beside Still", func() bool {
		got, _ := os.ReadFile(args)
		return s.on() && strings.Contains(string(got), "--with-app")
	})
}
