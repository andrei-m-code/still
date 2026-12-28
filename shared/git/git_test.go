package git

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// repo makes a checkout with one commit and returns it with a Git that works on it.
func repo(t *testing.T) (string, *Git) {
	t.Helper()
	exe, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	env := append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_SYSTEM=/dev/null",
		"GIT_AUTHOR_NAME=Ann", "GIT_AUTHOR_EMAIL=ann@example.com", "GIT_COMMITTER_NAME=Ann", "GIT_COMMITTER_EMAIL=ann@example.com")
	g := &Git{Exe: exe, Env: env}
	git(t, g, dir, "init", "-q", "-b", "main")
	os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\n"), 0o644)
	if r := g.Act(dir, Act{Op: "commit", All: true, Message: "First"}); r.Error != "" {
		t.Fatalf("first commit: %s", r.Error)
	}
	return dir, g
}

// git runs what the package has no action for.
func git(t *testing.T, g *Git, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command(g.Exe, args...)
	cmd.Dir, cmd.Env = dir, g.Env
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v: %s", args, err, out)
	}
}

func TestInfoStatusAndDiff(t *testing.T) {
	dir, g := repo(t)
	if i := g.Info(dir); !i.Git || i.Top != filepath.ToSlash(dir) || i.Branch != "main" || i.Worktree {
		t.Errorf("info: %+v", i)
	}
	if i := g.Info(t.TempDir()); i.Git {
		t.Errorf("a plain folder: %+v", i)
	}
	if i := (&Git{}).Info(dir); i.Git {
		t.Errorf("without git: %+v", i)
	}
	os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\ntwo\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "new.txt"), []byte("fresh\n"), 0o644)
	st := g.Status(dir)
	if st.Error != "" || st.Raw == nil || !strings.Contains(*st.Raw, "# branch.head main") || !strings.Contains(*st.Raw, "a.txt") || !strings.Contains(*st.Raw, "? new.txt") {
		t.Errorf("status: %+v", st)
	}
	if d := g.Diff(dir, "a.txt", "unstaged"); d.Text == nil || !strings.Contains(*d.Text, "+two") {
		t.Errorf("unstaged diff: %+v", d)
	}
	if d := g.Diff(dir, "new.txt", "untracked"); d.Text == nil || !strings.Contains(*d.Text, "+fresh") {
		t.Errorf("untracked diff: %+v", d)
	}
	if d := g.Diff(dir, "a.txt", "staged"); d.Text == nil || *d.Text != "" {
		t.Errorf("staged diff with nothing staged: %+v", d)
	}
	if d := g.Diff(dir, "a.txt", "--output=/tmp/x"); d.Error != "Not a revision." {
		t.Errorf("an option as a revision: %+v", d)
	}
	head, _, _ := strings.Cut(*g.Act(dir, Act{Op: "log"}).Text, "\t")
	if d := g.Diff(dir, "a.txt", head); d.Text == nil || !strings.Contains(*d.Text, "+one") {
		t.Errorf("a commit's diff: %+v", d)
	}
	if d := g.Diff(dir, "a.txt", "HEAD:a.txt"); d.Error != "Not a revision." {
		t.Errorf("a file named as a revision: %+v", d)
	}
}

func TestInfoWithNoBranchAndWithNoCommit(t *testing.T) {
	dir, g := repo(t)
	short := strings.Split(*g.Act(dir, Act{Op: "log"}).Text, "\t")[1]
	git(t, g, dir, "checkout", "-q", "--detach")
	if i := g.Info(dir); !i.Git || i.Top != filepath.ToSlash(dir) || i.Branch != "@"+short {
		t.Errorf("no branch checked out: %+v, want @%s", i, short)
	}
	git(t, g, dir, "checkout", "-q", "main")
	git(t, g, dir, "tag", "main") // now git says "heads/main", to tell the two apart
	if i := g.Info(dir); i.Branch != "heads/main" {
		t.Errorf("a tag named as the branch: %+v", i)
	}
	fresh, _ := filepath.EvalSymlinks(t.TempDir())
	git(t, g, fresh, "init", "-q", "-b", "trunk")
	if i := g.Info(fresh); !i.Git || i.Top != filepath.ToSlash(fresh) || i.Branch != "trunk" || i.Worktree {
		t.Errorf("no commit yet: %+v", i)
	}
}

