package runs

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

// worker finds a built still-session, or skips: these tests need the real thing.
func worker(t *testing.T) string {
	t.Helper()
	if p := os.Getenv("STILL_WORKER"); p != "" {
		return p
	}
	for _, p := range []string{"../../../build/still-session", "../../build/still-session"} {
		if abs, err := filepath.Abs(p); err == nil && Executable(abs) {
			return abs
		}
	}
	t.Skip("still-session is not built: run make build/still-session, or set STILL_WORKER")
	return ""
}

// short makes a folder with a path short enough for a socket, which a test's own temporary folder is not.
func short(t *testing.T) string {
	t.Helper()
	unixOnly(t)
	dir, err := os.MkdirTemp("/tmp", "still-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return dir
}

func record(typ byte, body []byte) []byte {
	h := make([]byte, recordHeader)
	h[0] = typ
	binary.LittleEndian.PutUint32(h[1:], uint32(len(body)))
	binary.LittleEndian.PutUint64(h[5:], 1700000000000)
	return append(h, body...)
}

func TestTailCutsOnARecordAndKeepsTheSize(t *testing.T) {
	var replay []byte
	replay = append(replay, record('r', Size(80, 24))...)
	replay = append(replay, record('o', bytes.Repeat([]byte("a"), 1000))...)
	replay = append(replay, record('r', Size(120, 40))...)
	replay = append(replay, record('o', bytes.Repeat([]byte("b"), 1000))...)
	last := record('o', []byte("the end"))
	replay = append(replay, last...)

	if out, cut := Tail(replay, len(replay)); cut || len(out) != len(replay) {
		t.Fatal("a replay that fits was cut")
	}
	out, cut := Tail(replay, 100)
	want := append(record('r', Size(120, 40)), last...)
	if !cut || !bytes.Equal(out, want) {
		t.Fatalf("cut %v, %d bytes; want the last size and the last record, %d bytes", cut, len(out), len(want))
	}
	if out, cut := Tail(replay[:len(replay)-3], 100); !cut || len(out) == 0 {
		t.Fatal("a torn last record broke the cut")
	}
}

func TestHistoryIsTheEndOfTheJournal(t *testing.T) {
	m := &Manager{dir: t.TempDir()}
	early := append(record('r', Size(80, 24)), record('o', bytes.Repeat([]byte("a"), 100<<10))...)
	late := append(record('r', Size(120, 40)), record('o', bytes.Repeat([]byte("b"), 1000))...)
	late = append(append(late, record('o', []byte("the end"))...), record('x', []byte("3 0 1700000000001"))...)
	torn := record('o', []byte("cut off while it was written"))[:20]
	os.WriteFile(filepath.Join(m.dir, "run1.log"), append(append(append([]byte{}, early...), late...), torn...), 0o600)

	whole := m.History("run1", 1<<20)
	if raw, _ := base64.StdEncoding.DecodeString(whole.B64); whole.Trunc || whole.Cols != 80 || whole.Rows != 24 || !bytes.Equal(raw, append(append([]byte{}, early...), late...)) {
		t.Errorf("the whole journal: cut %v, at %d by %d, %d bytes", whole.Trunc, whole.Cols, whole.Rows, len(raw))
	}
	if whole.Exit != "3 0 1700000000001" || whole.Last != 1700000000000 {
		t.Errorf("the whole journal ends with %q at %v", whole.Exit, whole.Last)
	}
	// The cut is where a record begins, and the size is the one in effect there.
	end := m.History("run1", len(late)+len(torn)-recordHeader-4)
	if raw, _ := base64.StdEncoding.DecodeString(end.B64); !end.Trunc || end.Cols != 120 || end.Rows != 40 || !bytes.Equal(raw, late[recordHeader+4:]) {
		t.Errorf("the end of it: cut %v, at %d by %d, %d bytes", end.Trunc, end.Cols, end.Rows, len(raw))
	}
	if end.Exit != whole.Exit || end.Last != whole.Last {
		t.Errorf("the end of it ends with %q at %v", end.Exit, end.Last)
	}
	if none := m.History("run1", 0); !none.Trunc || none.B64 != "" || none.Exit != whole.Exit {
		t.Errorf("nothing of it: %+v", none)
	}
	if h := m.History("run2", 1<<20); !h.None {
		t.Errorf("a run with no journal: %+v", h)
	}

	// The worker has started its journal over: the one before goes in front of the new one while that is short.
	os.WriteFile(filepath.Join(m.dir, "run3.log.1"), early, 0o600)
	os.WriteFile(filepath.Join(m.dir, "run3.log"), late, 0o600)
	both := m.History("run3", 1<<20)
	if raw, _ := base64.StdEncoding.DecodeString(both.B64); both.Trunc || both.Cols != 80 || !bytes.Equal(raw, append(append([]byte{}, early...), late...)) {
		t.Errorf("both journals: cut %v, at %d by %d, %d bytes", both.Trunc, both.Cols, both.Rows, len(raw))
	}
	inOld := m.History("run3", len(early)-recordHeader-4+len(late))
	if raw, _ := base64.StdEncoding.DecodeString(inOld.B64); !inOld.Trunc || inOld.Cols != 80 || !bytes.Equal(raw, append(append([]byte{}, early[recordHeader+4:]...), late...)) {
		t.Errorf("cut in the one before: cut %v, at %d by %d, %d bytes", inOld.Trunc, inOld.Cols, inOld.Rows, len(raw))
	}
	inNew := m.History("run3", len(late)-recordHeader-4)
	if raw, _ := base64.StdEncoding.DecodeString(inNew.B64); !inNew.Trunc || inNew.Cols != 120 || !bytes.Equal(raw, late[recordHeader+4:]) {
		t.Errorf("cut in the new one: cut %v, at %d by %d, %d bytes", inNew.Trunc, inNew.Cols, inNew.Rows, len(raw))
	}
	if inNew.Exit != whole.Exit {
		t.Errorf("it ends with %q", inNew.Exit)
	}
}

func TestDeleteTakesADeadSocketAndLeavesALiveOne(t *testing.T) {
	m := &Manager{dir: short(t)}
	dead, live := filepath.Join(m.dir, "dead.sock"), filepath.Join(m.dir, "live.sock")
	gone, err := net.Listen("unix", dead)
	if err != nil {
		t.Fatal(err)
	}
	gone.(*net.UnixListener).SetUnlinkOnClose(false) // as a worker that was killed leaves it
	gone.Close()
	l, err := net.Listen("unix", live)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	os.WriteFile(filepath.Join(m.dir, "dead.log"), nil, 0o600)
	m.Delete("dead")
	m.Delete("live")
	if _, err := os.Lstat(dead); err == nil {
		t.Error("a socket nobody answers on is still there")
	}
	if _, err := os.Lstat(filepath.Join(m.dir, "dead.log")); err == nil {
		t.Error("its journal is still there")
	}
	if _, err := os.Lstat(live); err != nil {
		t.Error("the socket of a worker that answers is gone")
	}
}

func TestSizes(t *testing.T) {
	if c, r, ok := ParseSize(Size(132, 43)); !ok || c != 132 || r != 43 {
		t.Fatalf("got %d by %d, %v", c, r, ok)
	}
	for _, bad := range [][]byte{nil, {1, 0, 1}, Size(1, 24), Size(80, 0), Size(2001, 24), Size(80, 1001)} {
		if _, _, ok := ParseSize(bad); ok {
			t.Errorf("%v passed as a size", bad)
		}
	}
}

func TestIDs(t *testing.T) {
	for id, want := range map[string]bool{"a1b2": true, "": false, "A1": false, "../x": false, "a b": false, strings.Repeat("a", 33): false} {
		if ValidID(id) != want {
			t.Errorf("ValidID(%q) = %v", id, !want)
		}
	}
}

func TestARunFromStartToEnd(t *testing.T) {
	m, err := New(short(t), worker(t))
	if err != nil {
		t.Fatal(err)
	}
	env := NewEnv()
	cwd := t.TempDir()
	if _, err := m.Spawn("run1", cwd, []string{"/bin/sh", "-c", "printf 'ready\\n'; read line; printf 'got %s\\n' \"$line\"; exit 3"}, 90, 30, env.For(false, map[string]string{"STILL_TEST": "1"})); err != nil {
		t.Fatal(err)
	}
	if got := m.Status("run1").S; got != "live" {
		t.Fatalf("status %q right after the start", got)
	}
	if live := m.Live(); len(live) != 1 || live[0] != "run1" {
		t.Fatalf("live runs: %v", live)
	}

	c, err := m.Dial("run1")
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(20 * time.Second))
	c.Write(AppendFrame(nil, 'H', nil))
	br := bufio.NewReader(c)
	var seen bytes.Buffer // everything the program printed, from the replay and after
	var info, exit []byte
	sent := false
	for exit == nil {
		typ, p, err := ReadFrame(br)
		if err != nil {
			t.Fatalf("after %q: %v", seen.String(), err)
		}
		switch typ {
		case 'I':
			info = p
		case 'R':
			for off := 0; off+recordHeader <= len(p); {
				n := int(binary.LittleEndian.Uint32(p[off+1:]))
				if p[off] == 'o' {
					seen.Write(p[off+recordHeader : off+recordHeader+n])
				}
				off += recordHeader + n
			}
		case 'o':
			seen.Write(p)
		case 'x':
			exit = p
		}
		if !sent && strings.Contains(seen.String(), "ready") {
			sent = true
			c.Write(AppendFrame(nil, 'i', []byte("hello\r")))
		}
	}
	if !bytes.Contains(info, []byte(`"cols":90`)) || !bytes.Contains(info, []byte(`"rows":30`)) || Fullscreen(info) {
		t.Errorf("info: %s", info)
	}
	if !strings.Contains(seen.String(), "got hello") {
		t.Errorf("the program printed %q", seen.String())
	}
	if !strings.HasPrefix(string(exit), "3 0") {
		t.Errorf("exit frame %q, want code 3", exit)
	}

	deadline := time.Now().Add(5 * time.Second)
	for m.Status("run1").S == "live" && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if st := m.Status("run1"); st.S != "exited" || st.Code != 3 || st.Ended == 0 {
		t.Fatalf("status after the end: %+v", st)
	}
	h := m.History("run1", 1<<20)
	raw, _ := base64.StdEncoding.DecodeString(h.B64)
	// A whole journal begins with the record of its first size, so the size before it is the default.
	if h.None || h.Trunc || !bytes.HasPrefix(raw, record('r', Size(90, 30))[:5]) || !bytes.Contains(raw, []byte("got hello")) || !strings.HasPrefix(h.Exit, "3 0") || h.Last == 0 {
		t.Errorf("history: %+v, %d bytes of records", History{Cols: h.Cols, Rows: h.Rows, Exit: h.Exit, Trunc: h.Trunc, None: h.None, Last: h.Last}, len(raw))
	}
	if small := m.History("run1", 20); !small.Trunc || small.Cols != 90 || small.Rows != 30 {
		t.Errorf("a history cut to 20 bytes: cut %v, at %d by %d", small.Trunc, small.Cols, small.Rows)
	}
	m.Delete("run1")
	if st := m.Status("run1"); st.S != "none" {
		t.Fatalf("status after deleting: %+v", st)
	}
}

