// The panels projects are exported to and imported from, as the Mac app's dialog.save and dialog.open.
package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"unicode"
)

const exportLimit = 10 << 20

func failed(err error) map[string]any { return map[string]any{"error": err.Error()} }

func (h *host) dialogSave(ui shell, raw json.RawMessage) any {
	if h.hidden {
		return nil
	}
	a := arg[struct{ Name, Text string }](raw)
	path, err := ui.app.Dialog.SaveFile().AttachToWindow(ui.win).SetFilename(a.Name).
		AddFilter("Still projects", "*.stillprojects").PromptForSingleSelection()
	if err != nil || path == "" { // cancelled
		return nil
	}
	if err := os.WriteFile(path, []byte(a.Text), 0o600); err != nil {
		return failed(err)
	}
	return map[string]any{"path": web(path)}
}

func (h *host) dialogOpen(ui shell, raw json.RawMessage) any {
	if h.hidden {
		return nil
	}
	d := ui.app.Dialog.OpenFile().CanChooseDirectories(false).CanChooseFiles(true).AttachToWindow(ui.win)
	d.SetTitle(arg[struct{ Message string }](raw).Message)
	path, err := d.AddFilter("Still projects", "*.stillprojects;*.json").PromptForSingleSelection()
	if err != nil || path == "" {
		return nil
	}
	return readExport(path)
}

// dialogFiles asks for the files a message takes along.
func (h *host) dialogFiles(ui shell, raw json.RawMessage) any {
	if h.hidden {
		return nil
	}
	d := ui.app.Dialog.OpenFile().CanChooseDirectories(false).CanChooseFiles(true).AttachToWindow(ui.win)
	d.SetTitle(arg[struct{ Message string }](raw).Message)
	picked, err := d.PromptForMultipleSelection()
	if err != nil || len(picked) == 0 {
		return nil
	}
	out := []map[string]any{}
	for _, p := range picked {
		out = append(out, map[string]any{"path": web(p), "dir": false})
	}
	return out
}

// attach keeps a picture off the clipboard as a file, where the system clears up by itself, for an agent to read.
func attach(raw json.RawMessage) map[string]any {
	a := arg[struct {
		Name string
		Data []byte
	}](raw)
	dir, err := os.MkdirTemp("", "still-")
	if err != nil {
		return failed(err)
	}
	// Agents take a path off their prompt line: a name with nothing to quote is read the same by all of them.
	name := strings.Map(func(r rune) rune {
		if r < 128 && (unicode.IsLetter(r) || unicode.IsDigit(r) || strings.ContainsRune("._-", r)) {
			return r
		}
		return '-'
	}, a.Name)
	path := filepath.Join(dir, "a-"+name[max(0, len(name)-80):])
	if err := os.WriteFile(path, a.Data, 0o600); err != nil {
		return failed(err)
	}
	return map[string]any{"path": web(path)}
}

func readExport(path string) map[string]any {
	st, err := os.Stat(path)
	if err != nil {
		return failed(err)
	}
	if st.Size() > exportLimit {
		return map[string]any{"error": "This file is too large to be an export from Still."}
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return failed(err)
	}
	return map[string]any{"text": string(data)}
}
