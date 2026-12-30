package runs

import (
	"bufio"
	"encoding/base64"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func windowsManager(t *testing.T) (*Manager, string) {
	t.Helper()
	p := os.Getenv("STILL_WORKER")
	if p == "" {
		t.Skip("set STILL_WORKER to a built still-session.exe")
	}
	dir, err := os.MkdirTemp("", "st-")
	if err != nil {
		t.Fatal(err)
	}
	m, err := New(dir, p)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { m.KillAll(); os.RemoveAll(dir) })
	return m, dir
}

type attached struct {
	t    *testing.T
	c    net.Conn
	r    *bufio.Reader
	seen strings.Builder
}

func attach(t *testing.T, m *Manager, id string) *attached {
	t.Helper()
	c, err := m.Dial(id)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	a := &attached{t: t, c: c, r: bufio.NewReader(c)}
	a.send('H', nil)
	return a
}

func (a *attached) send(typ byte, p []byte) {
	if _, err := a.c.Write(AppendFrame(nil, typ, p)); err != nil {
		a.t.Fatal(err)
	}
}

// until reads frames until one of the given type holds want.
func (a *attached) until(typ byte, want string) string {
	a.t.Helper()
	a.c.SetReadDeadline(time.Now().Add(10 * time.Second))
	for {
		got, p, err := ReadFrame(a.r)
		if err != nil {
			a.t.Fatalf("waiting for %c %q: %v\nseen: %q", typ, want, err, a.seen.String())
		}
		if got == 'o' || got == 'R' {
			a.seen.Write(p)
		}
		if typ == 'o' && got == 'o' && strings.Contains(a.seen.String(), want) {
			return a.seen.String()
		}
		if got == typ && typ != 'o' && strings.Contains(string(p), want) {
			return string(p)
		}
	}
}