// A file's name may read as a pattern, and is never taken for one.
func TestNamesAreNotPatterns(t *testing.T) {
	dir, g := repo(t)
	os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\ntwo\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "b.txt"), []byte("kept\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "[ab].txt"), []byte("odd\n"), 0o644)
	if r := g.Act(dir, Act{Op: "stage", Paths: []string{"[ab].txt"}}); r.Error != "" {
		t.Fatal(r.Error)
	}
	if d := g.Diff(dir, "[ab].txt", "staged"); d.Text == nil || !strings.Contains(*d.Text, "+odd") {
		t.Errorf("the file wasn't staged: %+v", d)
	}
	if d := g.Diff(dir, "a.txt", "staged"); d.Text == nil || *d.Text != "" {
		t.Errorf("staging [ab].txt staged a.txt: %+v", d)
	}
	if r := g.Act(dir, Act{Op: "unstage", Paths: []string{"[ab].txt"}}); r.Error != "" {
		t.Fatal(r.Error)
	}
	if r := g.Act(dir, Act{Op: "discard", Untracked: []string{"[ab].txt"}}); r.Error != "" {
		t.Fatal(r.Error)
	}
	if _, err := os.Stat(filepath.Join(dir, "[ab].txt")); err == nil {
		t.Error("the untracked file survived a discard")
	}
	if raw, _ := os.ReadFile(filepath.Join(dir, "b.txt")); string(raw) != "kept\n" {
		t.Error("discarding [ab].txt took b.txt")
	}
	if r := g.Act(dir, Act{Op: "discard", Paths: []string{"[ab].txt"}}); r.Error == "" {
		t.Error("discarding a file that isn't there said nothing")
	}
	if raw, _ := os.ReadFile(filepath.Join(dir, "a.txt")); string(raw) != "one\ntwo\n" {
		t.Errorf("discarding [ab].txt restored a.txt, which holds %q", raw)
	}
}

func TestActs(t *testing.T) {
	dir, g := repo(t)
	os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\ntwo\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "junk.txt"), []byte("junk\n"), 0o644)
	if r := g.Act(dir, Act{Op: "stage", Paths: []string{"a.txt"}}); r.Error != "" {
		t.Fatal(r.Error)
	}
	if d := g.Diff(dir, "a.txt", "staged"); !strings.Contains(*d.Text, "+two") {
		t.Error("staging didn't stage")
	}
	if r := g.Act(dir, Act{Op: "unstage", Paths: []string{"a.txt"}}); r.Error != "" {
		t.Fatal(r.Error)
	}
	if r := g.Act(dir, Act{Op: "discard", Paths: []string{"a.txt"}, Untracked: []string{"junk.txt"}}); r.Error != "" {
		t.Fatal(r.Error)
	}
	if raw, _ := os.ReadFile(filepath.Join(dir, "a.txt")); string(raw) != "one\n" {
		t.Errorf("after discard the file holds %q", raw)
	}
	if _, err := os.Stat(filepath.Join(dir, "junk.txt")); err == nil {
		t.Error("the untracked file survived a discard")
	}
	if r := g.Act(dir, Act{Op: "branch", Name: "topic"}); r.Error != "" || g.Info(dir).Branch != "topic" {
		t.Errorf("new branch: %+v, on %s", r, g.Info(dir).Branch)
	}
	os.WriteFile(filepath.Join(dir, "b.txt"), []byte("b\n"), 0o644)
	if r := g.Act(dir, Act{Op: "commit", All: true, Message: "Second\n\nWith a body"}); r.Error != "" {
		t.Fatal(r.Error)
	}
	if r := g.Act(dir, Act{Op: "message"}); r.Text == nil || !strings.HasPrefix(*r.Text, "Second\n\nWith a body") {
		t.Errorf("message: %+v", r)
	}
	log := g.Act(dir, Act{Op: "log"})
	lines := strings.Split(strings.TrimSpace(*log.Text), "\n")
	if len(lines) != 2 || !strings.HasSuffix(lines[0], "\tSecond") || log.Ahead == nil || *log.Ahead != "" {
		t.Errorf("log: %q ahead %v", lines, log.Ahead)
	}
	hash := strings.Split(lines[0], "\t")[0]
	if r := g.Act(dir, Act{Op: "files", Name: hash}); r.Text == nil || strings.TrimSpace(*r.Text) != "A\tb.txt" {
		t.Errorf("files of a commit: %+v", r)
	}
	if r := g.Act(dir, Act{Op: "branches"}); r.Text == nil || !strings.Contains(*r.Text, "refs/heads/main") || !strings.Contains(*r.Text, "refs/heads/topic\t\t*") {
		t.Errorf("branches: %+v", r)
	}
	if r := g.Act(dir, Act{Op: "switch", Name: "main"}); r.Error != "" || g.Info(dir).Branch != "main" {
		t.Errorf("switch: %+v", r)
	}
	if r := g.Act(dir, Act{Op: "undo"}); r.Error == "" {
		t.Error("undoing the only commit should fail, and didn't")
	}
	if r := g.Act(dir, Act{Op: "push"}); r.Error != "This repository has no remote to push to." {
		t.Errorf("push with no remote: %+v", r)
	}
	for _, bad := range []Act{{Op: "switch", Name: "--orphan"}, {Op: "branch", Name: "-D"}, {Op: "files", Name: "--all"}, {Op: "rebase"}, {Op: "switch", Name: "a\nb"}} {
		if r := g.Act(dir, bad); r.Error == "" {
			t.Errorf("%+v was accepted", bad)
		}
	}
	for op, reads := range map[string]bool{"log": true, "branches": true, "files": true, "message": true, "commit": false, "push": false, "stage": false, "discard": false, "switch": false, "": false} {
		if (Act{Op: op}).Reads() != reads {
			t.Errorf("Reads(%q) = %v", op, !reads)
		}
	}
}