func TestSignalEndsARun(t *testing.T) {
	m, err := New(short(t), worker(t))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.Spawn("run2", t.TempDir(), []string{"/bin/sh", "-c", "sleep 60"}, 80, 24, NewEnv().For(true, nil)); err != nil {
		t.Fatal(err)
	}
	if err := m.Signal("run2", 15); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for m.Status("run2").S == "live" && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if st := m.Status("run2"); st.S != "exited" || st.Sig != 15 {
		t.Fatalf("status: %+v", st)
	}
}

func TestWhatCannotStart(t *testing.T) {
	m, err := New(short(t), worker(t))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.Spawn("run3", "/no/such/folder", []string{"/bin/sh"}, 80, 24, nil); err == nil || !strings.Contains(err.Error(), "Workspace not found") {
		t.Errorf("a missing folder gave %v", err)
	}
	if _, err := m.Spawn("../x", t.TempDir(), []string{"/bin/sh"}, 80, 24, nil); err == nil {
		t.Error("a bad id was accepted")
	}
	if _, err := New(short(t), "/no/such/worker"); err == nil {
		t.Error("a missing worker went unnoticed")
	}
}

// unixOnly skips a test that runs sh. Windows has its own, in runs_windows_test.go.
func unixOnly(t *testing.T) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("Windows has tests of its own")
	}
}

