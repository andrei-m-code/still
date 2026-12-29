// Attaching to still-worker processes and passing their frames to the page, as native/Runs.swift does.
package main

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/andrei-m-code/still/shared/runs"
)

type attachment struct {
	c     net.Conn
	input chan []byte // frames for the worker, written by a goroutine of their own so a stalled worker blocks no one else
}

type attachments struct {
	m    *runs.Manager
	dir  string
	out  *outbox
	mu   sync.Mutex
	open map[string]*attachment
}

func newAttachments(m *runs.Manager, dir string, out *outbox) *attachments {
	return &attachments{m: m, dir: dir, out: out, open: map[string]*attachment{}}
}

func (a *attachments) attach(id string) bool {
	a.detach(id)
	c, err := a.m.Dial(id)
	if err != nil {
		return false
	}
	at := &attachment{c: c, input: make(chan []byte, 1024)}
	a.mu.Lock()
	a.open[id] = at
	a.mu.Unlock()
	go func() {
		for f := range at.input {
			if _, err := c.Write(f); err != nil {
				c.Close()
			}
		}
	}()
	a.send(id, 'H', nil)
	go a.read(id, at)
	return true
}

func (a *attachments) read(id string, at *attachment) {
	r := bufio.NewReaderSize(at.c, 256<<10)
	full := false // its program holds the alternate screen, as the worker's info says
	for {
		typ, p, err := runs.ReadFrame(r)
		if err != nil {
			break
		}
		switch typ {
		case 'I':
			full = runs.Fullscreen(p)
			a.out.call("info", id, string(p))
		case 'R':
			cut := false
			if full {
				p, cut = runs.Tail(p, 256<<10)
			}
			a.out.call("replay", id, base64.StdEncoding.EncodeToString(p), cut)
		case 'o':
			a.out.data(id, p)
		case 'e':
			a.out.call("ev", id, string(p))
		case 'x':
			a.out.call("exit", id, string(p))
		}
	}
	// Closed from the other end, and not because the page let it go.
	if a.drop(id, at) {
		a.out.call("closed", id)
	}
}

// drop forgets an attachment, if it is still the run's.
func (a *attachments) drop(id string, at *attachment) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.open[id] != at {
		return false
	}
	delete(a.open, id)
	close(at.input)
	at.c.Close()
	return true
}

func (a *attachments) detach(id string) {
	a.mu.Lock()
	at := a.open[id]
	a.mu.Unlock()
	if at != nil {
		a.drop(id, at)
	}
}

// endSessions ends what runs on this computer, as Still closes: hung up first, and killed if it stays. The page
// is told nothing, so it still takes those runs for running, and brings them back at the next launch.
//
// Only the runs there are now: Still may be opened again while this copy closes (nothing holds it to one copy
// by then), and what that one starts is in the same folder.
func (h *host) endSessions() {
	h.att.detachAll()
	endRuns(h.runs)
}

// endRuns hangs up every run of m, and kills what stays.
func endRuns(m *runs.Manager) {
	ids := m.Live()
	for _, sig := range []int{1, 9} {
		for _, id := range ids {
			m.Signal(id, sig)
		}
		for i := 0; i < 100 && len(ids) > 0; i++ {
			time.Sleep(20 * time.Millisecond)
			ids = slices.DeleteFunc(ids, func(id string) bool { return m.Status(id).S != "live" })
		}
	}
}

func (a *attachments) detachAll() {
	a.mu.Lock()
	ids := make([]string, 0, len(a.open))
	for id := range a.open {
		ids = append(ids, id)
	}
	a.mu.Unlock()
	for _, id := range ids {
		a.detach(id)
	}
}

func (a *attachments) send(id string, typ byte, payload []byte) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if at := a.open[id]; at != nil {
		select {
		case at.input <- runs.AppendFrame(nil, typ, payload):
		default:
			at.c.Close() // a worker this far behind is stuck: the page hears it closed and attaches again
		}
	}
}

func (a *attachments) attached(id string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.open[id] != nil
}

func (a *attachments) signal(id string, sig int) {
	if a.attached(id) {
		var p [4]byte
		binary.LittleEndian.PutUint32(p[:], uint32(int32(sig)))
		a.send(id, 'k', p[:])
		return
	}
	a.m.Signal(id, sig)
}

// status says where each run stands, in the Mac app's words.
func (a *attachments) status(ids []string) map[string]any {
	out := map[string]any{}
	for _, id := range ids {
		if !runs.ValidID(id) {
			continue
		}
		if a.attached(id) {
			out[id] = map[string]any{"s": "live"}
			continue
		}
		st := a.m.Status(id)
		if st.S == "exited" {
			out[id] = map[string]any{"s": st.S, "code": st.Code, "sig": st.Sig, "ended": st.Ended}
		} else {
			out[id] = map[string]any{"s": st.S}
		}
	}
	return out
}

func (a *attachments) history(id string, max int) map[string]any {
	h := a.m.History(id, max)
	if h.None {
		return map[string]any{"none": true}
	}
	return map[string]any{"cols": h.Cols, "rows": h.Rows, "b64": h.B64, "trunc": h.Trunc, "exit": h.Exit, "last": h.Last}
}

func (a *attachments) historyBytes() int64 {
	var total int64
	entries, _ := os.ReadDir(a.dir)
	for _, e := range entries {
		if n := e.Name(); strings.HasSuffix(n, ".log") || strings.HasSuffix(n, ".log.1") {
			if st, err := os.Stat(filepath.Join(a.dir, n)); err == nil {
				total += st.Size()
			}
		}
	}
	return total
}

// latin1 turns the page's string of byte values back into bytes: mouse reports come that way.
func latin1(s string) []byte {
	var b bytes.Buffer
	for _, r := range s {
		b.WriteByte(byte(r))
	}
	return b.Bytes()
}
