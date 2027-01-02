// Package files lists, reads and saves a project's files, with the answers Still's page already knows from
// its own Mac (FS in native/System.swift).
package files

import (
	"bytes"
	"errors"
	"io"
	"io/fs"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/andrei-m-code/still/shared/proc"
)

// Files reads and writes with the help of Git, when it is there.
type Files struct {
	// Git is the path of the git program, or "" when there is none.
	Git string
	// Env is the environment git runs in.
	Env []string
}

// Entry is one name in a folder.
type Entry struct {
	Name    string `json:"n"`
	Dir     bool   `json:"d"`
	Link    bool   `json:"l,omitempty"`
	Outside bool   `json:"out,omitempty"` // a link that leads out of the project
	Ignored bool   `json:"ig,omitempty"`  // by Git
}

// Within reports whether path is top or lies under it. Both must be clean and absolute.
func Within(top, path string) bool {
	sep := string(filepath.Separator)
	return path == top || strings.HasPrefix(path, strings.TrimSuffix(top, sep)+sep)
}

// List names what a folder holds, folders first. With top, the project's folder, it marks what Git ignores and
// links that lead out of the project.
func (f *Files) List(dir, top string) []Entry {
	names, err := os.ReadDir(dir)
	if err != nil {
		return []Entry{}
	}
	realTop := ""
	if top != "" {
		realTop = Real(top)
	}
	out := make([]Entry, 0, len(names))
	var ask []string
	for _, d := range names {
		n := d.Name()
		if n == ".git" || n == ".DS_Store" {
			continue
		}
		// The listing itself says what each name is: asking again would be a call for every one of them.
		e := Entry{Name: n, Dir: d.IsDir(), Link: d.Type()&(fs.ModeSymlink|fs.ModeIrregular) != 0} // irregular: a junction on Windows
		if e.Link {
			p := filepath.Join(dir, n)
			if t, err := os.Stat(p); err == nil {
				e.Dir = t.IsDir()
			}
			if realTop != "" {
				e.Outside = !Within(realTop, Real(p))
			}
		}
		out = append(out, e)
		if e.Dir && !e.Link { // git stops at a path that leads through a link, so a link is asked about as itself
			ask = append(ask, n+"/")
		} else {
			ask = append(ask, n)
		}
	}
	if top != "" && len(ask) > 0 && f.Git != "" {
		r := proc.Run(f.Git, append(GitArgs(), "check-ignore", "-z", "--stdin"),
			proc.Options{Dir: dir, Env: GitEnv(f.Env), Input: []byte(strings.Join(ask, "\x00") + "\x00"), Timeout: 5 * time.Second})
		ignored := map[string]bool{}
		for _, n := range bytes.Split(r.Out, []byte{0}) {
			if len(n) > 0 {
				ignored[strings.Trim(string(n), "/")] = true
			}
		}
		for i := range out {
			out[i].Ignored = ignored[out[i].Name]
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Dir != out[j].Dir {
			return out[i].Dir
		}
		return natural(out[i].Name, out[j].Name)
	})
	return out
}

// natural orders names the way Finder does, near enough: without regard to case, and with numbers by value.
func natural(a, b string) bool {
	la, lb := strings.ToLower(a), strings.ToLower(b)
	i, j := 0, 0
	for i < len(la) && j < len(lb) {
		ca, cb := la[i], lb[j]
		if digit(ca) && digit(cb) {
			si, sj := i, j
			for i < len(la) && digit(la[i]) {
				i++
			}
			for j < len(lb) && digit(lb[j]) {
				j++
			}
			na, nb := strings.TrimLeft(la[si:i], "0"), strings.TrimLeft(lb[sj:j], "0")
			if len(na) != len(nb) {
				return len(na) < len(nb)
			}
			if na != nb {
				return na < nb
			}
			continue
		}
		if ca != cb {
			return ca < cb
		}
		i++
		j++
	}
	if len(la)-i != len(lb)-j {
		return len(la)-i < len(lb)-j
	}
	return a < b
}

func digit(c byte) bool { return c >= '0' && c <= '9' }

// millis is a file's time of change as the page keeps it: milliseconds, with a fraction.
func millis(st fs.FileInfo) float64 { return float64(st.ModTime().UnixNano()) / 1e6 }