// A shell that gave no answer is asked again, and the sessions started meanwhile get the usual places.
func TestAShellThatWasSlowIsAskedAgain(t *testing.T) {
	unixOnly(t)
	home := t.TempDir()
	shell := filepath.Join(home, "shell")
	os.WriteFile(shell, []byte("#!/bin/sh\n[ -f \"$HOME/ready\" ] || exit 1\nprintf '%s' "+marker+"\nFROM_SHELL=1 PATH=/from/shell exec /usr/bin/env -0\n"), 0o755)
	e := &Env{Shell: shell, Home: home, base: map[string]string{"HOME": home, "PATH": "/usr/bin:/bin"}}
	has := func(want string) bool {
		for _, kv := range e.For(false, nil) {
			if kv == want {
				return true
			}
		}
		return false
	}
	if has("FROM_SHELL=1") || !has("HOME="+home) || !strings.Contains(e.shellEnv()["PATH"], "/usr/local/bin") {
		t.Fatalf("with no answer from the shell: %v", e.For(false, nil))
	}
	os.WriteFile(filepath.Join(home, "ready"), nil, 0o600)
	if has("FROM_SHELL=1") {
		t.Fatal("the shell was asked again at once")
	}
	e.mu.Lock()
	e.asked = time.Now().Add(-2 * time.Minute)
	e.mu.Unlock()
	for deadline := time.Now().Add(10 * time.Second); !has("FROM_SHELL=1"); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the shell was never asked again")
		}
	}
	if !has("PATH=/from/shell") {
		t.Errorf("after its answer: %v", e.For(false, nil))
	}
}

