package files

import (
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func write(t *testing.T, path, text string) {
	t.Helper()
	os.MkdirAll(filepath.Dir(path), 0o755)
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func git(t *testing.T) string {
	t.Helper()
	p, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	return p
}

// link makes a symlink, or on Windows, where that takes rights a test doesn't have, a junction to a folder.
func link(t *testing.T, target, name string) {
	t.Helper()
	if runtime.GOOS != "windows" {
		os.Symlink(target, name)
	} else if raw, err := exec.Command("cmd", "/c", "mklink", "/J", name, target).CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, raw)
	}
}

func names(es []Entry) []string {
	var out []string
	for _, e := range es {
		n := e.Name
		if e.Dir {
			n += "/"
		}
		if e.Link {
			n += "@"
		}
		if e.Outside {
			n += " out"
		}
		if e.Ignored {
			n += " ig"
		}
		out = append(out, n)
	}
	return out
}

func TestListSortsMarksAndHides(t *testing.T) {
	g := git(t)
	top := Real(t.TempDir())
	elsewhere := Real(t.TempDir())
	write(t, filepath.Join(elsewhere, "secret"), "x")
	for _, f := range []string{"file10.txt", "file2.txt", "File1.txt", "b.log", ".DS_Store", ".git/config", "src/main.go", "Docs/readme.md", "node_modules/x/y.js"} {
		write(t, filepath.Join(top, f), "x")
	}
	write(t, filepath.Join(top, ".gitignore"), "*.log\nnode_modules/\n")
	link(t, filepath.Join(top, "src"), filepath.Join(top, "inside"))
	link(t, elsewhere, filepath.Join(top, "outside"))
	os.RemoveAll(filepath.Join(top, ".git"))
	if out, err := exec.Command(g, "-C", top, "init", "-q").CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	f := &Files{Git: g, Env: os.Environ()}
	got := names(f.List(top, top))
	want := []string{"Docs/", "inside/@", "node_modules/ ig", "outside/@ out", "src/", ".gitignore", "b.log ig", "File1.txt", "file2.txt", "file10.txt"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got  %q\nwant %q", got, want)
	}
	if got := names((&Files{}).List(top, "")); len(got) != len(want) || strings.Contains(strings.Join(got, ""), " ig") {
		t.Errorf("without a project: %q", got)
	}
	if got := f.List(filepath.Join(top, "nowhere"), top); got == nil || len(got) != 0 {
		t.Errorf("a missing folder lists as %v", got)
	}
}

func TestReadTextBinaryCutAndBroken(t *testing.T) {
	dir := t.TempDir()
	f := &Files{}
	write(t, filepath.Join(dir, "a.txt"), "one\ntwo\nthree\n")
	c := f.Read(filepath.Join(dir, "a.txt"), 1<<20)
	if c.Error != "" || c.Text == nil || *c.Text != "one\ntwo\nthree\n" || c.Size != 14 || c.Trunc || c.Lossy || c.Mtime == 0 {
		t.Errorf("text: %+v", c)
	}
	if c := f.Read(filepath.Join(dir, "a.txt"), 10); c.Text == nil || *c.Text != "one\ntwo\n" || !c.Trunc {
		t.Errorf("cut: %+v", c)
	}
	write(t, filepath.Join(dir, "b.bin"), "PK\x00\x01\x02")
	if c := f.Read(filepath.Join(dir, "b.bin"), 1<<20); !c.Bin || c.Text != nil || c.Size != 5 {
		t.Errorf("binary: %+v", c)
	}
	write(t, filepath.Join(dir, "latin1.txt"), "caf\xe9\n")
	if c := f.Read(filepath.Join(dir, "latin1.txt"), 1<<20); !c.Lossy || c.Text == nil || *c.Text != "caf\uFFFD\n" {
		t.Errorf("not UTF-8: %+v", c)
	}
	if c := f.Read(dir, 1<<20); c.Error != "Is a folder" {
		t.Errorf("a folder: %+v", c)
	}
	if c := f.Read(filepath.Join(dir, "gone"), 1<<20); c.Error == "" || runtime.GOOS != "windows" && c.Error != "No such file or directory" {
		t.Errorf("a missing file: %+v", c)
	}
}

func TestWriteKeepsModeAndRefusesAFileThatChanged(t *testing.T) {
	dir := t.TempDir()
	f := &Files{}
	path := filepath.Join(dir, "run.sh")
	write(t, path, "#!/bin/sh\n")
	os.Chmod(path, 0o755)
	read := f.Read(path, 1<<20)
	saved := f.Write(path, "#!/bin/sh\necho hi\n", &read.Mtime)
	if saved.Error != "" || saved.Conflict || saved.Mtime == 0 {
		t.Fatalf("save: %+v", saved)
	}
	if st, _ := os.Stat(path); st.Mode().Perm() != 0o755 && runtime.GOOS != "windows" {
		t.Errorf("mode after saving: %v", st.Mode())
	}
	if raw, _ := os.ReadFile(path); string(raw) != "#!/bin/sh\necho hi\n" {
		t.Errorf("file holds %q", raw)
	}
	stale := read.Mtime - 5000
	if again := f.Write(path, "lost", &stale); !again.Conflict {
		t.Errorf("a save over a changed file: %+v", again)
	}
	if raw, _ := os.ReadFile(path); string(raw) != "#!/bin/sh\necho hi\n" {
		t.Errorf("the refused save still wrote: %q", raw)
	}
	if s := f.Write(filepath.Join(dir, "new.txt"), "x", nil); s.Error == "" {
		t.Error("a file that doesn't exist was made by a save")
	}
	if st := f.Stat(path); !st.Exists || st.Dir || st.Size != 18 || st.Ino == 0 && runtime.GOOS != "windows" {
		t.Errorf("stat: %+v", st)
	}
	if st := f.Stat(filepath.Join(dir, "gone")); st.Exists {
		t.Errorf("stat of nothing: %+v", st)
	}
}

func TestWalk(t *testing.T) {
	top := t.TempDir()
	for _, f := range []string{"a.txt", "src/b.go", "node_modules/x.js", ".hidden/c", "build/out.o"} {
		write(t, filepath.Join(top, f), "x")
	}
	got := (&Files{}).Walk(top, 100)
	if want := []string{"a.txt", "src/b.go"}; !reflect.DeepEqual(got, want) {
		t.Errorf("without git: %q, want %q", got, want)
	}
	if got := (&Files{}).Walk(top, 1); len(got) != 1 {
		t.Errorf("limit 1 gave %d", len(got))
	}
	g := git(t)
	exec.Command(g, "-C", top, "init", "-q").Run()
	write(t, filepath.Join(top, ".gitignore"), "build/\nnode_modules/\n")
	got = (&Files{Git: g, Env: os.Environ()}).Walk(top, 100)
	if want := []string{".gitignore", ".hidden/c", "a.txt", "src/b.go"}; !reflect.DeepEqual(got, want) {
		t.Errorf("with git: %q, want %q", got, want)
	}
}

func TestWithin(t *testing.T) {
	for _, c := range []struct {
		top, path string
		want      bool
	}{{"/srv/p", "/srv/p", true}, {"/srv/p", "/srv/p/a/b", true}, {"/srv/p", "/srv/pp", false}, {"/srv/p", "/srv", false}, {"/", "/etc", true}} {
		if Within(filepath.FromSlash(c.top), filepath.FromSlash(c.path)) != c.want {
			t.Errorf("Within(%q, %q) = %v", c.top, c.path, !c.want)
		}
	}
}
