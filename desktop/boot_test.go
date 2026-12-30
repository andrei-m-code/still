package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// Started as Still is with the computer, the test program is a Still with no window: what the tests below run in
// place of `still --background`, with a beat of their own.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == bootFlag {
		if beat, err := time.ParseDuration(os.Getenv("STILL_TEST_BEAT")); err == nil {
			bootBeat, bootLook, bootAgain = beat, 4*beat, 2*beat
		}
		h, err := newHost(newOutbox())
		if err != nil {
			fail(err)
		}
		h.background()
		return
	}
	os.Exit(m.Run())
}

func soon(t *testing.T, within time.Duration, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(within); !ok(); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("it never happened: %s", what)
		}
	}
}

// Starting Still with the computer is a service of the user's that runs Still itself, switched on and kept through
// logouts. A Still with a window has the system start that one again, to wait for it, and closing leaves what others
// started for it. Taken back, or with the account gone, nothing of the service is left.
func TestShareFromStartup(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the stand-in is a shell script")
	}
	me, err := user.Current()
	if err != nil {
		t.Skip("nobody to linger")
	}
	var asked []string
	realCtl, realLogin, realLinger := systemctl, loginctl, lingering
	t.Cleanup(func() { systemctl, loginctl, lingering = realCtl, realLogin, realLinger })
	systemctl = func(args ...string) error { asked = append(asked, strings.Join(args, " ")); return nil }
	loginctl = func(args ...string) error { asked = append(asked, "loginctl "+strings.Join(args, " ")); return nil }
	lingering = t.TempDir()
	said := func() string { got := strings.Join(asked, ", "); asked = nil; return got }

	// A build of the server is here already, and Still Cloud doesn't answer: the one that is here will do.
	data, nowhere := t.TempDir(), "http://127.0.0.1:1"
	bin := filepath.Join(data, "server", "bin")
	os.MkdirAll(bin, 0o700)
	os.WriteFile(filepath.Join(bin, "still-cloud-connector"), []byte(standIn), 0o755)
	os.WriteFile(filepath.Join(bin, "still-session"), []byte("#!/bin/sh\n"), 0o755)
	read := func(name string) string {
		raw, _ := os.ReadFile(filepath.Join(data, "server", name))
		return string(raw)
	}
	units, still := filepath.Join(t.TempDir(), "systemd", "user"), filepath.Join(t.TempDir(), "My Still $1 100%", "still")
	open := func() *server {
		s := newServer(data)
		s.units, s.still = units, still
		return s
	}
	s := open()

	// Not until this computer is linked, and nowhere but where the system has such services and takes the program.
	if s.canBoot() || s.setBoot(true) != errBoot || s.atBoot() {
		t.Error("a computer that isn't linked shares from startup")
	}
	os.WriteFile(filepath.Join(data, "server", "cloud.json"), []byte(`{"computer":"one"}`), 0o600)
	if elsewhere := newServer(data); elsewhere.canBoot() || elsewhere.setBoot(true) != errBoot {
		t.Error("it is offered where the system has no such service")
	}
	quoted := open()
	quoted.still = `/opt/my "own"/still`
	if quoted.canBoot() || quoted.setBoot(true) != errBoot {
		t.Error("it is offered for a program systemd doesn't take")
	}
	if !s.canBoot() {
		t.Fatal("linked, it isn't offered")
	}
	said()

	// Switched on: the service is Still itself, started now and with the computer.
	if err := s.setBoot(true); err != nil || !s.atBoot() {
		t.Fatalf("switched on: %v, at startup %v", err, s.atBoot())
	}
	if got, want := said(), "daemon-reload, enable --now still.service, loginctl enable-linger"; got != want {
		t.Errorf("the system was asked:\n%s, not\n%s", got, want)
	}
	unit, _ := os.ReadFile(filepath.Join(units, bootUnit))
	program := strings.ReplaceAll(still, "%", "%%")
	for _, want := range []string{
		`ExecStart="` + program + `" --background` + "\n", "ConditionPathExists=" + program + "\n",
		"Restart=always\n", "KillMode=process\n", "WantedBy=default.target\n",
	} {
		if !strings.Contains(string(unit), want) {
			t.Errorf("the service lacks %s:\n%s", want, unit)
		}
	}
	if _, err := os.Stat(filepath.Join(data, "server", "linger")); err != nil {
		t.Error("that Still made its user linger isn't kept")
	}

	// A Still with a window opens: it holds the lock, and the other is started again to wait for it, once. A service
	// that another version of Still wrote is written anew first.
	w := open()
	w.alone()
	w.alone()
	if got := said(); got != "restart still.service" || w.lock == nil {
		t.Errorf("opening asked the system %q, the lock held: %v", got, w.lock != nil)
	}
	waited := make(chan struct{})
	go func() {
		if f := hold(w.window()); f != nil {
			f.Close()
		}
		close(waited)
	}()
	select {
	case <-waited:
		t.Fatal("the lock held nobody back")
	case <-time.After(150 * time.Millisecond):
	}
	w.lock.Close()
	select {
	case <-waited:
	case <-time.After(5 * time.Second):
		t.Fatal("let go of, the lock still held")
	}
	os.WriteFile(filepath.Join(units, bootUnit), []byte("[Service]\nExecStart=/old\n"), 0o644)
	w = open()
	w.alone()
	if now, _ := os.ReadFile(filepath.Join(units, bootUnit)); said() != "daemon-reload, restart still.service" || string(now) != string(unit) {
		t.Errorf("a service written otherwise is now:\n%s", now)
	}

	// It runs this computer's server itself, as ever. Closing ends nothing others started: the other Still goes on.
	w.start(nowhere)
	soon(t, 5*time.Second, "it serves beside Still", func() bool { return read("args") != "" })
	if got := read("args"); !strings.Contains(got, "--with-app") {
		t.Errorf("beside Still it runs with %s", got)
	}
	w.quit()
	if got := read("said"); got != "gone\n" || !w.atBoot() || said() != "" {
		t.Errorf("closing, the server heard %q", got)
	}
	w.lock.Close()

	// Switched off: nothing of it is left, the user lingers no more, and closing ends what others started again.
	w = open()
	if err := w.setBoot(false); err != nil || w.atBoot() {
		t.Fatalf("switched off: %v, at startup %v", err, w.atBoot())
	}
	if got, want := said(), "disable --now still.service, daemon-reload, loginctl disable-linger"; got != want {
		t.Errorf("the system was asked:\n%s, not\n%s", got, want)
	}
	if left, _ := filepath.Glob(filepath.Join(units, "*")); len(left) > 0 {
		t.Errorf("left behind: %v", left)
	}
	os.Remove(filepath.Join(data, "server", "args"))
	w.start(nowhere)
	soon(t, 5*time.Second, "it serves beside Still", func() bool { return read("args") != "" })
	w.quit()
	if got := read("said"); got != "end\ngone\n" || said() != "" {
		t.Errorf("closing with nothing to go on, the server heard %q", got)
	}
	w.lock.Close()

	// A user who lingered before lingers after. And with the account gone, Still isn't started with the computer.
	os.WriteFile(filepath.Join(lingering, me.Username), nil, 0o644)
	w = open()
	if err := w.setBoot(true); err != nil {
		t.Fatal("switched on again: ", err)
	}
	if got, want := said(), "daemon-reload, enable --now still.service"; got != want {
		t.Errorf("the system was asked:\n%s, not\n%s", got, want)
	}
	w.leave(true)
	if got, want := said(), "disable --now still.service, daemon-reload"; got != want || w.atBoot() {
		t.Errorf("leaving asked:\n%s, not\n%s\nat startup %v", got, want, w.atBoot())
	}
}

