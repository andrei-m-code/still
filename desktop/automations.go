// The folders of automations on this computer, as native/Automations.swift keeps them, which says how they lie: a change
// to one goes into both.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/andrei-m-code/still/shared/files"
)

type autoArgs struct {
	ID    string   `json:"id"`
	Note  string   `json:"note"`
	Name  string   `json:"name"`
	Text  string   `json:"text"`
	Use   []string `json:"use"`
	Run   string   `json:"run"`
	Input string   `json:"input"`
	Back  bool     `json:"back"`
	Keep  []string `json:"keep"`
	Rest  bool     `json:"rest"`
	Paths []string `json:"paths"`
}

func isAutomation(id string) bool {
	return plainName.MatchString(id) && id != "connectors" && id != "sessions"
}

func (h *host) autoCall(m string, raw json.RawMessage) (any, bool, error) {
	if !strings.HasPrefix(m, "auto.") {
		return nil, false, nil
	}
	if m == "auto.list" {
		return h.automations(), true, nil
	}
	a := arg[autoArgs](raw)
	if m == "auto.real" {
		return realFolders(a.Paths), true, nil
	}
	if !isAutomation(a.ID) {
		return nil, true, errBad
	}
	dir := h.connectorDir(a.ID)
	var v any = true
	var err error
	switch m {
	case "auto.make":
		for _, d := range []string{"scripts", "state", "out", "runs"} {
			err = errors.Join(err, os.MkdirAll(filepath.Join(dir, d), 0o700))
		}
		err = errors.Join(err, os.WriteFile(filepath.Join(dir, "SETUP.md"), []byte(a.Note), 0o600))
		v = map[string]string{"path": web(dir)}
	case "auto.write":
		if a.Name != "automation.json" && a.Name != "instructions.md" {
			return nil, true, errBad
		}
		next := filepath.Join(dir, a.Name+".new")
		if err = os.WriteFile(next, []byte(a.Text), 0o600); err == nil {
			err = os.Rename(next, filepath.Join(dir, a.Name))
		}
	case "auto.print":
		v, err = h.autoPrint(a.ID, a.Use, a.Rest)
	case "auto.begin":
		if !plainName.MatchString(a.Run) {
			return nil, true, errBad
		}
		run := filepath.Join(dir, "runs", a.Run)
		if err = os.MkdirAll(run, 0o700); err == nil {
			err = os.WriteFile(filepath.Join(run, "input.txt"), []byte(a.Input), 0o600)
		}
	case "auto.state":
		if !plainName.MatchString(a.Run) {
			return nil, true, errBad
		}
		v, err = autoState(dir, a.Run, a.Back)
	case "auto.clear":
		all, _ := os.ReadDir(filepath.Join(dir, "runs"))
		for _, e := range all {
			if plainName.MatchString(e.Name()) && !slices.Contains(a.Keep, e.Name()) {
				err = errors.Join(err, os.RemoveAll(filepath.Join(dir, "runs", e.Name())))
			}
		}
	case "auto.remove":
		err = os.RemoveAll(dir)
	default:
		return nil, false, nil
	}
	return v, true, err
}

func (h *host) automations() []map[string]any {
	out := []map[string]any{}
	all, _ := os.ReadDir(h.connectorDir())
	for _, e := range all {
		if !e.IsDir() || !isAutomation(e.Name()) {
			continue
		}
		dir := h.connectorDir(e.Name())
		text := func(name string) any {
			if raw, err := os.ReadFile(filepath.Join(dir, name)); err == nil && len(raw) <= 256<<10 {
				return strings.ToValidUTF8(string(raw), "\uFFFD")
			}
			return nil
		}
		out = append(out, map[string]any{"id": e.Name(), "path": web(dir), "about": text("automation.json"), "instructions": text("instructions.md")})
	}
	return out
}

// autoPrint is a fingerprint of all that decides what a run does: its files, but what runs write themselves, and the
// connectors it uses. `rest` leaves out the two texts that its page writes.
func (h *host) autoPrint(id string, use []string, rest bool) (string, error) {
	sum := sha256.New()
	leaving := []string{"state", "state.before", "out", "runs", "SETUP.md"}
	if rest {
		leaving = append(leaving, "automation.json", "instructions.md")
	}
	if err := addFiles(sum, h.connectorDir(id), "auto", leaving...); err != nil {
		return "", err
	}
	use = slices.Clone(use)
	slices.Sort(use)
	for _, c := range slices.Compact(use) {
		if !plainName.MatchString(c) {
			return "", errBad
		}
		if err := addFiles(sum, h.connectorDir("connectors", c), "connector "+c, append(connectorTold, connectorOwn...)...); err != nil {
			return "", err
		}
	}
	return hex.EncodeToString(sum.Sum(nil)), nil
}

func addFiles(sum io.Writer, dir, name string, leaving ...string) error {
	files := []string{}
	err := filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			if path == dir && errors.Is(err, os.ErrNotExist) {
				return filepath.SkipDir
			}
			return err
		}
		if path == dir {
			return nil
		}
		rel, _ := filepath.Rel(dir, path)
		// What Python makes of a script by itself, and the Finder's own.
		if n := d.Name(); n == "__pycache__" || n == ".DS_Store" || slices.Contains(leaving, rel) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if !d.IsDir() {
			files = append(files, filepath.ToSlash(rel))
		}
		if len(files) > 20_000 {
			return errors.New("There are too many files in its folder to look after.")
		}
		return nil
	})
	if err != nil {
		return err
	}
	slices.Sort(files)
	io.WriteString(sum, name+"\x00")
	for _, p := range files {
		io.WriteString(sum, p+"\x00")
		full := filepath.Join(dir, filepath.FromSlash(p))
		if to, err := os.Readlink(full); err == nil {
			io.WriteString(sum, "-> "+to+"\x00")
			continue
		}
		f, err := os.Open(full)
		if err != nil {
			return err
		}
		one := sha256.New()
		_, err = io.Copy(one, f)
		f.Close()
		if err != nil {
			return err
		}
		sum.Write(one.Sum(nil))
	}
	return nil
}

// realFolders says where folders really are, past every link, `..` and another spelling. Nothing for one that isn't there.
func realFolders(paths []string) []any {
	out := []any{}
	for _, p := range paths {
		if st, err := os.Stat(native(p)); err != nil || !st.IsDir() {
			out = append(out, nil)
		} else {
			out = append(out, web(files.Real(native(p))))
		}
	}
	return out
}

// autoState sets aside what an automation remembers as a run begins, or puts that back where the run came to nothing. It
// is kept under the run's name, which it has only once it is whole, so a run never puts back what another one set aside.
func autoState(dir, run string, back bool) (bool, error) {
	now, all := filepath.Join(dir, "state"), filepath.Join(dir, "state.before")
	was, part := filepath.Join(all, run), filepath.Join(all, ".part")
	if back {
		if _, err := os.Stat(was); err != nil {
			return false, nil
		}
		return true, errors.Join(os.RemoveAll(now), os.Rename(was, now))
	}
	if err := errors.Join(os.RemoveAll(all), os.MkdirAll(now, 0o700), os.MkdirAll(all, 0o700)); err != nil {
		return false, err
	}
	if err := os.CopyFS(part, os.DirFS(now)); err != nil {
		return false, err
	}
	return true, os.Rename(part, was)
}
