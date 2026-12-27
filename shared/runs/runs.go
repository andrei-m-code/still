// Package runs talks to still-worker processes, as the Mac app does for its own sessions.
//
// A worker owns one terminal for its whole life. It listens on <dir>/<id>.sock, journals what the program
// prints to <dir>/<id>.log, and leaves <dir>/<id>.exit when the program ends. It doesn't depend on whoever
// started it, so the server can stop, update and start again under running sessions.
package runs

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/andrei-m-code/still/shared/proc"
)

// Manager starts workers in one folder and finds them again.
type Manager struct {
	dir    string
	also   string // another's runs, to watch and type into, never to delete
	worker string
}

// New makes a manager for the workers of dir, started from the program at worker.
func New(dir, worker string) (*Manager, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	// A socket's path has room for about a hundred bytes. Say so now, and not when the first session fails.
	if len(filepath.Join(dir, strings.Repeat("x", 16)+".sock")) > 100 {
		return nil, fmt.Errorf("the folder for sessions has too long a path for a socket: %s", dir)
	}
	if !Executable(worker) {
		return nil, fmt.Errorf("still-worker is not at %s", worker)
	}
	return &Manager{dir: dir, worker: worker}, nil
}

// KillAll ends every run there is and waits, for a moment, until their workers have written how they ended.
// It is for tests and for taking a server down for good: a server that merely stops leaves its sessions be.
func (m *Manager) KillAll() {
	live := m.Live()
	for _, id := range live {
		m.Signal(id, 9)
	}
	for i := 0; i < 100 && len(live) > 0; i++ {
		time.Sleep(20 * time.Millisecond)
		live = m.Live()
	}
}

// Worker is the path of the worker program, which an agent's hooks call back.
func (m *Manager) Worker() string { return m.worker }

// ValidID reports whether id can name a run: what a worker accepts, and safe in a file name.
func ValidID(id string) bool {
	if id == "" || len(id) > 32 {
		return false
	}
	for _, c := range id {
		if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9') {
			return false
		}
	}
	return true
}

// Also has the manager find the runs of dir too: the Still app's, when it is on this computer. They are only
// reached: starting, listing and deleting stay with the manager's own.
func (m *Manager) Also(dir string) { m.also = dir }

func (m *Manager) path(id, ext string) string {
	if m.also != "" {
		for _, x := range []string{"sock", "log", "exit"} {
			if _, err := os.Lstat(filepath.Join(m.dir, id+"."+x)); err == nil {
				return filepath.Join(m.dir, id+"."+ext)
			}
		}
		for _, x := range []string{"sock", "log", "exit"} {
			if _, err := os.Lstat(filepath.Join(m.also, id+"."+x)); err == nil {
				return filepath.Join(m.also, id+"."+ext)
			}
		}
	}
	return filepath.Join(m.dir, id+"."+ext)
}

// Started is what a worker reports once its program runs.
type Started struct {
	PID   int `json:"pid"`   // the worker
	Child int `json:"child"` // the program
}