func spawnCmd(t *testing.T, m *Manager, id string, argv ...string) Started {
	t.Helper()
	cwd := t.TempDir()
	t.Cleanup(m.KillAll) // before the folder is removed: a running program holds it
	s, err := m.Spawn(id, cwd, argv, 80, 24, os.Environ())
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestWindowsRunTakesInputResizesAndExits(t *testing.T) {
	m, _ := windowsManager(t)
	spawnCmd(t, m, "run1", "cmd.exe", "/q")
	a := attach(t, m, "run1")
	a.until('I', `"cols":80`)
	a.send('i', []byte("echo got-%STILL_RUN_ID%\r"))
	a.until('o', "got-run1")
	a.send('r', Size(100, 30))
	a.until('r', string(Size(100, 30)))
	a.send('i', []byte("exit 3\r"))
	a.until('x', "3 0")
	time.Sleep(300 * time.Millisecond)
	if st := m.Status("run1"); st.S != "exited" || st.Code != 3 {
		t.Fatalf("status %+v", st)
	}
	h := m.History("run1", 1<<20)
	raw, _ := base64.StdEncoding.DecodeString(h.B64)
	if !strings.Contains(string(raw), "got-run1") || h.Exit != "3 0" {
		t.Fatalf("history exit %q: %q", h.Exit, raw)
	}
}

func TestWindowsRunKeepsArgumentsWhole(t *testing.T) {
	m, _ := windowsManager(t)
	spawnCmd(t, m, "run2", "powershell.exe", "-NoProfile", "-Command", `Write-Output 'a "b" c\'; Start-Sleep 30`)
	attach(t, m, "run2").until('o', `a "b" c\`)
}

func TestWindowsRunIsInterruptedAndKilled(t *testing.T) {
	m, _ := windowsManager(t)
	spawnCmd(t, m, "run3", "cmd.exe", "/q")
	a := attach(t, m, "run3")
	a.send('i', []byte("ping -t 127.0.0.1\r"))
	a.until('o', "TTL=")
	if err := m.Signal("run3", 2); err != nil {
		t.Fatal(err)
	}
	a.until('o', "Control-C")
	a.send('i', []byte("echo still-here\r"))
	a.until('o', "still-here")
	if err := m.Signal("run3", 9); err != nil {
		t.Fatal(err)
	}
	a.until('x', "-1 9")
}

func TestWindowsRunClosesOnTerminate(t *testing.T) {
	m, _ := windowsManager(t)
	spawnCmd(t, m, "run4", "cmd.exe", "/q")
	a := attach(t, m, "run4")
	if err := m.Signal("run4", 15); err != nil {
		t.Fatal(err)
	}
	began := time.Now()
	a.c.SetReadDeadline(began.Add(60 * time.Second))
	for {
		typ, p, err := ReadFrame(a.r)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("%v %c %q", time.Since(began), typ, p)
		if typ == 'x' {
			break
		}
	}
}

func TestWindowsRunForwardsHooks(t *testing.T) {
	m, dir := windowsManager(t)
	spawnCmd(t, m, "run5", "cmd.exe", "/q")
	a := attach(t, m, "run5")
	a.until('I', `"v":1`)
	hook := exec.Command(m.Worker(), "hook")
	hook.Env = append(os.Environ(), "STILL_SOCK="+m.path("run5", "sock"))
	hook.Stdin = strings.NewReader(`{"hook_event_name":"SessionStart","session_id":"abc-123","cwd":"` + strings.ReplaceAll(dir, `\`, `\\`) + `"}`)
	if out, err := hook.CombinedOutput(); err != nil || len(out) != 0 {
		t.Fatalf("hook: %v %q", err, out)
	}
	a.until('e', `"event":"SessionStart"`)
	attach(t, m, "run5").until('I', `"claude":"abc-123"`)
}

func TestWindowsRunReportsAProgramThatIsNotThere(t *testing.T) {
	m, _ := windowsManager(t)
	_, err := m.Spawn("run6", t.TempDir(), []string{"no-such-program-here.exe"}, 80, 24, os.Environ())
	if err == nil || !strings.Contains(err.Error(), "cannot run") {
		t.Fatalf("got %v", err)
	}
}

func TestWindowsEnvironmentAndPrograms(t *testing.T) {
	e := NewEnv()
	env := e.For(false, map[string]string{"STILL_X": "1", "Term": "dumb"})
	terms := 0
	for _, kv := range env {
		if k, v, _ := strings.Cut(kv, "="); strings.EqualFold(k, "TERM") {
			terms++
			if v != "dumb" {
				t.Errorf("TERM is %q", v)
			}
		}
	}
	if terms != 1 {
		t.Errorf("TERM is set %d times, however it is written", terms)
	}
	if e.Which("cmd") == "" || e.Which(e.Shell) == "" || e.Which("no-such-program-here") != "" || e.Which(`..\cmd.exe`) != "" {
		t.Error("Which is wrong")
	}
	// An agent that was installed since this began isn't on its PATH yet.
	local := t.TempDir()
	t.Setenv("LOCALAPPDATA", local)
	t.Setenv("PATH", "")
	for name, at := range map[string]string{"codex": `Programs\OpenAI\Codex\bin\codex.exe`, "agy": `agy\bin\agy.exe`} {
		p := filepath.Join(local, at)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, nil, 0o755); err != nil {
			t.Fatal(err)
		}
		if got := e.Which(name); got != p {
			t.Errorf("%s is at %q, found %q", name, p, got)
		}
	}
}

// What the app asks for is said as for a Unix shell.
func TestWindowsTakesTheAppsWords(t *testing.T) {
	for _, c := range []struct{ argv, want []string }{
		{[]string{"C:/p/pwsh.exe", "-l"}, []string{`C:\p\pwsh.exe`, "-NoLogo"}},
		{[]string{"C:/p/powershell.exe", "-c", "npm run dev"}, []string{`C:\p\powershell.exe`, "-NoLogo", "-Command", "npm run dev"}},
		{[]string{"C:/p/claude.exe", "-c"}, []string{`C:\p\claude.exe`, "-c"}},
	} {
		if got, err := forWindows(c.argv); err != nil || !reflect.DeepEqual(got, c.want) {
			t.Errorf("%q: %q, %v", c.argv, got, err)
		}
	}
	if _, err := forWindows([]string{`C:\p\codex.cmd`}); err == nil {
		t.Error("a batch launcher was taken")
	}
}

// An npm launcher is read for what it starts, so nothing of a session's words goes through cmd.exe.
func TestLaunchReadsNpmShims(t *testing.T) {
	dir := t.TempDir()
	write := func(name, text string) string {
		p := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(strings.ReplaceAll(text, "\n", "\r\n")), 0o700); err != nil {
			t.Fatal(err)
		}
		return p
	}
	script := write(`node_modules\codex\bin\codex.js`, "")
	exe := write(`node_modules\claude\bin\claude.exe`, "")
	node := write(`node.exe`, "")
	const head = "@ECHO off\nGOTO start\n:find_dp0\nSET dp0=%~dp0\nEXIT /b\n:start\nSETLOCAL\nCALL :find_dp0\n"
	const prog = "\nIF EXIST \"%dp0%\\node.exe\" (\n  SET \"_prog=%dp0%\\node.exe\"\n) ELSE (\n  SET \"_prog=node\"\n  SET PATHEXT=%PATHEXT:;.JS;=;%\n)\n\n" +
		"endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\" "
	for name, c := range map[string]struct {
		text string
		want []string
	}{
		"script":  {head + prog + " \"%dp0%\\node_modules\\codex\\bin\\codex.js\" %*\n", []string{node, script}},
		"flags":   {head + prog + "--no-warnings \"%dp0%\\node_modules\\codex\\bin\\codex.js\" %*\n", []string{node, "--no-warnings", script}},
		"program": {head + "\"%dp0%\\node_modules\\claude\\bin\\claude.exe\"   %*\n", []string{exe}},
		"older": {"@IF EXIST \"%~dp0\\node.exe\" (\n  \"%~dp0\\node.exe\"  \"%~dp0\\node_modules\\codex\\bin\\codex.js\" %*\n) ELSE (\n  @SETLOCAL\n" +
			"  @SET PATHEXT=%PATHEXT:;.JS;=;%\n  node  \"%~dp0\\node_modules\\codex\\bin\\codex.js\" %*\n)\n", []string{node, script}},
		"own-variable": {head + "@SET NODE_ENV=production\n" + prog + " \"%dp0%\\node_modules\\codex\\bin\\codex.js\" %*\n", nil},
		"not-npm":      {"@echo off\nnode thing.js %*\n", nil},
		"elsewhere":    {head + "\"C:\\Windows\\System32\\cmd.exe\" /c calc %*\n", nil},
		"gone":         {head + prog + " \"%dp0%\\node_modules\\gone.js\" %*\n", nil},
	} {
		got, err := Launch(write(name+".cmd", c.text))
		if c.want == nil && err == nil || c.want != nil && (err != nil || !reflect.DeepEqual(got, c.want)) {
			t.Errorf("%s: %q, %v; want %q", name, got, err, c.want)
		}
	}
	if got, err := Launch(exe); err != nil || !reflect.DeepEqual(got, []string{exe}) {
		t.Errorf("a program: %q, %v", got, err)
	}
}

// The shim as npm writes it today starts under a worker, with its arguments whole.
func TestWindowsRunStartsAnNpmShim(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node is not installed")
	}
	writer := filepath.Join(filepath.Dir(node), "node_modules", "npm", "node_modules", "cmd-shim")
	if _, err := os.Stat(writer); err != nil {
		t.Skip("npm's cmd-shim is not beside node")
	}
	dir := t.TempDir()
	script := filepath.Join(dir, "lib", "say.js")
	os.MkdirAll(filepath.Dir(script), 0o700)
	os.WriteFile(script, []byte("#!/usr/bin/env node\nconsole.log(process.argv.slice(2).join('|')); setTimeout(() => {}, 30000)\n"), 0o700)
	shim := filepath.Join(dir, "say")
	if out, err := exec.Command(node, "-e", "require(process.argv[1])(process.argv[2], process.argv[3])", writer, script, shim).CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	got, err := Launch(shim + ".cmd")
	if err != nil || len(got) != 2 || got[1] != script {
		t.Fatalf("%q, %v", got, err)
	}
	m, _ := windowsManager(t)
	spawnCmd(t, m, "run6", shim+".cmd", `{"a":"b c"}`, "%PATH%", "x&y^z")
	attach(t, m, "run6").until('o', `{"a":"b c"}|%PATH%|x&y^z`)
}