func TestEnvironment(t *testing.T) {
	unixOnly(t)
	e := NewEnv()
	env := e.For(false, map[string]string{"STILL_X": "1", "BAD=KEY": "x", "TERM": "dumb"})
	joined := "\n" + strings.Join(env, "\n") + "\n"
	for _, want := range []string{"\nSTILL_X=1\n", "\nTERM=dumb\n", "\nCOLORTERM=truecolor\n", "\nHOME=" + e.Home + "\n"} {
		if !strings.Contains(joined, want) {
			t.Errorf("the environment lacks %q", strings.TrimSpace(want))
		}
	}
	if strings.Contains(joined, "BAD=KEY") || strings.Contains(joined, "\nSTILL_SOCK=") {
		t.Error("the environment has what it shouldn't")
	}
	if e.Which("sh") == "" || e.Which("no-such-program-here") != "" || e.Which("../bin/sh") != "" {
		t.Error("Which is wrong")
	}
}

func TestSinceGoesOnWhereTheClientStopped(t *testing.T) {
	text := func(from, to int) (b []byte) {
		for i := from; i < to; i++ {
			b = fmt.Appendf(b, "line %d\r\n", i)
		}
		return b
	}
	first, second, third := text(0, 100), text(100, 200), text(200, 300)
	size := record('r', Size(120, 40))
	replay := slices.Concat(record('r', Size(80, 24)), record('o', first), record('o', second), size, record('o', third))

	// It stopped within a record, wherever the pieces it got were cut.
	out, ok := Since(replay, slices.Concat(first, second[:50])[len(first)-200:])
	if want := slices.Concat(record('o', second[50:]), size, record('o', third)); !ok || !bytes.Equal(out, want) {
		t.Fatalf("within a record: %v, %q", ok, out)
	}
	if out, ok = Since(replay, second[len(second)-200:]); !ok || !bytes.Equal(out, slices.Concat(size, record('o', third))) {
		t.Fatalf("at the end of a record: %v, %q", ok, out)
	}
	if out, ok = Since(replay, third[len(third)-200:]); !ok || len(out) != 0 {
		t.Fatalf("with nothing missed: %v, %q", ok, out)
	}
	if _, ok = Since(replay, bytes.Repeat([]byte("gone "), 40)); ok {
		t.Error("found what isn't there")
	}
	if _, ok = Since(replay, third[len(third)-10:]); ok {
		t.Error("a few bytes were enough")
	}
	twice := slices.Concat(replay, record('o', third))
	if _, ok = Since(twice, third[:200]); ok {
		t.Error("took one of two places")
	}
	if out, ok = Since(replay[:len(replay)-3], second[:200]); !ok || !bytes.Equal(out, slices.Concat(record('o', second[200:]), size)) {
		t.Errorf("a torn last record: %v, %q", ok, out)
	}
}

func TestPluginIsOfItsRunAndGoesWithIt(t *testing.T) {
	m := &Manager{dir: t.TempDir()}
	top, err := m.Plugin("run1", `{"mcpServers":{}}`, "Know this.")
	if err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]string{"plugin.json": `{"name":"still"}`, "mcp_config.json": `{"mcpServers":{}}`, "rules/AGENTS.md": "Know this."} {
		if got, _ := os.ReadFile(filepath.Join(top, ".agents", "plugins", "still", name)); string(got) != want {
			t.Errorf("%s holds %q", name, got)
		}
	}
	if _, err := m.Plugin("../x", "", ""); err == nil {
		t.Error("took a name that leads elsewhere")
	}
	m.Delete("run1")
	if _, err := os.Stat(top); !os.IsNotExist(err) {
		t.Error("it is still there")
	}
}
