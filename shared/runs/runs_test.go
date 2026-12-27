package runs

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// worker finds a built still-worker, or skips: these tests need the real thing.
func worker(t *testing.T) string {
	t.Helper()
	if p := os.Getenv("STILL_WORKER"); p != "" {
		return p
	}
	for _, p := range []string{"../../../build/still-worker", "../../build/still-worker"} {
		if abs, err := filepath.Abs(p); err == nil && Executable(abs) {
			return abs
		}
	}
	t.Skip("still-worker is not built: run make build/still-worker, or set STILL_WORKER")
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
	if _, err := m.Spawn("run3", "/no/such/folder", []string{"/bin/sh"}, 80, 24, nil); err == nil || !strings.Contains(err.Error(), "Folder not found") {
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