// still-cloud-connector for a Still with no window: it notes each start with its build, serves until its input closes,
// noting what that says, and leaves something running that it started, as a session's worker is.
func serving(build string) string {
	return "#!/bin/sh\n[ \"$1\" = serve ] || exit 0\necho \"" + build + " $@\" >> \"$3/starts\"\necho $$ >> \"$3/servers\"\n" +
		"(sleep 300 > /dev/null 2>&1 &\necho $! >> \"$3/workers\")\ncat >> \"$3/said\"\necho gone >> \"$3/said\"\n"
}

func tarred(files map[string]string) []byte {
	var out bytes.Buffer
	gz := gzip.NewWriter(&out)
	tw := tar.NewWriter(gz)
	for name, body := range files {
		tw.WriteHeader(&tar.Header{Name: name, Mode: 0o755, Size: int64(len(body)), Typeflag: tar.TypeReg})
		tw.Write([]byte(body))
	}
	tw.Close()
	gz.Close()
	return out.Bytes()
}

// A place for a Still with no window: the test program as `still` in a folder of its own, which a new version can be
// put into, a data folder with a sign-in and a linked computer, and a Still Cloud and releases to fetch from.
type nowhere struct {
	t              *testing.T
	app, data, dir string // the program's folder, the data folder, and the server's in it
	env            []string
	mu             sync.Mutex
	server         []byte // the build Still Cloud gives,
	release        string // and the version of Still that is out
}

