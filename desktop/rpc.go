// The requests the page makes, answered as the Mac app's switch in native/App.swift answers them.
package main

import (
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/andrei-m-code/still/shared/chat"
	"github.com/andrei-m-code/still/shared/git"
	"github.com/andrei-m-code/still/shared/runs"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// shell is what only the window toolkit can do.
type shell struct {
	app *application.App
	win *application.WebviewWindow
}

// arg reads a request's arguments. What is missing stays zero.
func arg[T any](raw json.RawMessage) (v T) {
	json.Unmarshal(raw, &v)
	return v
}

type pathArg struct {
	Path string `json:"path"`
	Top  string `json:"top"`
	Root string `json:"root"`
	Kind string `json:"kind"`
	Text string `json:"text"`
	App  string `json:"app"`
	Host string `json:"host"` // the server a request is for
}

// inOrder are requests whose effect depends on their place among the other messages.
var inOrder = map[string]bool{"run.attach": true, "run.signal": true}

var errNotYet = errors.New("Not available on Windows yet.")

func (h *host) call(ui shell, m string, raw json.RawMessage) (any, error) {
	p := arg[pathArg](raw)
	// A request that names a server is that server's to answer.
	if p.Host != "" || strings.HasPrefix(m, "connect.") || strings.HasPrefix(m, "cloud.") {
		v, err := h.remote.call(p.Host, m, raw)
		if m == "cloud.browser" && err == nil && !h.hidden { // back from the browser
			ui.win.Focus()
		}
		return v, err
	}
	if r, ok, err := h.agentCall(m, raw); ok {
		return r, err
	}
	if r, ok, err := h.connectorCall(m, raw); ok {
		return r, err
	}
	if r, ok, err := h.autoCall(m, raw); ok {
		return r, err
	}
	switch m {
	case "ready":
		return map[string]any{"fullscreen": false, "focused": true}, nil
	case "env":
		orNil := func(s string) any {
			if s == "" {
				return nil
			}
			return web(s)
		}
		return map[string]any{"shell": web(h.shell), "claude": orNil(h.env.Which("claude")), "codex": orNil(h.env.Which("codex")), "agy": orNil(h.env.Which("agy")),
			"git": orNil(h.gitExe), "claudeTheme": h.claudeTheme(), "codexOpen": runs.CodexOpen(h.codexHome())}, nil

	case "run.spawn":
		return h.spawn(arg[spawnArgs](raw))
	case "run.attach":
		return h.att.attach(arg[struct{ ID string }](raw).ID), nil
	case "run.signal":
		a := arg[struct {
			ID  string
			Sig int
		}](raw)
		if a.Sig == 0 {
			a.Sig = 1
		}
		h.att.signal(a.ID, a.Sig)
		return true, nil
	case "run.status":
		return h.att.status(arg[struct{ IDs []string }](raw).IDs), nil
	case "run.history":
		a := arg[struct {
			ID  string
			Max int
		}](raw)
		if a.Max == 0 {
			a.Max = 4 << 20
		}
		return h.att.history(a.ID, a.Max), nil
	case "run.plugin":
		a := arg[struct{ ID, MCP, Rule string }](raw)
		dir, err := h.runs.Plugin(a.ID, a.MCP, a.Rule)
		return web(dir), err
	case "run.delete":
		for _, id := range arg[struct{ IDs []string }](raw).IDs {
			h.runs.Delete(id)
		}
		return true, nil
	case "run.bytes":
		return h.att.historyBytes(), nil

	case "fs.list":
		top := ""
		if p.Top != "" {
			top = native(p.Top)
		}
		return h.files.List(native(p.Path), top), nil
	case "fs.read":
		max := arg[struct{ Max int }](raw).Max
		if max <= 0 {
			max = 2 << 20
		}
		return h.files.Read(native(p.Path), max), nil
	case "fs.bytes":
		return h.files.Bytes(native(p.Path), arg[struct{ Max int64 }](raw).Max), nil
	case "fs.stat":
		return h.files.Stat(native(p.Path)), nil
	case "fs.write":
		a := arg[struct {
			Text  *string
			Mtime *float64
		}](raw)
		if a.Text == nil {
			return nil, errors.New("Bad request")
		}
		return h.files.Write(native(p.Path), *a.Text, a.Mtime), nil
	case "fs.real":
		full := native(p.Path)
		if real, err := filepath.EvalSymlinks(full); err == nil {
			full = real
		}
		return web(full), nil
	case "fs.walk":
		return h.files.Walk(native(p.Path), 60000), nil

	case "git.info":
		return h.git.Info(native(p.Path)), nil
	case "git.status":
		return h.git.Status(native(p.Path)), nil
	case "git.diff":
		return h.git.Diff(native(p.Root), p.Path, p.Kind), nil
	case "git.act":
		return h.git.Act(native(p.Root), arg[git.Act](raw)), nil

	case "claude.transcript":
		return h.transcript(arg[struct{ ID string }](raw).ID), nil
	case "chat.tail":
		if path, ok := h.transcript(arg[struct{ ID string }](raw).ID).(string); ok {
			return chat.Tail(native(path)), nil
		}
		return "", nil
	case "chat.keep":
		a := arg[struct{ ID, Cwd, Text string }](raw)
		return true, chat.Keep(h.home, a.ID, a.Cwd, a.Text)

	case "login.get":
		return h.login(atLogin{})
	case "login.set":
		return h.login(arg[atLogin](raw))

	case "update.check":
		r, err := h.newer()
		if r == nil || err != nil {
			return nil, err
		}
		return map[string]string{"version": r.version}, nil
	case "update.fetch", "update.install": // answered once the new version is here; to install it, Still then quits, which may still ask
		h.remote.server.alone() // a Still with no window may be fetching it too
		v, err := h.prepare()
		if err != nil {
			return nil, err
		}
		if m == "update.install" {
			go h.quitInto(arg[struct{ Unasked bool }](raw).Unasked)
		}
		return map[string]string{"version": v}, nil
	case "notify":
		return h.notify(ui, raw)
	case "appearance":
		return h.appearance(ui, raw)

	case "dialog.folder":
		if h.hidden {
			return nil, nil
		}
		a := arg[struct {
			Message string
			Dir     string
		}](raw)
		d := ui.app.Dialog.OpenFile().CanChooseDirectories(true).CanChooseFiles(false).CanCreateDirectories(true).AttachToWindow(ui.win)
		d.SetTitle(a.Message)
		if a.Dir != "" {
			d.SetDirectory(native(a.Dir))
		}
		picked, err := d.PromptForSingleSelection()
		if err != nil || picked == "" { // cancelled
			return nil, nil
		}
		return web(picked), nil
	case "dialog.save":
		return h.dialogSave(ui, raw), nil
	case "dialog.files":
		return h.dialogFiles(ui, raw), nil
	case "attach":
		return attach(raw), nil
	case "dialog.open":
		return h.dialogOpen(ui, raw), nil

	case "open.url":
		s := arg[struct{ URL string }](raw).URL
		if u, err := url.Parse(s); err == nil && (u.Scheme == "http" || u.Scheme == "https") {
			return true, ui.app.Browser.OpenURL(s)
		}
		return true, nil
	case "open.file":
		if p.App == "com.apple.Terminal" { // the page's name for the system's terminal, asked for with a folder
			return true, openTerminal(native(p.Path), h.shell)
		}
		return true, h.openInEditor(native(p.Path), p.App)
	case "reveal":
		return true, reveal(native(p.Path))
	case "clip.write":
		ui.app.Clipboard.SetText(p.Text)
		return true, nil
	}
	return nil, errNotYet
}

// openInEditor opens a file to be read, in the editor chosen in Settings or the first one found. Never with what
// the system would do with its type: that runs scripts.
func (h *host) openInEditor(path, chosen string) error {
	if st, err := os.Stat(path); err != nil || st.IsDir() {
		return errors.New("That file isn’t there.")
	}
	editor := ""
	if chosen != "" {
		if editor = h.editor(chosen); editor == "" {
			return errors.New("The editor in Settings wasn’t found. Give the full path of its program.")
		}
	}
	if runtime.GOOS != "windows" {
		// Only an editor by name, with a window of its own: xdg-open would go by the file's type, and that can run it.
		for _, name := range []string{"code", "cursor", "codium", "subl", "gnome-text-editor", "gedit", "kate", "mousepad", "xed"} {
			if editor != "" {
				break
			}
			editor = h.env.Which(name)
		}
		if editor == "" {
			return errors.New("No editor was found. Name one in Settings.")
		}
		return launch(exec.Command(editor, path))
	}
	for _, name := range []string{"code", "cursor", "sublime text"} {
		if editor != "" {
			break
		}
		editor = installed(name)
	}
	if editor == "" {
		editor = "notepad.exe"
	}
	return launch(exec.Command(editor, path))
}

// launch starts a program that is the user's from then on. It is waited for all the same: on Linux one that
// ends with nobody waiting stays in the system's list of processes for as long as Still runs.
func launch(cmd *exec.Cmd) error {
	if err := cmd.Start(); err != nil {
		return err
	}
	go cmd.Wait()
	return nil
}

// editor is the program a name or a path from Settings means. On Windows only an .exe: a batch file is run by
// cmd.exe, which would take commands out of the opened file's name.
func (h *host) editor(chosen string) string {
	if p := installed(strings.ToLower(chosen)); p != "" {
		return p
	}
	p := chosen
	if !filepath.IsAbs(p) {
		p = h.env.Which(chosen)
	}
	if runtime.GOOS == "windows" && !strings.EqualFold(filepath.Ext(p), ".exe") {
		return ""
	}
	if st, err := os.Stat(p); err != nil || st.IsDir() {
		return ""
	}
	return p
}

// installed is where Windows keeps an editor known by name, which the PATH leads to only through a batch file.
func installed(name string) string {
	if runtime.GOOS != "windows" {
		return ""
	}
	local, all := filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs"), os.Getenv("ProgramFiles")
	places := map[string][]string{
		"code":         {filepath.Join(local, "Microsoft VS Code", "Code.exe"), filepath.Join(all, "Microsoft VS Code", "Code.exe")},
		"cursor":       {filepath.Join(local, "cursor", "Cursor.exe")},
		"sublime text": {filepath.Join(all, "Sublime Text", "sublime_text.exe")},
	}
	if name == "visual studio code" {
		name = "code"
	}
	for _, p := range places[name] {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	return ""
}

func reveal(path string) error {
	if runtime.GOOS != "windows" {
		return launch(exec.Command("xdg-open", filepath.Dir(path)))
	}
	cmd := exec.Command("explorer.exe")
	cmd.SysProcAttr = explorerSelect(path)
	return launch(cmd)
}