// Spawn starts argv in a new terminal under a new worker. It returns once the worker is ready.
func (m *Manager) Spawn(id, cwd string, argv []string, cols, rows int, env []string) (Started, error) {
	if !ValidID(id) || len(argv) == 0 {
		return Started{}, errors.New("invalid run")
	}
	if runtime.GOOS == "windows" {
		var err error
		if argv, err = forWindows(argv); err != nil {
			return Started{}, err
		}
		cwd = filepath.FromSlash(cwd)
	}
	if st, err := os.Stat(cwd); err != nil || !st.IsDir() {
		return Started{}, fmt.Errorf("Folder not found: %s", cwd)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	args := append([]string{"spawn", m.dir, id, cwd, strconv.Itoa(cols), strconv.Itoa(rows), "--"}, argv...)
	cmd := exec.CommandContext(ctx, m.worker, args...)
	proc.NoWindow(cmd)
	cmd.Env = env
	out, err := cmd.CombinedOutput()
	text := strings.TrimSpace(string(out))
	var s Started
	if f := strings.Fields(text); err == nil && len(f) == 3 && f[0] == "ok" {
		s.PID, _ = strconv.Atoi(f[1])
		s.Child, _ = strconv.Atoi(f[2])
		if s.PID > 0 && s.Child > 0 {
			return s, nil
		}
	}
	if text == "" {
		text = "Worker failed to start"
	}
	return Started{}, errors.New(strings.TrimPrefix(text, "err "))
}

// Dial connects to a run's worker. The connection speaks the worker's frames.
func (m *Manager) Dial(id string) (net.Conn, error) {
	if !ValidID(id) {
		return nil, errors.New("invalid run")
	}
	return net.DialTimeout("unix", m.path(id, "sock"), 3*time.Second)
}

// Signal sends a signal to a run's program, over a connection of its own.
func (m *Manager) Signal(id string, sig int) error {
	c, err := m.Dial(id)
	if err != nil {
		return err
	}
	defer c.Close()
	var p [4]byte
	binary.LittleEndian.PutUint32(p[:], uint32(int32(sig)))
	_, err = c.Write(AppendFrame(nil, 'k', p[:]))
	return err
}

// Status says where a run stands.
type Status struct {
	S     string  `json:"s"` // live, exited, lost (it has a journal and no worker) or none
	Code  int     `json:"code,omitempty"`
	Sig   int     `json:"sig,omitempty"`
	Ended float64 `json:"ended,omitempty"` // milliseconds
}

// Status finds out where a run stands, by asking its worker and reading what it left.
func (m *Manager) Status(id string) Status {
	if !ValidID(id) {
		return Status{S: "none"}
	}
	if c, err := m.Dial(id); err == nil {
		c.Close()
		return Status{S: "live"}
	}
	if raw, err := os.ReadFile(m.path(id, "exit")); err == nil {
		if f := strings.Fields(string(raw)); len(f) == 3 {
			code, _ := strconv.Atoi(f[0])
			sig, _ := strconv.Atoi(f[1])
			ended, _ := strconv.ParseFloat(f[2], 64)
			return Status{S: "exited", Code: code, Sig: sig, Ended: ended}
		}
	}
	if _, err := os.Stat(m.path(id, "log")); err == nil {
		return Status{S: "lost"}
	}
	return Status{S: "none"}
}

// Live lists the runs whose worker answers.
func (m *Manager) Live() []string {
	names, _ := filepath.Glob(filepath.Join(m.dir, "*.sock"))
	var out []string
	for _, n := range names {
		id := strings.TrimSuffix(filepath.Base(n), ".sock")
		if c, err := m.Dial(id); err == nil {
			c.Close()
			out = append(out, id)
		}
	}
	return out
}

// History is the end of a run's journal, for showing a session whose program has ended.
type History struct {
	None  bool    `json:"none,omitempty"`
	Cols  int     `json:"cols,omitempty"`
	Rows  int     `json:"rows,omitempty"`
	B64   string  `json:"b64,omitempty"` // records
	Trunc bool    `json:"trunc,omitempty"`
	Exit  string  `json:"exit,omitempty"`
	Last  float64 `json:"last,omitempty"` // when the last record was written, in milliseconds
}

// History reads up to max bytes from the end of a run's journal, cut on a record boundary, with the terminal's
// size at the cut.
func (m *Manager) History(id string, max int) History {
	if !ValidID(id) {
		return History{None: true}
	}
	d, err := os.ReadFile(m.path(id, "log"))
	if err != nil {
		return History{None: true}
	}
	off, cols, rows, cut, cutCols, cutRows := 0, 80, 24, -1, 80, 24
	var last uint64
	var exit string
	for off+recordHeader <= len(d) {
		if cut < 0 && len(d)-off <= max {
			cut, cutCols, cutRows = off, cols, rows
		}
		n := int(binary.LittleEndian.Uint32(d[off+1:]))
		if n < 0 || off+recordHeader+n > len(d) {
			break // a torn tail
		}
		body := d[off+recordHeader : off+recordHeader+n]
		switch d[off] {
		case 'r':
			if c, r, ok := ParseSize(body); ok {
				cols, rows = c, r
			}
		case 'x':
			exit = string(body)
		}
		last = binary.LittleEndian.Uint64(d[off+5:])
		off += recordHeader + n
	}
	if cut < 0 {
		cut, cutCols, cutRows = off, cols, rows
	}
	return History{Cols: cutCols, Rows: cutRows, B64: base64.StdEncoding.EncodeToString(d[cut:off]), Trunc: cut > 0, Exit: exit, Last: float64(last)}
}

// Delete removes what a run left behind. A run that is still live keeps running, and keeps its socket.
func (m *Manager) Delete(id string) {
	if !ValidID(id) {
		return
	}
	for _, ext := range []string{"log", "log.1", "exit", "err"} {
		os.Remove(filepath.Join(m.dir, id+"."+ext))
	}
}

// Fullscreen reports whether a worker's info says its program holds the alternate screen.
func Fullscreen(info []byte) bool { return bytes.Contains(info, []byte(`"alt":1`)) }