// newVersion is what a release has for `still`: it notes that it ran, and stays.
func (n *nowhere) newVersion() string {
	return "#!/bin/sh\necho \"new $@\" >> '" + filepath.Join(n.app, "ran") + "'\nexec sleep 300\n"
}

func newNowhere(t *testing.T) *nowhere {
	n := &nowhere{t: t, release: version, server: tarred(map[string]string{"still-cloud-connector": serving("one"), "still-session": "#!/bin/sh\n"})}
	short, err := os.MkdirTemp("/tmp", "still-") // a session's socket has room for a short path only
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(short) })
	n.app, n.data = filepath.Join(t.TempDir(), "My Still $1 100%"), filepath.Join(short, "data")
	n.dir = filepath.Join(n.data, "server")
	os.MkdirAll(n.app, 0o755)
	os.MkdirAll(n.dir, 0o700)
	n.install()
	os.WriteFile(filepath.Join(n.app, "still-session"), []byte("#!/bin/sh\n"), 0o755)

	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	public, _ := key.PublicKey.Bytes()
	kind := runtime.GOOS + "-" + runtime.GOARCH
	if runtime.GOOS == "darwin" {
		kind = "darwin-universal"
	}
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n.mu.Lock()
		defer n.mu.Unlock()
		app := tarred(map[string]string{"still": n.newVersion(), "still-session": "#!/bin/sh\n"})
		sums := fmt.Sprintf("%x  Still-%s-linux-%s.tar.gz\n", sha256.Sum256(app), n.release, runtime.GOARCH)
		switch r.URL.Path {
		case "/download/SHA256SUMS":
			fmt.Fprintf(w, "%x  still-cloud-connector-1.2-%s.tar.gz\n", sha256.Sum256(n.server), kind)
		case "/download/still-cloud-connector-1.2-" + kind + ".tar.gz":
			w.Write(n.server)
		case "/releases/SHA256SUMS":
			io.WriteString(w, sums)
		case "/releases/SHA256SUMS.sig":
			sum := sha256.Sum256([]byte(sums))
			signature, _ := ecdsa.SignASN1(rand.Reader, key, sum[:])
			w.Write(signature)
		case "/releases/Still-" + n.release + "-linux-" + runtime.GOARCH + ".tar.gz":
			w.Write(app)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(web.Close)
	os.WriteFile(filepath.Join(n.data, "cloud.json"), []byte(`{"url":"`+web.URL+`","token":"secret"}`), 0o600)
	os.WriteFile(filepath.Join(n.dir, "cloud.json"), []byte(`{"computer":"one"}`), 0o600)
	os.WriteFile(filepath.Join(n.dir, "listed"), []byte(mark("secret")), 0o600)
	n.env = []string{
		"STILL_DATA_DIR=" + n.data, "STILL_HIDDEN=1", "STILL_TEST_BEAT=50ms",
		"STILL_RELEASES=" + web.URL + "/releases", "STILL_RELEASES_KEY=" + base64.StdEncoding.EncodeToString(public),
	}
	t.Cleanup(func() {
		for _, pid := range append(n.lines("workers"), n.lines("servers")...) {
			exec.Command("kill", pid).Run()
		}
	})
	return n
}

