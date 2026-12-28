// What Codex keeps on this computer, and what it answers about the account. Each conversation is a rollout file,
// `rollout-<time>-<thread id>.jsonl`, under its sessions folder by day. Old ones are compressed (`.jsonl.zst`)
// or moved to `archived_sessions`.
package main

import (
	"bufio"
	"bytes"
	"cmp"
	"encoding/json"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/andrei-m-code/still/shared/proc"
)

func (h *host) codexHome() string {
	if d := h.getenv("CODEX_HOME"); d != "" {
		return d
	}
	return filepath.Join(h.home, ".codex")
}

func (h *host) rollouts(dirs ...string) []string {
	var out []string
	home := h.codexHome()
	for _, d := range dirs {
		filepath.WalkDir(filepath.Join(home, d), func(path string, e fs.DirEntry, err error) error {
			if err == nil && !e.IsDir() && strings.Contains(e.Name(), "rollout-") {
				out = append(out, path)
			}
			return nil
		})
	}
	return out
}

var threadID = regexp.MustCompile(`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`)

// codexSession is the conversation whose id is id, or starts with it: the terminal title carries a shortened id.
func (h *host) codexSession(id string) any {
	if len(id) < 8 {
		return nil
	}
	for _, f := range h.rollouts("sessions", "archived_sessions") {
		name := filepath.Base(f)
		if !strings.Contains(name, id) {
			continue
		}
		if whole := threadID.FindString(name); whole != "" && strings.HasPrefix(whole, id) {
			return map[string]any{"id": whole, "path": web(f)}
		}
	}
	return nil
}

// codexModels are the ones Codex lists in its own picker, each with its effort levels, from the list it caches.
func (h *host) codexModels() any {
	out := []any{}
	for _, v := range array(readJSON(filepath.Join(h.codexHome(), "models_cache.json"))["models"]) {
		m := object(v)
		id := text(m["slug"])
		if id == "" || text(m["visibility"]) != "list" {
			continue
		}
		efforts := []string{}
		for _, l := range array(m["supported_reasoning_levels"]) {
			if e := text(object(l)["effort"]); e != "" {
				efforts = append(efforts, e)
			}
		}
		out = append(out, map[string]any{"id": id, "name": cmp.Or(text(m["display_name"]), id), "efforts": efforts, "effort": text(m["default_reasoning_level"])})
	}
	return out
}

// codexDefaults is the model and effort Codex uses when it's given none: the top of its config.toml.
func (h *host) codexDefaults() any {
	out := map[string]string{}
	raw, _ := os.ReadFile(filepath.Join(h.codexHome(), "config.toml"))
	for _, line := range strings.Split(string(raw), "\n") {
		if strings.HasPrefix(line, "[") {
			break
		}
		k, v, ok := strings.Cut(line, "=")
		k, v = strings.TrimSpace(k), strings.TrimSpace(v)
		if !ok || len(v) <= 2 || v[0] != '"' || v[len(v)-1] != '"' {
			continue
		}
		switch k {
		case "model":
			out["model"] = v[1 : len(v)-1]
		case "model_reasoning_effort":
			out["effort"] = v[1 : len(v)-1]
		}
	}
	return out
}

// shortLines calls f with each line of a file that is shorter than 20,000 bytes. What a rollout says of the
// account's limits is on short lines; the long ones (what a tool printed, megabytes at times) are passed over
// without being kept, and so is the file.
func shortLines(path string, f func(line []byte)) {
	file, err := os.Open(path)
	if err != nil {
		return
	}
	defer file.Close()
	r := bufio.NewReaderSize(file, 20_000)
	for {
		line, err := r.ReadSlice('\n')
		long := false
		for err == bufio.ErrBufferFull { // to the end of a line that doesn't fit
			long = true
			_, err = r.ReadSlice('\n')
		}
		if !long {
			f(bytes.TrimSuffix(line, []byte("\n")))
		}
		if err != nil {
			return
		}
	}
}

// rateLimits is what a rollout line recorded of the account's limits, and when. nil for any other line.
func rateLimits(line []byte) (limits map[string]any, at float64, dated bool) {
	if !bytes.Contains(line, []byte(`"rate_limits"`)) {
		return nil, 0, false
	}
	o := parse(line)
	at, dated = millis(o["timestamp"])
	return object(object(o["payload"])["rate_limits"]), at, dated
}

// codexHistory is the weekly limit over the last week, as [time, percent, resets] (ms): every reading the week's
// conversations recorded, oldest first.
func (h *host) codexHistory() any {
	since := time.Now().Add(-8 * 24 * time.Hour)
	out := [][]float64{}
	for _, f := range h.rollouts("sessions") {
		if !strings.HasSuffix(f, ".jsonl") { // before asking the system about it: most old ones are compressed
			continue
		}
		if st, err := os.Stat(f); err != nil || !st.ModTime().After(since) {
			continue
		}
		shortLines(f, func(line []byte) {
			rl, at, dated := rateLimits(line)
			if rl == nil || !dated {
				return
			}
			for _, k := range []string{"primary", "secondary"} {
				w := object(rl[k])
				pct, ok := number(w["used_percent"])
				mins, timed := number(w["window_minutes"])
				resets, known := number(w["resets_at"])
				if ok && timed && known && mins > 24*60 {
					out = append(out, []float64{at, pct, resets * 1000})
				}
			}
		})
	}
	slices.SortStableFunc(out, func(a, b []float64) int { return cmp.Compare(a[0], b[0]) })
	return out
}

