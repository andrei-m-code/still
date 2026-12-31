// Where the app keeps its things, and the environment its sessions start in.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/andrei-m-code/still/shared/chat"
	"github.com/andrei-m-code/still/shared/files"
	"github.com/andrei-m-code/still/shared/git"
	"github.com/andrei-m-code/still/shared/runs"
)

const version = "0.0.30"

type host struct {
	custom bool   // STILL_DATA_DIR points a development copy at separate data
	hidden bool   // STILL_HIDDEN: off the screen, and native dialogs answer as cancelled
	data   string // the data folder
	home   string
	worker string
	shell  string
	env    *runs.Env // what sessions start in, and where programs are found
	gitExe string

	runs    *runs.Manager
	att     *attachments
	wake    chan wake // what the page asks of Keep Awake
	files   files.Files
	git     git.Git
	saves   chan saving   // workspaces for keepSaving to write
	flushed chan struct{} // the page's last save is on disk: see leave

	remote   *connector            // servers this computer has joined
	fetching sync.Mutex            // new versions are fetched one at a time
	update   atomic.Pointer[ready] // one that is here and checked, put in place on the way out
}

func newHost(out *outbox) (*host, error) {
	h := &host{hidden: os.Getenv("STILL_HIDDEN") == "1", wake: make(chan wake, 8), saves: make(chan saving, 16), flushed: make(chan struct{}, 1)}
	h.home, _ = os.UserHomeDir()
	h.data = os.Getenv("STILL_DATA_DIR")
	h.custom = h.data != ""
	if !h.custom {
		base, err := os.UserCacheDir() // %LOCALAPPDATA% on Windows, ~/.cache on Linux
		if runtime.GOOS == "linux" {
			base, err = os.UserConfigDir()
		}
		if err != nil {
			return nil, err
		}
		h.data = filepath.Join(base, "Still")
	}
	abs, err := filepath.Abs(h.data)
	if err != nil {
		return nil, err
	}
	h.data = abs
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	h.worker = filepath.Join(filepath.Dir(exe), "still-session"+exeSuffix())
	runsDir := filepath.Join(h.data, "runs")
	if h.runs, err = runs.New(runsDir, h.worker); err != nil {
		return nil, err
	}
	h.att = newAttachments(h.runs, runsDir, out)
	h.remote = newConnector(h.data, out)
	if cfg, err := os.UserConfigDir(); err == nil && runtime.GOOS == "linux" && !h.custom && !h.hidden {
		h.remote.server.units, h.remote.server.still = filepath.Join(cfg, "systemd", "user"), exe
	}
	h.env = runs.NewEnv()
	h.shell = h.env.Shell
	h.gitExe = h.env.Which("git")
	env := append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	h.files = files.Files{Git: h.gitExe, Env: env}
	h.git = git.Git{Exe: h.gitExe, Env: env}
	return h, nil
}

func exeSuffix() string {
	if runtime.GOOS == "windows" {
		return ".exe"
	}
	return ""
}

// The page splits paths at "/", which Windows takes too: it hands them out that way, and they come back as the
// system writes them.
func web(path string) string { return filepath.ToSlash(path) }

func native(path string) string {
	// The page puts a "/" before a path of its own that is already absolute.
	if len(path) > 2 && path[0] == '/' && path[2] == ':' {
		path = path[1:]
	}
	return filepath.FromSlash(path)
}

type spawnArgs struct {
	ID    string            `json:"id"`
	Cwd   string            `json:"cwd"`
	Argv  []string          `json:"argv"`
	Cols  int               `json:"cols"`
	Rows  int               `json:"rows"`
	Extra map[string]string `json:"extra"`
	Asks  bool              `json:"asks"` // its agent may ask Still for something, by the name of the worker
}

func (h *host) spawn(a spawnArgs) (runs.Started, error) {
	if len(a.Argv) == 0 {
		return runs.Started{}, errors.New("Invalid run")
	}
	argv := append([]string{}, a.Argv...)
	if !filepath.IsAbs(native(argv[0])) {
		p := h.env.Which(argv[0])
		if p == "" {
			return runs.Started{}, fmt.Errorf("%s was not found on your PATH", argv[0])
		}
		argv[0] = p
	}
	argv[0] = native(argv[0])
	if a.Cols == 0 || a.Rows == 0 {
		a.Cols, a.Rows = 100, 30
	}
	extra := map[string]string{"TERM_PROGRAM_VERSION": version}
	for k, v := range a.Extra {
		extra[k] = v
	}
	env := h.env.For(false, extra)
	if a.Asks {
		for i, kv := range env {
			if k, v, _ := strings.Cut(kv, "="); strings.EqualFold(k, "PATH") {
				env[i] = k + "=" + v + string(os.PathListSeparator) + filepath.Dir(h.worker)
			}
		}
	}
	return h.runs.Spawn(a.ID, native(a.Cwd), argv, a.Cols, a.Rows, env)
}

