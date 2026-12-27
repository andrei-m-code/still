// Where the app keeps its things, and the environment its sessions start in.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/andrei-m-code/still/server/internal/files"
	"github.com/andrei-m-code/still/server/internal/git"
	"github.com/andrei-m-code/still/server/internal/runs"
)

const version = "0.0.4"

type host struct {
	custom bool   // STILL_DATA_DIR points a development copy at separate data
	hidden bool   // STILL_HIDDEN: off the screen, and native dialogs answer as cancelled
	data   string // the data folder
	home   string
	worker string
	shell  string
	env    *runs.Env // what sessions start in, and where programs are found
	gitExe string

	runs  *runs.Manager
	att   *attachments
	wake  chan wake // what the page asks of Keep Awake
	files files.Files
	git   git.Git
	saves sync.Mutex

	remote *connector // servers this computer has joined
}

func newHost(out *outbox) (*host, error) {
	h := &host{hidden: os.Getenv("STILL_HIDDEN") == "1", wake: make(chan wake, 8)}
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
	h.worker = filepath.Join(filepath.Dir(exe), "still-worker"+exeSuffix())
	runsDir := filepath.Join(h.data, "runs")
	if h.runs, err = runs.New(runsDir, h.worker); err != nil {
		return nil, err
	}
	h.att = newAttachments(h.runs, runsDir, out)
	h.remote = newConnector(h.data, out)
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
	return h.runs.Spawn(a.ID, native(a.Cwd), argv, a.Cols, a.Rows, h.env.For(false, extra))
}

func (h *host) workspace() string { return filepath.Join(h.data, "workspace.json") }

// save replaces the saved workspace in one step, so a crash leaves the old one or the new.
func (h *host) save(text string) error {
	h.saves.Lock()
	defer h.saves.Unlock()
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