// codexUsage is the account's limits, as the conversation written to last recorded them after its latest turn.
func (h *host) codexUsage() any {
	var path string
	var mtime time.Time
	for _, f := range h.rollouts("sessions") {
		if !strings.HasSuffix(f, ".jsonl") {
			continue
		}
		if st, err := os.Stat(f); err == nil && st.ModTime().After(mtime) {
			path, mtime = f, st.ModTime()
		}
	}
	file, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer file.Close()
	if st, err := file.Stat(); err == nil && st.Size() > 1<<20 {
		file.Seek(st.Size()-1<<20, io.SeekStart)
	}
	tail, err := io.ReadAll(file)
	if err != nil {
		return nil
	}
	lines := bytes.Split(tail, []byte("\n"))
	for i := len(lines) - 1; i >= 0; i-- {
		rl, at, dated := rateLimits(lines[i])
		if rl == nil {
			continue
		}
		if !dated {
			at = float64(mtime.UnixMilli())
		}
		return limits(at, rl, "used_percent", "window_minutes", "resets_at")
	}
	return nil
}

// limits puts a session and a weekly window in the page's words. Codex names the fields one way in its files and
// another from its app server.
func limits(at float64, rl map[string]any, used, window, resets string) map[string]any {
	out := map[string]any{"at": at, "session": nil, "week": nil}
	for _, k := range []string{"primary", "secondary"} {
		w := object(rl[k])
		pct, ok := number(w[used])
		mins, timed := number(w[window])
		r, known := number(w[resets])
		if !ok || !timed || !known {
			continue
		}
		name := "week"
		if mins <= 24*60 {
			name = "session"
		}
		out[name] = map[string]any{"pct": pct, "resets": r * 1000}
	}
	return out
}

// codexAccount is Codex's own answer about the account, asked of its app server: the limits as they stand now,
// and the limit resets it holds. It only reads: nothing here uses a reset.
func (h *host) codexAccount() any {
	codex := h.program("codex")
	if codex == nil {
		return nil
	}
	c := exec.Command(codex[0], append(codex[1:len(codex):len(codex)], "app-server")...)
	proc.NoWindow(c)
	c.Dir, c.Env = h.data, h.env.For(false, nil)
	c.WaitDelay = 2 * time.Second
	in, err := c.StdinPipe()
	if err != nil {
		return nil
	}
	out, err := c.StdoutPipe()
	if err != nil || c.Start() != nil {
		return nil
	}
	send := func(v any) {
		b, _ := json.Marshal(v)
		in.Write(append(b, '\n')) // it may be gone by the time we write
	}
	answer := make(chan map[string]any, 1)
	go func() {
		var result map[string]any
		defer func() { answer <- result }()
		send(map[string]any{"id": 0, "method": "initialize", "params": map[string]any{"clientInfo": map[string]any{"name": "still", "title": "Still", "version": version}}})
		lines := bufio.NewScanner(out)
		lines.Buffer(nil, 8<<20)
		for lines.Scan() {
			o := parse(lines.Bytes())
			id, ok := number(o["id"])
			switch {
			case ok && id == 0:
				send(map[string]any{"method": "initialized"})
				send(map[string]any{"id": 1, "method": "account/rateLimits/read"})
			case ok && id == 1:
				result = object(o["result"])
				return
			}
		}
	}()
	var r map[string]any
	select {
	case r = <-answer:
	case <-time.After(20 * time.Second):
	}
	// Closing its input ends it. It gets a moment before it is stopped.
	in.Close()
	ended := make(chan struct{})
	go func() { c.Wait(); close(ended) }()
	select {
	case <-ended:
	case <-time.After(time.Second):
		c.Process.Kill()
		<-ended
	}
	rl := object(r["rateLimits"])
	if rl == nil {
		return nil
	}
	answered := limits(float64(time.Now().UnixMilli()), rl, "usedPercent", "windowDurationMins", "resetsAt")
	credits := object(r["rateLimitResetCredits"])
	resets := []any{}
	for _, v := range array(credits["credits"]) {
		c := object(v)
		if text(c["status"]) != "available" {
			continue
		}
		o := map[string]any{"name": cmp.Or(text(c["title"]), "Limit reset"), "left": 1, "usable": true}
		if e, ok := number(c["expiresAt"]); ok {
			o["until"] = e * 1000
		}
		resets = append(resets, o)
	}
	if n, ok := number(credits["availableCount"]); len(resets) == 0 && ok && n > 0 {
		resets = []any{map[string]any{"name": "Limit reset", "left": n, "usable": true}}
	}
	answered["resets"] = resets
	return answered
}