// Content is a file as read.
type Content struct {
	Error string  `json:"error,omitempty"`
	Bin   bool    `json:"bin,omitempty"`
	Text  *string `json:"text,omitempty"`
	Size  int64   `json:"size"`
	Trunc bool    `json:"trunc"`
	Mtime float64 `json:"mtime"`
	Lossy bool    `json:"lossy"` // it isn't UTF-8, so what shows is not what the file holds, and saving would change it
}

// special reports whether a path leads to a pipe, a socket or a device: opening one may wait for its other end
// for ever, and reading one may never end. (Not "isn't regular": Windows says that of files of several kinds.)
func special(st fs.FileInfo) bool {
	return st.Mode()&(fs.ModeNamedPipe|fs.ModeSocket|fs.ModeDevice|fs.ModeCharDevice) != 0
}

// Read reads up to max bytes of a file as text.
func (f *Files) Read(path string, max int) Content {
	st, err := os.Stat(path)
	if err != nil {
		return Content{Error: reason(err)}
	}
	if st.IsDir() {
		return Content{Error: "Is a folder"}
	}
	if special(st) {
		return Content{Error: "Not a file"}
	}
	h, err := os.Open(path)
	if err != nil {
		return Content{Error: "Permission denied"}
	}
	defer h.Close()
	d, _ := io.ReadAll(io.LimitReader(h, int64(max)))
	probe := d
	if len(probe) > 8000 {
		probe = probe[:8000]
	}
	if bytes.IndexByte(probe, 0) >= 0 {
		return Content{Bin: true, Size: st.Size(), Mtime: millis(st)}
	}
	lossy := !utf8.Valid(d)
	text := strings.ToValidUTF8(string(d), "\uFFFD")
	cut := st.Size() > int64(max)
	if cut {
		if nl := strings.LastIndexByte(text, '\n'); nl >= 0 {
			text = text[:nl+1]
		}
	}
	return Content{Text: &text, Size: st.Size(), Trunc: cut, Mtime: millis(st), Lossy: lossy}
}

// Bytes is a file as it is, for a picture to show or a file to send to another computer.
type Bytes struct {
	Error string `json:"error,omitempty"`
	Data  []byte `json:"data,omitempty"` // base64 in JSON
	Size  int64  `json:"size"`
	Big   bool   `json:"big,omitempty"` // over what was asked for, and so left where it is
}

// Bytes reads a whole file of at most max bytes.
func (f *Files) Bytes(path string, max int64) Bytes {
	st, err := os.Stat(path)
	switch {
	case err != nil:
		return Bytes{Error: reason(err)}
	case st.IsDir():
		return Bytes{Error: "Is a folder"}
	case special(st):
		return Bytes{Error: "Not a file"}
	case st.Size() > max:
		return Bytes{Size: st.Size(), Big: true}
	}
	h, err := os.Open(path)
	if err != nil {
		return Bytes{Error: "Permission denied"}
	}
	defer h.Close()
	d, err := io.ReadAll(io.LimitReader(h, max+1))
	if err != nil {
		return Bytes{Error: reason(err)}
	}
	if int64(len(d)) > max { // it grew meanwhile
		return Bytes{Size: st.Size(), Big: true}
	}
	return Bytes{Data: d, Size: int64(len(d))}
}

// Keep writes a file that goes along with a message where the system clears up by itself, for an agent to read,
// and returns where it is.
func Keep(name string, data []byte) (string, error) {
	dir, err := os.MkdirTemp("", "still-")
	if err != nil {
		return "", err
	}
	// Agents take a path off their prompt line: a name with nothing to quote is read the same by all of them.
	name = strings.Map(func(r rune) rune {
		if r < 128 && (unicode.IsLetter(r) || unicode.IsDigit(r) || strings.ContainsRune("._-", r)) {
			return r
		}
		return '-'
	}, name)
	path := filepath.Join(dir, "a-"+name[max(0, len(name)-80):])
	return path, os.WriteFile(path, data, 0o600)
}

// Saved is the answer to a save.
type Saved struct {
	Error    string  `json:"error,omitempty"`
	Conflict bool    `json:"conflict,omitempty"` // the file changed since it was read
	Mtime    float64 `json:"mtime,omitempty"`
}

