// The folders of automations on this computer, as native/Automations.swift keeps them, which says how they lie: a change
// to one goes into both.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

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
	Files *string  `json:"files"`
	watched
}

func (h *host) autoCall(m string, raw json.RawMessage) (any, bool, error) {
	if !strings.HasPrefix(m, "auto.") {
		return nil, false, nil
	}
	if m == "auto.list" {
		return h.automations(), true, nil
	}
	if m == "auto.beat" { // a page out of sight has slow timers, but hears answers
		time.Sleep(5 * time.Second)
		return true, true, nil
	}
	a := arg[autoArgs](raw)
	if m == "auto.real" {
		return realFolders(a.Paths), true, nil
	}
	if !plainName.MatchString(a.ID) {
		return nil, true, errBad
	}
	dir := h.folder("automations", a.ID)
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
		if err == nil && a.Files != nil {
			err = os.WriteFile(filepath.Join(run, "files.txt"), []byte(*a.Files), 0o600)
		}
	case "auto.files":
		v, err = filesIn(filepath.Join(dir, "seen.json"), a.watched)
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
	all, _ := os.ReadDir(h.folder("automations"))
	for _, e := range all {
		if !e.IsDir() || !plainName.MatchString(e.Name()) {
			continue
		}
		dir := h.folder("automations", e.Name())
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
	leaving := []string{"state", "state.before", "out", "runs", "SETUP.md", "seen.json", "seen.json.new"}
	if rest {
		leaving = append(leaving, "automation.json", "instructions.md")
	}
	if err := addFiles(sum, h.folder("automations", id), "auto", leaving...); err != nil {
		return "", err
	}
	use = slices.Clone(use)
	slices.Sort(use)
	for _, c := range slices.Compact(use) {
		if !plainName.MatchString(c) {
			return "", errBad
		}
		if err := addFiles(sum, h.folder("connectors", c), "connector "+c, append(connectorTold, connectorOwn...)...); err != nil {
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

// watched is a folder that an automation looks at. With another key than the last time, all that is there counts as seen.
// Take are files that are looked after now, as the page knows them, or as they are where it names no mark.
type watched struct {
	Folder string             `json:"folder"`
	Key    string             `json:"key"`
	Names  []string           `json:"names"`
	Inside bool               `json:"inside"`
	Gone   bool               `json:"gone"`
	Take   map[string]*string `json:"take"`
}
type seenFiles struct {
	Key   string            `json:"key"`
	Files map[string]string `json:"files"`
	Dev   uint64            `json:"dev,omitempty"`
}

// filesIn says what is different in a folder that an automation watches since it was last looked after, which seen.json
// beside its files keeps: each file's size and time.
func filesIn(kept string, a watched) (map[string]any, error) {
	began, top := time.Now(), native(a.Folder)
	now, times, count := map[string]string{}, map[string]time.Time{}, 0
	for i, n := range a.Names {
		a.Names[i] = strings.ToLower(n)
	}
	err := filepath.WalkDir(top, func(path string, d os.DirEntry, err error) error {
		if path == top {
			return err
		}
		if err != nil {
			return nil // a folder in it that can't be read, or is gone again
		}
		if count++; count > 20_000 {
			return errFull
		}
		n := strings.ToLower(d.Name())
		// Hidden ones, what a program keeps beside a file that is open, and downloads that aren't done.
		if strings.HasPrefix(n, ".") || strings.HasPrefix(n, "~$") || n == "node_modules" || slices.Contains([]string{".crdownload", ".part", ".partial", ".download", ".tmp"}, filepath.Ext(n)) || d.IsDir() && !a.Inside {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() || len(a.Names) > 0 && !slices.ContainsFunc(a.Names, func(p string) bool { ok, _ := filepath.Match(p, n); return ok }) {
			return nil
		}
		if st, err := d.Info(); err == nil && st.Size() > 0 {
			rel, _ := filepath.Rel(top, path)
			now[web(rel)], times[web(rel)] = fmt.Sprintf("%d:%d", st.Size(), st.ModTime().UnixMilli()), st.ModTime()
		}
		return nil
	})
	if errors.Is(err, errFull) {
		return nil, err
	}
	st, e := os.Stat(top)
	if err = errors.Join(err, e); err == nil && !st.IsDir() {
		err = os.ErrNotExist
	}
	if errors.Is(err, os.ErrPermission) {
		return map[string]any{"away": "denied"}, nil
	} else if err != nil {
		return map[string]any{"away": "gone"}, nil
	}

	var was seenFiles
	raw, _ := os.ReadFile(kept)
	known := json.Unmarshal(raw, &was) == nil && was.Key == a.Key && was.Files != nil
	dev := files.Device(st)
	// Linux leaves an empty folder where a disk was. On a Mac and on Windows the folder goes with it.
	if known && len(now) == 0 && len(was.Files) > 0 && was.Dev != dev {
		return map[string]any{"away": "gone"}, nil
	}
	seen := seenFiles{Key: a.Key, Files: maps.Clone(now), Dev: dev}
	if known {
		seen.Files = maps.Clone(was.Files)
	}
	for p, mark := range a.Take {
		m := now[p]
		if mark != nil {
			m = *mark
		}
		if seen.Files[p] = m; m == "" {
			delete(seen.Files, p)
		}
	}
	changes := [][3]string{}
	for p := range seen.Files {
		if _, there := now[p]; !there && a.Gone {
			changes = append(changes, [3]string{p, "gone", ""})
		} else if !there {
			delete(seen.Files, p) // one that comes back is new
		}
	}
	for p, mark := range now {
		if had, ok := seen.Files[p]; !ok {
			changes = append(changes, [3]string{p, "new", mark})
		} else if had != mark {
			changes = append(changes, [3]string{p, "changed", mark})
		}
	}
	if !known || was.Dev != dev || !maps.Equal(was.Files, seen.Files) {
		next, _ := json.Marshal(seen)
		if err := errors.Join(os.WriteFile(kept+".new", next, 0o600), os.Rename(kept+".new", kept)); err != nil {
			return nil, err
		}
	}
	slices.SortFunc(changes, func(x, y [3]string) int { return strings.Compare(x[0], y[0]) })
	newest := slices.SortedFunc(maps.Keys(times), func(x, y string) int { return times[y].Compare(times[x]) })
	return map[string]any{"changes": changes[:min(len(changes), 1000)], "newest": newest[:min(len(newest), 3)], "ms": time.Since(began).Milliseconds()}, nil
}

var errFull = errors.New("There are too many files in the folder it watches.")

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