func (h *host) workspace() string { return filepath.Join(h.data, "workspace.json") }

// saved is the workspace as it was last saved, for the page to read. One that is there and can't be read goes
// as the reason why, which is no workspace: the page then leaves the file alone until its user says to start
// over, where "" would be no file at all, and saved over at the first change.
func (h *host) saved() string {
	if h.remote != nil {
		h.remote.server.mine() // a Still with no window may be writing it this moment
	}
	raw, err := os.ReadFile(h.workspace())
	for i := 0; err != nil && !errors.Is(err, fs.ErrNotExist) && i < 20; i++ { // held for a moment, as while it is saved
		time.Sleep(10 * time.Millisecond)
		raw, err = os.ReadFile(h.workspace())
	}
	switch {
	case err == nil:
		return string(raw)
	case errors.Is(err, fs.ErrNotExist):
		return ""
	}
	return err.Error()
}

// saving is a workspace to write, and how its request hears that it is written. With no text there is nothing
// to write: it only hears when everything before it has been.
type saving struct {
	text string
	done func(error)
}

// keepSaving writes the workspaces the page sends, one at a time and in a goroutine of its own, so a slow disk
// holds up nothing that is typed. Of those that came in while it wrote, only the newest is written: it holds
// what the others did, and each of them is answered once that one is on disk.
func (h *host) keepSaving() {
	first := true
	for s := range h.saves {
		waiting := []func(error){s.done}
		for more := true; more; {
			select {
			case next := <-h.saves:
				waiting = append(waiting, next.done)
				if next.text != "" {
					s = next
				}
			default:
				more = false
			}
		}
		var err error
		if s.text != "" {
			if first {
				first = false
				h.keepUnreadable()
			}
			err = h.save(s.text)
		}
		for _, done := range waiting {
			done(err)
		}
	}
}

// keepUnreadable sets aside a saved workspace that isn't one, before the first save of a launch replaces it.
// The page saves over such a file only when its user said to start over, and it may still be mended by hand.
func (h *host) keepUnreadable() {
	raw, err := os.ReadFile(h.workspace())
	var w struct{ V int }
	if err != nil || len(raw) == 0 || utf8.Valid(raw) && json.Unmarshal(raw, &w) == nil && w.V == 1 {
		return
	}
	os.WriteFile(filepath.Join(h.data, "workspace.unreadable.json"), raw, 0o600)
}

// save replaces the saved workspace in one step, so a crash leaves the old one or the new.
func (h *host) save(text string) error {
	tmp := h.workspace() + ".tmp"
	if err := os.WriteFile(tmp, []byte(text), 0o600); err != nil {
		return err
	}
	// Windows won't replace a file that somebody has open, and a server on this computer reads this one, as a
	// virus scanner may. Both let go at once.
	err := os.Rename(tmp, h.workspace())
	for i := 0; err != nil && i < 20; i++ {
		time.Sleep(10 * time.Millisecond)
		err = os.Rename(tmp, h.workspace())
	}
	return err
}

// claudeTheme is the theme in the user's Claude settings, so Still can keep its variant.
func (h *host) claudeTheme() any {
	raw, err := os.ReadFile(filepath.Join(h.home, ".claude", "settings.json"))
	var cfg struct {
		Theme string `json:"theme"`
	}
	if err != nil || json.Unmarshal(raw, &cfg) != nil || cfg.Theme == "" {
		return nil
	}
	return cfg.Theme
}

// conversation is what was said in an agent's session here, as a server answers session.chat.
func (h *host) conversation(kind, id string, from, tail int) any {
	var file string
	switch kind {
	case "codex":
		if found, ok := h.codexSession(id).(map[string]any); ok {
			file = native(found["path"].(string))
		}
	case "agy":
		if len(id) >= 8 && !strings.ContainsAny(id, `/\.`) {
			file = filepath.Join(h.home, ".gemini", "antigravity-cli", "brain", id, ".system_generated", "logs", "transcript.jsonl")
		}
	default:
		if found, ok := h.transcript(id).(string); ok {
			file = native(found)
		}
	}
	if file == "" {
		return map[string]any{"error": "missing"}
	}
	return chat.Of(kind, file, from, tail)
}

func (h *host) transcript(id string) any {
	if id == "" || strings.ContainsAny(id, `/\.`) {
		return nil
	}
	dir := filepath.Join(h.home, ".claude", "projects")
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		f := filepath.Join(dir, e.Name(), id+".jsonl")
		if _, err := os.Stat(f); err == nil {
			return web(f)
		}
	}
	return nil
}