// install puts the test program there as Still, in a file of its own.
func (n *nowhere) install() {
	n.t.Helper()
	me, err := os.Executable()
	if err != nil {
		n.t.Fatal(err)
	}
	program, err := os.ReadFile(me)
	if err != nil {
		n.t.Fatal(err)
	}
	next := filepath.Join(n.app, "still.next")
	if os.WriteFile(next, program, 0o755) != nil || os.Rename(next, filepath.Join(n.app, "still")) != nil {
		n.t.Fatal("the test program couldn't be put there as Still")
	}
}

func (n *nowhere) set(change func()) {
	n.mu.Lock()
	defer n.mu.Unlock()
	change()
}

func (n *nowhere) lines(file string) []string {
	raw, _ := os.ReadFile(filepath.Join(n.dir, file))
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	return strings.Split(strings.TrimSpace(string(raw)), "\n")
}

func (n *nowhere) last(file string) string {
	if all := n.lines(file); len(all) > 0 {
		return all[len(all)-1]
	}
	return ""
}

func alive(pid string) bool { return pid != "" && exec.Command("kill", "-0", pid).Run() == nil }

// Still with no window is this computer on Still Cloud by itself: its server comes back when it ends, a newer build
// of it takes its place, a Still with a window is waited for, and a newer Still takes this one's place, unless
// Settings says not to. Whatever of it stops, what the server started runs on.
func TestStillWithNoWindow(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the stand-ins are shell scripts")
	}
	n := newNowhere(t)
	var running []*exec.Cmd
	start := func() (*exec.Cmd, chan error) {
		cmd := exec.Command(filepath.Join(n.app, "still"), bootFlag)
		cmd.Env = append(os.Environ(), n.env...)
		if log, err := os.OpenFile(filepath.Join(n.data, "still.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
			cmd.Stderr = log
			defer log.Close()
		}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		running = append(running, cmd)
		over := make(chan error, 1)
		go func() { over <- cmd.Wait() }()
		return cmd, over
	}
	t.Cleanup(func() {
		for _, cmd := range running {
			cmd.Process.Kill()
		}
		if said, _ := os.ReadFile(filepath.Join(n.data, "still.log")); t.Failed() && len(said) > 0 {
			t.Logf("it said:\n%s", said)
		}
		if said, _ := os.ReadFile(filepath.Join(n.dir, "server.log")); t.Failed() && len(said) > 0 {
			t.Logf("its server said:\n%s", said)
		}
	})
	gone := func(what string, over chan error) {
		t.Helper()
		select {
		case err := <-over:
			if err != nil {
				t.Errorf("%s: it ended with %v", what, err)
			}
		case <-time.After(10 * time.Second):
			t.Fatalf("it never ended: %s", what)
		}
	}
	starts := func() int { return len(n.lines("starts")) }

	// It serves, as the Still with a window does. A server that ends is started again.
	still, over := start()
	soon(t, 10*time.Second, "it serves", func() bool { return starts() == 1 && len(n.lines("workers")) == 1 })
	if got, want := n.last("starts"), "one serve --data "+n.dir+" --listen none --with-app --app "+n.data; got != want {
		t.Errorf("the server was started with\n%s, not\n%s", got, want)
	}
	first := n.last("workers")
	exec.Command("kill", n.last("servers")).Run()
	soon(t, 10*time.Second, "a server that ended is started again", func() bool { return starts() == 2 && len(n.lines("servers")) == 2 })

	// A newer build of the server takes its place, with nobody there. What the old one started runs on.
	n.set(func() {
		n.server = tarred(map[string]string{"still-cloud-connector": serving("two"), "still-session": "#!/bin/sh\n"})
	})
	soon(t, 10*time.Second, "the newer server runs", func() bool {
		return strings.HasPrefix(n.last("starts"), "two serve ") && len(n.lines("servers")) == starts() && len(n.lines("workers")) == starts()
	})
	if !alive(first) || strings.Contains(strings.Join(n.lines("said"), " "), "end") {
		t.Errorf("for a newer server, what the old one started lives: %v, and it heard %v", alive(first), n.lines("said"))
	}

	// A Still with a window opens: it holds the lock, and the system stops this one and starts it again, which then
	// waits. With the window gone, in whatever way, it serves.
	lock := hold(filepath.Join(n.data, "window.lock"))
	if lock == nil {
		t.Fatal("no lock")
	}
	was := starts()
	still.Process.Signal(syscall.SIGTERM)
	gone("told to stop", over)
	if alive(n.last("servers")) || !alive(n.last("workers")) || strings.Contains(strings.Join(n.lines("said"), " "), "end") {
		t.Errorf("stopped, its server lives: %v, what that started: %v, and it heard %v", alive(n.last("servers")), alive(n.last("workers")), n.lines("said"))
	}
	still, over = start()
	time.Sleep(500 * time.Millisecond)
	if starts() != was {
		t.Error("it served beside a Still with a window")
	}
	still.Process.Signal(syscall.SIGTERM) // and while it waits it goes at once
	select {
	case <-over:
	case <-time.After(10 * time.Second):
		t.Fatal("told to stop while it waits, it stayed")
	}
	_, over = start()
	time.Sleep(300 * time.Millisecond)
	lock.Close()
	soon(t, 10*time.Second, "it serves once the window is gone", func() bool { return starts() == was+1 && len(n.lines("servers")) == was+1 })

	// A newer Still is out. With Update automatically off it is left alone.
	os.WriteFile(filepath.Join(n.data, "workspace.json"), []byte(`{"settings":{"updates":false}}`), 0o600)
	n.set(func() { n.release = "99.0.0" })
	time.Sleep(600 * time.Millisecond)
	select {
	case err := <-over:
		t.Fatal("with updates off it ended: ", err)
	default:
	}
	// Otherwise it takes this one's place, and this one ends for the system to start that.
	os.WriteFile(filepath.Join(n.data, "workspace.json"), []byte(`{"settings":{}}`), 0o600)
	gone("a newer Still is here", over)
	if now, _ := os.ReadFile(filepath.Join(n.app, "still")); string(now) != n.newVersion() {
		t.Errorf("the newer Still isn't in its place: %d bytes there", len(now))
	}
	if left, _ := filepath.Glob(filepath.Join(n.app, ".update")); len(left) > 0 || alive(n.last("servers")) || !alive(first) {
		t.Errorf("after it: left %v, its server lives %v, what the first started %v", left, alive(n.last("servers")), alive(first))
	}

	// One that somebody else put there (the Still with a window, as it closed) is noticed just so.
	n.set(func() { n.release = version })
	n.install()
	was = starts()
	_, over = start()
	soon(t, 10*time.Second, "it serves again", func() bool { return starts() == was+1 })
	n.install()
	gone("another Still is in its place", over)
}

