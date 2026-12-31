package chat

import (
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/andrei-m-code/still/shared/proc"
)

// Homes are where each agent keeps what it knows.
type Homes struct{ Claude, Codex, Antigravity string }

// Talk is what can be read of an agent that another one started: its conversation (ID, and the File it is in), or
// where that isn't kept or isn't there yet, the file it prints to.
type Talk struct {
	ID   string `json:"id,omitempty"`
	Out  string `json:"out,omitempty"`
	File string `json:"-"`
}

const uuid = `[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`

var (
	rollout   = regexp.MustCompile(`^rollout-.*-(` + uuid + `)\.jsonl$`)
	agySays   = regexp.MustCompile(`(?:Print mode: conversation=|Created conversation |Resuming conversation )(` + uuid + `)`)
	agyIs     = regexp.MustCompile(`process with pid (\d+)\b`)
	wholeUUID = regexp.MustCompile(`^` + uuid + `$`)
)

// Whose finds what can be read of the agent of that kind that runs as these processes: the one that was started, and
// those it runs as itself, where the first only starts the real one. Nobody tells whose conversation is whose, but each
// agent leaves a trace of its own. The Mac app does the same in native/Chat.swift: a change to one goes into both.
func (h Homes) Whose(kind string, pids []int) Talk {
	var t Talk
	for _, pid := range pids {
		var id, file string
		held := proc.Files(pid)
		switch kind {
		case "claude":
			id, file = h.claude(pid)
		case "codex":
			id, file = h.codex(pid, held)
		case "agy":
			id, file = h.antigravity(pid)
		}
		if file != "" {
			t.ID, t.File = id, file
		}
		for _, fd := range []int{1, 2} {
			if out := held[fd]; t.Out == "" && out != "" && (kind != "agy" || filepath.Dir(out) != filepath.Join(h.Antigravity, "log")) {
				t.Out = out
			}
		}
		if t.File != "" {
			break
		}
	}
	return t
}

// Claude keeps a small file for each of its processes, which names the conversation.
func (h Homes) claude(pid int) (id, file string) {
	raw, _ := os.ReadFile(filepath.Join(h.Claude, "sessions", strconv.Itoa(pid)+".json"))
	var o struct{ SessionID string }
	if json.Unmarshal(raw, &o) != nil || !wholeUUID.MatchString(o.SessionID) {
		return "", ""
	}
	all, _ := filepath.Glob(filepath.Join(h.Claude, "projects", "*", o.SessionID+".jsonl"))
	if len(all) == 0 {
		return "", "" // not written yet, or it was told to keep none
	}
	return o.SessionID, all[0]
}

// Codex keeps its conversation open while it runs. One of its own subagents' is open too, and is younger, which the
// ids tell: they begin with the time.
func (h Homes) codex(pid int, held map[int]string) (id, file string) {
	for _, path := range held {
		if m := rollout.FindStringSubmatch(filepath.Base(path)); m != nil && (id == "" || m[1] < id) {
			id, file = m[1], path
		}
	}
	at := proc.Began(pid)
	if file != "" || at.IsZero() {
		return id, file
	}
	for _, day := range []time.Time{at, at.Add(time.Minute)} { // where files aren't told: the first one begun after it
		all, _ := filepath.Glob(filepath.Join(h.Codex, "sessions", day.Format("2006"), day.Format("01"), day.Format("02"), "rollout-*.jsonl"))
		for _, path := range all {
			m := rollout.FindStringSubmatch(filepath.Base(path))
			if m == nil {
				continue
			}
			if late := begun(m[1]).Sub(at); late >= 0 && late < 20*time.Second && (id == "" || m[1] < id) {
				id, file = m[1], path
			}
		}
	}
	return id, file
}

// begun is the time an id of Codex's begins with.
func begun(id string) time.Time {
	b, err := hex.DecodeString("0000" + strings.ReplaceAll(id, "-", "")[:12])
	if err != nil {
		return time.Time{}
	}
	var ms int64
	for _, x := range b {
		ms = ms<<8 | int64(x)
	}
	return time.UnixMilli(ms)
}

// Antigravity begins a log with the id of its process, and names there the conversation it sends to.
func (h Homes) antigravity(pid int) (id, file string) {
	logs, _ := filepath.Glob(filepath.Join(h.Antigravity, "log", "cli-*.log"))
	slices.Sort(logs) // they are named by when they began
	slices.Reverse(logs)
	for _, log := range logs[:min(len(logs), 60)] {
		head := start(log, 1<<10)
		if m := agyIs.FindSubmatch(head); m == nil || string(m[1]) != strconv.Itoa(pid) {
			continue
		}
		m := agySays.FindSubmatch(start(log, 1<<20))
		if m == nil {
			return "", ""
		}
		file = filepath.Join(h.Antigravity, "brain", string(m[1]), ".system_generated", "logs", "transcript.jsonl")
		if _, err := os.Stat(file); err != nil {
			return "", ""
		}
		return string(m[1]), file
	}
	return "", ""
}

// start is how a file begins, up to so many bytes.
func start(path string, most int64) []byte {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	raw, _ := io.ReadAll(io.LimitReader(f, most))
	return raw
}
