// The connectors on this computer, as native/Connectors.swift keeps and runs them, which says how their folders lie: a
// change to one goes into both.
package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/andrei-m-code/still/shared/proc"
	"github.com/andrei-m-code/still/shared/runs"
)

const connectorMost = 2 << 20

var (
	connectorLimit = 90 * time.Second // less than who asked waits for (ASK_WAIT in worker.c)
	plainName      = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)
	secretName     = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,63}$`)
	keepingSecrets sync.Mutex
	// The programs at work for a run of an automation, by that run, and how each is ended.
	connectorsOn   = map[string]map[*exec.Cmd]context.CancelFunc{}
	connectorsOnMu sync.Mutex
	errBad         = errors.New("Bad request")
	// What in a connector's folder is its accounts': none of it says what the connector does.
	connectorOwn = []string{"secrets.env", "secrets.new", "auth", "accounts"}
	// What is written about it, and changes nothing that it does.
	connectorTold = []string{"CONNECTOR.md", "instructions.md"}
)

type connectorArgs struct {
	ID           string            `json:"id"`
	Account      string            `json:"account"`
	Note         string            `json:"note"`
	Instructions *string           `json:"instructions"` // with none given, those that are there stay
	To           string            `json:"to"`
	Readmes      map[string]string `json:"readmes"`
	Set          map[string]string `json:"set"`
	Args         []string          `json:"args"`
	Key          string            `json:"key"` // the run of an automation that it is for
}

type secret struct{ name, value string }

func (h *host) connectorCall(m string, raw json.RawMessage) (any, bool, error) {
	if !strings.HasPrefix(m, "connector.") {
		return nil, false, nil
	}
	a := arg[connectorArgs](raw)
	a.Account = cmp.Or(a.Account, "me")
	if m == "connector.list" {
		return h.connectors(), true, nil
	}
	if m == "connector.stop" {
		connectorsOnMu.Lock()
		defer connectorsOnMu.Unlock()
		for _, end := range connectorsOn[a.Key] {
			end()
		}
		return true, true, nil
	}
	if m == "connector.chats" {
		v, err := h.connectorChats(a.Note, a.Readmes)
		return v, true, err
	}
	if !plainName.MatchString(a.ID) || !plainName.MatchString(a.Account) {
		return nil, true, errBad
	}
	var v any = true
	var err error
	switch m {
	case "connector.make":
		dir := h.folder("connectors", a.ID)
		if err = os.MkdirAll(dir, 0o700); err == nil {
			err = os.WriteFile(filepath.Join(dir, "CONNECTOR.md"), []byte(a.Note), 0o600)
		}
		if err == nil && a.Instructions != nil {
			err = os.WriteFile(filepath.Join(dir, "instructions.md"), []byte(*a.Instructions), 0o600)
		}
		v = map[string]string{"path": web(dir)}
	case "connector.keep":
		err = h.keepSecrets(a.ID, a.Account, a.Set)
	case "connector.use":
		v, err = h.useConnector(a.ID, a.Account, a.Args, a.Key)
	case "connector.rename":
		v, err = h.renameConnector(a.ID, a.To)
	case "connector.remove":
		err = os.RemoveAll(h.folder("connectors", a.ID))
	default:
		return nil, false, nil
	}
	return v, true, err
}

// connectorChats is the folder of the sessions that use connectors, with what they are told: the note, under the names by
// which agents read it unasked, and how each connector wants to be called. The connectors' own folders are closed to them.
func (h *host) connectorChats(note string, readmes map[string]string) (any, error) {
	dir := h.folder("sessions")
	about := filepath.Join(dir, "guides")
	err := os.MkdirAll(about, 0o700)
	for _, name := range []string{"CLAUDE.md", "AGENTS.md"} {
		err = errors.Join(err, os.WriteFile(filepath.Join(dir, name), []byte(note), 0o600))
	}
	for id, text := range readmes {
		if !plainName.MatchString(id) {
			return nil, errBad
		}
		err = errors.Join(err, os.WriteFile(filepath.Join(about, id+".md"), []byte(text), 0o600))
	}
	old, _ := os.ReadDir(about)
	for _, e := range old {
		if id, md := strings.CutSuffix(e.Name(), ".md"); md {
			if _, has := readmes[id]; !has {
				os.Remove(filepath.Join(about, e.Name()))
			}
		}
	}
	return map[string]string{"path": web(dir)}, err
}

// folder is one of the data folder: `automations` and `connectors` side by side, and `sessions` for those that use connectors.
func (h *host) folder(parts ...string) string {
	return filepath.Join(append([]string{h.data}, parts...)...)
}

// connectorHome is where an account's secrets lie, and what its program remembers for it.
func (h *host) connectorHome(id, account string) string {
	if account == "me" {
		return h.folder("connectors", id)
	}
	return h.folder("connectors", id, "accounts", account)
}

// renameConnector gives a connector's folder and its program another name. Where its own files and those of automations
// say the old one to run it, or as a path, they say the new one. What else still says the old one, the page understands.
// Asked again after it was cut off in the middle, it does the rest.
func (h *host) renameConnector(id, to string) (any, error) {
	if !plainName.MatchString(to) {
		return nil, errBad
	}
	keepingSecrets.Lock()
	defer keepingSecrets.Unlock()
	from, dir := h.folder("connectors", id), h.folder("connectors", to)
	there := func(p string) bool { _, err := os.Lstat(p); return err == nil }
	begun := !there(from) && there(dir)
	taken := id == to || slices.Contains(connectorOwn, to) || !begun && there(dir)
	for _, end := range []string{"", ".exe", ".cmd", ".bat"} {
		taken = taken || there(filepath.Join(from, to+end))
	}
	if taken {
		return nil, errors.New("There is something by that name already.")
	}
	if !begun {
		if err := os.Rename(from, dir); err != nil {
			return nil, err
		}
	}
	for _, end := range []string{"", ".exe", ".cmd", ".bat"} {
		was := filepath.Join(dir, id+end)
		if st, err := os.Lstat(was); err != nil || st.IsDir() {
			continue
		}
		if err := os.Rename(was, filepath.Join(dir, to+end)); err != nil {
			for _, end := range []string{"", ".exe", ".cmd", ".bat"} { // those that have it already
				os.Rename(filepath.Join(dir, to+end), filepath.Join(dir, id+end))
			}
			return nil, errors.Join(err, os.Rename(dir, from))
		}
	}
	followName(dir, id, to, "secrets.env", "secrets.new")
	all, _ := os.ReadDir(h.folder("automations"))
	for _, e := range all {
		if e.IsDir() && plainName.MatchString(e.Name()) {
			followName(h.folder("automations", e.Name()), id, to, "state", "state.before", "out", "runs")
		}
	}
	return map[string]string{"path": web(dir)}, nil
}

// followName goes through texts alone, and writes each in place, so that a program can still be run.
func followName(dir, id, to string, leaving ...string) {
	calls := regexp.MustCompile(`(still-session(?:\.exe)?["']?\s+use\s+|connectors[/\\]+)` + id + `([^A-Za-z0-9-]|$)`)
	uses := regexp.MustCompile(`(")` + id + `(\.[a-z0-9-])`) // in what an automation may use, and nowhere else there
	list := regexp.MustCompile(`"use"\s*:\s*\[[^\]]*\]`)
	told := regexp.MustCompile("(\\buse\\s+|`)" + id + `([^A-Za-z0-9-]|$)`) // how its README names it to agents
	filepath.WalkDir(dir, func(p string, e os.DirEntry, err error) error {
		if err != nil || p == dir {
			return nil
		}
		if n := e.Name(); n == "node_modules" || n == ".git" || filepath.Dir(p) == dir && slices.Contains(leaving, n) {
			if e.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		st, err := e.Info()
		if err != nil || !st.Mode().IsRegular() || st.Size() > 1<<20 {
			return nil
		}
		was, err := os.ReadFile(p)
		if err != nil || bytes.IndexByte(was, 0) >= 0 || !utf8.Valid(was) {
			return nil
		}
		now := calls.ReplaceAll(was, []byte("${1}"+to+"${2}"))
		if e.Name() == "README.md" {
			now = told.ReplaceAll(now, []byte("${1}"+to+"${2}"))
		}
		if e.Name() == "automation.json" {
			now = list.ReplaceAllFunc(now, func(l []byte) []byte { return uses.ReplaceAll(l, []byte("${1}"+to+"${2}")) })
		}
		if !bytes.Equal(now, was) {
			os.WriteFile(p, now, st.Mode().Perm())
		}
		return nil
	})
}

// connectorProgram is a connector's program, if it is there and can be run.
func (h *host) connectorProgram(id string) string {
	base := filepath.Join(h.folder("connectors", id), id)
	if runtime.GOOS != "windows" {
		if runs.Executable(base) {
			return base
		}
		return ""
	}
	for _, end := range []string{".exe", ".cmd", ".bat"} {
		if st, err := os.Stat(base + end); err == nil && !st.IsDir() {
			return base + end
		}
	}
	return ""
}

func (h *host) connectors() []map[string]any {
	out := []map[string]any{}
	all, _ := os.ReadDir(h.folder("connectors"))
	for _, e := range all {
		id := e.Name()
		if !plainName.MatchString(id) {
			continue
		}
		dir, has, accounts := h.folder("connectors", id), map[string][]string{}, []string{"me"}
		others, _ := os.ReadDir(filepath.Join(dir, "accounts"))
		for _, a := range others {
			if plainName.MatchString(a.Name()) {
				accounts = append(accounts, a.Name())
			}
		}
		for _, a := range accounts {
			has[a] = []string{}
			for _, s := range h.secrets(id, a) {
				has[a] = append(has[a], s.name)
			}
		}
		text := func(name string) any {
			if raw, err := os.ReadFile(filepath.Join(dir, name)); err == nil && len(raw) <= 256<<10 {
				return string(raw)
			}
			return nil
		}
		out = append(out, map[string]any{"id": id, "path": web(dir), "about": text("connector.json"), "readme": text("README.md"), "instructions": text("instructions.md"), "has": has, "runs": h.connectorProgram(id) != ""})
	}
	return out
}

func (h *host) secrets(id, account string) []secret {
	raw, _ := os.ReadFile(filepath.Join(h.connectorHome(id, account), "secrets.env"))
	out := []secret{}
	for _, l := range strings.Split(string(raw), "\n") {
		if k, v, ok := strings.Cut(l, "="); ok {
			out = append(out, secret{k, v})
		}
	}
	return out
}

func (h *host) keepSecrets(id, account string, set map[string]string) error {
	for k, v := range set {
		if !secretName.MatchString(k) || v == "" || strings.ContainsAny(v, "\r\n\x00") {
			return errBad
		}
	}
	keepingSecrets.Lock()
	defer keepingSecrets.Unlock()
	dir := h.connectorHome(id, account)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	var b bytes.Buffer
	for _, s := range h.secrets(id, account) {
		if _, again := set[s.name]; !again {
			fmt.Fprintf(&b, "%s=%s\n", s.name, s.value)
		}
	}
	for _, k := range slices.Sorted(maps.Keys(set)) {
		fmt.Fprintf(&b, "%s=%s\n", k, set[k])
	}
	next := filepath.Join(dir, "secrets.new")
	os.Remove(next) // for this user alone from its first byte on
	if err := os.WriteFile(next, b.Bytes(), 0o600); err != nil {
		return err
	}
	return os.Rename(next, filepath.Join(dir, "secrets.env"))
}

// capped keeps the first of what a program prints, and lets it print on.
type capped struct {
	bytes.Buffer
	most int
}

func (c *capped) Write(p []byte) (int, error) {
	if room := c.most - c.Len(); room > 0 {
		c.Buffer.Write(p[:min(room, len(p))])
	}
	return len(p), nil
}

func (h *host) useConnector(id, account string, args []string, key string) (any, error) {
	exe, auth := h.connectorProgram(id), filepath.Join(h.connectorHome(id, account), "auth")
	if exe == "" {
		return nil, fmt.Errorf("There is no program %s to run in the connector’s folder.", id)
	}
	if err := os.MkdirAll(auth, 0o700); err != nil {
		return nil, err
	}
	has := h.secrets(id, account)
	extra := map[string]string{"STILL_ACCOUNT": account, "STILL_AUTH": auth}
	for _, s := range has {
		extra[s.name] = s.value
	}
	ctx, done := context.WithTimeout(context.Background(), connectorLimit)
	defer done()
	c := exec.CommandContext(ctx, exe, args...)
	c.Dir, c.Env, c.WaitDelay = filepath.Dir(exe), h.env.For(false, extra), 2*time.Second
	proc.Whole(c)
	if key != "" {
		connectorsOnMu.Lock()
		if connectorsOn[key] == nil {
			connectorsOn[key] = map[*exec.Cmd]context.CancelFunc{}
		}
		connectorsOn[key][c] = done
		connectorsOnMu.Unlock()
		defer func() {
			connectorsOnMu.Lock()
			defer connectorsOnMu.Unlock()
			if delete(connectorsOn[key], c); len(connectorsOn[key]) == 0 {
				delete(connectorsOn, key)
			}
		}()
	}
	out, errs := &capped{most: connectorMost}, &capped{most: 64 << 10}
	c.Stdout, c.Stderr = out, errs
	err, code := c.Run(), 0
	if err != nil {
		if code = 126; c.ProcessState != nil && c.ProcessState.ExitCode() > 0 {
			code = c.ProcessState.ExitCode()
		} else if c.ProcessState == nil {
			fmt.Fprintln(errs, err)
		}
	}
	// A secret that it prints is taken out: that keeps one from an agent's record by accident.
	slices.SortFunc(has, func(a, b secret) int { return len(b.value) - len(a.value) })
	clean := func(s string) string {
		for _, x := range has {
			if len(x.value) >= 6 {
				s = strings.ReplaceAll(s, x.value, "•••")
			}
		}
		return strings.ToValidUTF8(s, "\uFFFD")
	}
	said := clean(errs.String())
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		code = 124
		said += fmt.Sprintf("\nStopped after %d seconds.\n", int(connectorLimit.Seconds()))
	}
	return map[string]any{"code": code, "out": clean(out.String()), "err": said}, nil
}

// answered is what a command in a run is told that asked Still for something, as a frame's payload.
func answered(ask string, code int, out, err string) []byte {
	b := append([]byte(ask), '\n')
	b = binary.LittleEndian.AppendUint32(b, uint32(int32(code)))
	b = binary.LittleEndian.AppendUint32(b, uint32(len(out)))
	return append(append(b, out...), err...)
}