// The same with the system itself, on a Linux whose systemd may be changed for a moment (STILL_SYSTEMD=1, in a
// virtual machine): systemd takes the service as written, for a program whose path needs care, a Still with a window
// is waited for and then followed, a newer Still is started by the system with nobody there, and nothing is left
// behind. Never ask `systemd-analyze --user verify` about it: that takes the running systemd's own socket away.
func TestShareFromStartupOnSystemd(t *testing.T) {
	if os.Getenv("STILL_SYSTEMD") == "" {
		t.Skip("changes the system's services: STILL_SYSTEMD=1, on a Linux to try it on")
	}
	me, err := user.Current()
	cfg, err2 := os.UserConfigDir()
	if err != nil || err2 != nil {
		t.Fatal(err, err2)
	}
	system := func(args ...string) bool { return quietly("systemctl", append([]string{"--user"}, args...)...) == nil }
	lingers := func() bool { _, err := os.Stat(filepath.Join(lingering, me.Username)); return err == nil }
	lingered := lingers()

	// What the system starts sets the scene for the test program, and then is it.
	n := newNowhere(t)
	starter := filepath.Join(n.app, "start")
	os.WriteFile(starter, []byte("#!/bin/sh\nexport '"+strings.Join(n.env, "' '")+"'\nexec '"+filepath.Join(n.app, "still")+"' \"$@\"\n"), 0o755)
	open := func() *server {
		s := newServer(n.data)
		s.units, s.still = filepath.Join(cfg, "systemd", "user"), starter
		return s
	}
	t.Cleanup(func() { open().unboot() })
	starts := func() int { return len(n.lines("starts")) }
	_, back := cutOff(t, n) // a session of this computer's own, which was running when it went down
	quiet := func(what string, was int) {
		t.Helper()
		if time.Sleep(700 * time.Millisecond); starts() != was {
			t.Errorf("%s: it served, %v", what, n.lines("starts"))
		}
	}

	// Switched on from a Still with a window: the system runs the other, which waits for this one.
	w := open()
	if !w.canBoot() {
		t.Fatal("this user's systemd doesn't answer")
	}
	w.alone()
	if err := w.setBoot(true); err != nil {
		t.Fatal("switched on: ", err)
	}
	if !system("is-active", "--quiet", bootUnit) || !system("is-enabled", "--quiet", bootUnit) || !lingers() {
		t.Errorf("active %v, enabled %v, lingering %v", system("is-active", "--quiet", bootUnit), system("is-enabled", "--quiet", bootUnit), lingers())
	}
	quiet("beside a Still with a window", 0)

	// The window closes, in whatever way: the other serves.
	w.lock.Close()
	soon(t, 10*time.Second, "it serves once the window is gone", func() bool { return starts() == 1 && alive(n.last("workers")) })
	first := n.last("workers")
	if back != nil {
		soon(t, 15*time.Second, "the session that was cut off is back, with no window", back)
	}

	// A window opens again: the system starts the other again, whose server goes and leaves what it started.
	w = open()
	w.alone()
	if alive(n.last("servers")) || !alive(first) || strings.Contains(strings.Join(n.lines("said"), " "), "end") || !system("is-active", "--quiet", bootUnit) {
		t.Errorf("with a window open, its server lives: %v, what that started: %v, it heard %v, and it waits: %v",
			alive(n.last("servers")), alive(first), n.lines("said"), system("is-active", "--quiet", bootUnit))
	}
	quiet("beside a Still with a window again", 1)
	if back != nil && !back() {
		t.Error("the session it brought back went when a window opened")
	}
	w.lock.Close()
	soon(t, 10*time.Second, "it serves again", func() bool { return starts() == 2 })

	// A newer Still is out, and nobody is there: it takes this one's place, and the system starts it.
	n.set(func() { n.release = "99.0.0" })
	ran := func() string {
		raw, _ := os.ReadFile(filepath.Join(n.app, "ran"))
		return strings.TrimSpace(string(raw))
	}
	soon(t, 30*time.Second, "the system runs the newer Still", func() bool { return ran() == "new "+bootFlag && system("is-active", "--quiet", bootUnit) })
	if !alive(first) || back != nil && !back() {
		t.Error("what ran before the newer Still is gone")
	}

	// Taken back, nothing of it is left.
	w = open()
	w.alone()
	if err := w.setBoot(false); err != nil {
		t.Fatal("switched off: ", err)
	}
	left, _ := filepath.Glob(filepath.Join(w.units, "still*"))
	if len(left) > 0 || system("is-enabled", "--quiet", bootUnit) || system("is-active", "--quiet", bootUnit) || lingers() != lingered {
		t.Errorf("left behind: %v, enabled %v, active %v, lingering %v (before: %v)", left, system("is-enabled", "--quiet", bootUnit), system("is-active", "--quiet", bootUnit), lingers(), lingered)
	}
	w.lock.Close()
}