// Write saves an edited file in place, keeping its mode and links. With mtime, only when the file hasn't
// changed on disk since it was read at that time.
func (f *Files) Write(path, text string, mtime *float64) Saved {
	st, err := os.Stat(path)
	if err != nil {
		return Saved{Error: "This file no longer exists."}
	}
	if st.IsDir() {
		return Saved{Error: "Is a folder"}
	}
	if special(st) {
		return Saved{Error: "Not a file"}
	}
	if mtime != nil && math.Abs(*mtime-millis(st)) > 1 {
		return Saved{Conflict: true}
	}
	h, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return Saved{Error: "Still can’t write this file. Check its permissions."}
	}
	defer h.Close()
	// Written over what is there and cut to length after, so the file is never empty on the way. When the new
	// text doesn't go in (a full disk), what was there is put back.
	old, _ := io.ReadAll(h)
	put := func(d []byte) error {
		if _, err := h.WriteAt(d, 0); err != nil {
			return err
		}
		if err := h.Truncate(int64(len(d))); err != nil {
			return err
		}
		return h.Sync()
	}
	if err := put([]byte(text)); err != nil {
		why := reason(err)
		if put(old) != nil {
			why += " The file may be incomplete now."
		}
		return Saved{Error: why}
	}
	if now, err := os.Stat(path); err == nil {
		return Saved{Mtime: millis(now)}
	}
	return Saved{Mtime: millis(st)}
}

// Info is what is known of a path without reading it.
type Info struct {
	Exists bool    `json:"exists"`
	Dir    bool    `json:"dir,omitempty"`
	Size   int64   `json:"size,omitempty"`
	Mtime  float64 `json:"mtime,omitempty"`
	Dev    uint64  `json:"dev,omitempty"`
	Ino    uint64  `json:"ino,omitempty"`
}

// Stat looks at a path.
func (f *Files) Stat(path string) Info {
	st, err := os.Stat(path)
	if err != nil {
		return Info{}
	}
	dev, ino := identity(st)
	return Info{Exists: true, Dir: st.IsDir(), Size: st.Size(), Mtime: millis(st), Dev: dev, Ino: ino}
}

// GitArgs come before the command wherever Still calls git by itself, to read. A repository's own config and hooks
// can name programs for git to run, and a folder that is only looked at must not run any: no file system monitor,
// no hooks, and no repository that merely lies among the files, which a clone can bring along.
func GitArgs() []string {
	return []string{"--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "safe.bareRepository=explicit"}
}

// GitEnv is env for those calls. An object that is missing stays missing: git would fetch it with the program
// the repository names.
func GitEnv(env []string) []string { return append(append([]string{}, env...), "GIT_NO_LAZY_FETCH=1") }

// skipped are folders nobody wants in quick open, when Git isn't there to say what is ignored.
var skipped = map[string]bool{"node_modules": true, ".git": true, "build": true, "dist": true, ".next": true, "target": true, "DerivedData": true, ".venv": true}

// Walk lists every file under root, for quick open, by paths from root. It takes Git's view when it can.
func (f *Files) Walk(root string, limit int) []string {
	if f.Git != "" {
		r := proc.Run(f.Git, append(GitArgs(), "ls-files", "-co", "--exclude-standard", "-z"), proc.Options{Dir: root, Env: GitEnv(f.Env), Timeout: 10 * time.Second})
		if r.Code == 0 {
			out := []string{}
			for _, p := range bytes.Split(r.Out, []byte{0}) {
				if len(p) > 0 && len(out) < limit {
					out = append(out, string(p))
				}
			}
			return out
		}
	}
	out := []string{}
	stop := errors.New("enough")
	filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil || path == root {
			return nil
		}
		name := d.Name()
		if d.IsDir() {
			if skipped[name] || strings.HasPrefix(name, ".") {
				return filepath.SkipDir
			}
			return nil
		}
		if strings.HasPrefix(name, ".") {
			return nil
		}
		if rel, err := filepath.Rel(root, path); err == nil {
			out = append(out, filepath.ToSlash(rel)) // as git writes them
		}
		if len(out) >= limit {
			return stop
		}
		return nil
	})
	return out
}

// reason says why the system refused, in its own words and without the path.
func reason(err error) string {
	var errno syscall.Errno
	if errors.As(err, &errno) {
		msg := errno.Error()
		return strings.ToUpper(msg[:1]) + msg[1:]
	}
	return err.Error()
}

// Device is the disk that a file is on, where the system numbers them.
func Device(st fs.FileInfo) uint64 {
	dev, _ := identity(st)
	return dev
}
