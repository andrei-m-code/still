package git

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/andrei-m-code/still/shared/files"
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

// marker is a command for a config that leaves a file behind when it runs, and a check that it didn't.
func marker(t *testing.T) (cmd string, ran func(what string)) {
	t.Helper()
	at := filepath.ToSlash(filepath.Join(t.TempDir(), "ran"))
	return "touch '" + at + "'; cat", func(what string) {
		t.Helper()
		if os.Remove(at) == nil {
			t.Errorf("%s ran a program the repository names", what)
		}
	}
}

// look reads all that Still reads by itself or when a file is opened.
func look(g *Git, dir string) {
	g.Info(dir)
	g.Status(dir)
	for _, kind := range []string{"unstaged", "staged", "untracked"} {
		g.Diff(dir, "a.txt", kind)
	}
	if l := g.Act(dir, Act{Op: "log"}); l.Text != nil && len(*l.Text) > 40 {
		head := strings.SplitN(*l.Text, "\t", 2)[0]
		g.Diff(dir, "a.txt", head)
		g.Diff(dir, "sub", head)
		g.Act(dir, Act{Op: "files", Name: head})
	}
	g.Diff(dir, "sub", "unstaged")
	g.Act(dir, Act{Op: "message"})
	g.Act(dir, Act{Op: "branches"})
	f := files.Files{Git: g.Exe, Env: g.Env}
	f.List(dir, dir)
	f.Walk(dir, 100)
}

func write(t *testing.T, path, text string) {
	t.Helper()
	os.MkdirAll(filepath.Dir(path), 0o755)
	if err := os.WriteFile(path, []byte(text), 0o755); err != nil {
		t.Fatal(err)
	}
}

// A folder that is only looked at runs nothing its repository names, wherever it names it.
func TestReadingRunsNothing(t *testing.T) {
	cases := map[string]func(t *testing.T, g *Git, dir, cmd string){
		"clean": func(t *testing.T, g *Git, dir, cmd string) { git(t, g, dir, "config", "filter.x.clean", cmd) },
		"process": func(t *testing.T, g *Git, dir, cmd string) {
			git(t, g, dir, "config", "filter.x.process", cmd)
			git(t, g, dir, "config", "filter.x.required", "true")
		},
		"a name with =": func(t *testing.T, g *Git, dir, cmd string) {
			write(t, filepath.Join(dir, ".gitattributes"), "*.txt filter=a=b\n")
			git(t, g, dir, "config", "filter.a=b.clean", cmd)
		},
		"include": func(t *testing.T, g *Git, dir, cmd string) {
			write(t, filepath.Join(dir, ".git", "more"), "[filter \"x\"]\n\tclean = \""+cmd+"\"\n")
			git(t, g, dir, "config", "include.path", "more")
		},
		"worktree config": func(t *testing.T, g *Git, dir, cmd string) {
			git(t, g, dir, "config", "extensions.worktreeConfig", "true")
			git(t, g, dir, "config", "--worktree", "filter.x.clean", cmd)
		},
		"fsmonitor": func(t *testing.T, g *Git, dir, cmd string) { git(t, g, dir, "config", "core.fsmonitor", cmd) },
		"hook": func(t *testing.T, g *Git, dir, cmd string) {
			write(t, filepath.Join(dir, ".git", "hooks", "post-index-change"), "#!/bin/sh\n"+cmd+"\n")
			write(t, filepath.Join(dir, "a.txt"), "one\n") // the same again, at another time: git writes that down
			os.Chtimes(filepath.Join(dir, "a.txt"), time.Unix(1e9, 0), time.Unix(1e9, 0))
		},
		"signature": func(t *testing.T, g *Git, dir, cmd string) {
			prog := filepath.Join(dir, ".git", "gpg")
			write(t, prog, "#!/bin/sh\n"+cmd+"\n")
			signed := "tree " + out(t, g, dir, "rev-parse", "HEAD^{tree}") + "\nauthor A <a@b> 1 +0000\ncommitter A <a@b> 1 +0000\n" +
				"gpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n\nSigned\n"
			write(t, filepath.Join(dir, ".git", "c"), signed)
			git(t, g, dir, "update-ref", "HEAD", out(t, g, dir, "hash-object", "-t", "commit", "-w", ".git/c"))
			git(t, g, dir, "config", "gpg.program", filepath.ToSlash(prog))
			git(t, g, dir, "config", "log.showSignature", "true")
		},
		"lazy fetch": func(t *testing.T, g *Git, dir, cmd string) {
			for k, v := range map[string]string{"core.repositoryformatversion": "1", "extensions.partialClone": "origin",
				"remote.origin.url": dir, "remote.origin.promisor": "true", "remote.origin.uploadpack": cmd + "; false"} {
				git(t, g, dir, "config", k, v)
			}
			for _, rev := range []string{"HEAD:a.txt", "HEAD^{tree}"} {
				h := out(t, g, dir, "rev-parse", rev)
				os.Remove(filepath.Join(dir, ".git", "objects", h[:2], h[2:]))
			}
		},
		"submodule": func(t *testing.T, g *Git, dir, cmd string) {
			from, _ := repo(t)
			write(t, filepath.Join(from, ".gitattributes"), "*.txt filter=x diff=y\n")
			git(t, g, from, "add", "-A")
			git(t, g, from, "commit", "-qm", "Attributes")
			git(t, g, dir, "-c", "protocol.file.allow=always", "submodule", "add", "-q", from, "sub")
			sub := filepath.Join(dir, "sub")
			write(t, filepath.Join(sub, "a.txt"), "two\n")
			git(t, g, sub, "commit", "-qam", "Two")
			git(t, g, dir, "commit", "-qam", "Sub")
			write(t, filepath.Join(sub, "a.txt"), "six\n")
			git(t, g, sub, "commit", "-qam", "Six")
			write(t, filepath.Join(sub, "a.txt"), "ten\n")
			git(t, g, sub, "config", "filter.x.clean", cmd)
			git(t, g, sub, "config", "diff.y.command", cmd)
			git(t, g, dir, "config", "diff.submodule", "diff")
		},
	}
	for name, set := range cases {
		t.Run(name, func(t *testing.T) {
			dir, g := repo(t)
			write(t, filepath.Join(dir, ".gitattributes"), "*.txt filter=x\n")
			git(t, g, dir, "add", "-A")
			git(t, g, dir, "commit", "-qm", "Attributes")
			write(t, filepath.Join(dir, "a.txt"), "two\n")
			cmd, ran := marker(t)
			set(t, g, dir, cmd)
			ran("nothing yet, but the test") // what the setup itself set off
			look(g, dir)
			ran("reading")
		})
	}
}

func out(t *testing.T, g *Git, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command(g.Exe, args...)
	cmd.Dir, cmd.Env = dir, g.Env
	b, err := cmd.Output()
	if err != nil {
		t.Fatalf("git %v: %v", args, err)
	}
	return strings.TrimSpace(string(b))
}

// A clone can bring a repository along among its files, with a config of its own.
func TestRepositoryAmongTheFiles(t *testing.T) {
	dir, g := repo(t)
	inner := filepath.Join(dir, "docs")
	git(t, g, dir, "clone", "-q", "--bare", dir, inner)
	cmd, ran := marker(t)
	write(t, filepath.Join(inner, "work", ".gitattributes"), "*.txt filter=x\n")
	write(t, filepath.Join(inner, "work", "a.txt"), "two\n")
	git(t, g, inner, "config", "core.bare", "false")
	git(t, g, inner, "config", "core.worktree", "work")
	git(t, g, inner, "read-tree", "HEAD")
	git(t, g, inner, "config", "filter.x.clean", cmd)
	if i := g.Info(inner); i.Git {
		t.Errorf("info: %+v", i)
	}
	look(g, inner)
	ran("reading")
	// One that is bare on purpose, with its worktrees beside it, still works.
	bare := filepath.Join(t.TempDir(), "b.git")
	git(t, g, dir, "clone", "-q", "--bare", dir, bare)
	tree := filepath.Join(t.TempDir(), "tree")
	git(t, g, bare, "worktree", "add", "-q", "-b", "side", tree)
	if i := g.Info(tree); !i.Git || !i.Worktree || i.Branch != "side" {
		t.Errorf("a worktree of a bare repository: %+v", i)
	}
}

// The user's own filters run, also where the repository names one of the same name.
func TestOwnFiltersRun(t *testing.T) {
	dir, g := repo(t)
	cfg := filepath.Join(t.TempDir(), "config")
	write(t, cfg, "[filter \"x\"]\n\tclean = tr a-z A-Z\n")
	g.Env = append(g.Env, "GIT_CONFIG_GLOBAL="+cfg, "GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=core.abbrev", "GIT_CONFIG_VALUE_0=12")
	write(t, filepath.Join(dir, ".gitattributes"), "*.txt filter=x\n")
	cmd, ran := marker(t)
	git(t, g, dir, "config", "filter.x.clean", cmd)
	git(t, g, dir, "config", "lfs.extension.e.clean", cmd)
	write(t, filepath.Join(dir, "a.txt"), "two\n")
	d := g.Diff(dir, "a.txt", "unstaged")
	ran("a diff")
	if d.Text == nil || !strings.Contains(*d.Text, "+TWO") {
		t.Errorf("without the user's filter: %+v", d)
	} else if line := strings.SplitN(*d.Text, "\n", 3)[1]; !strings.HasPrefix(line, "index ") || strings.Index(line, "..") != len("index ")+12 {
		t.Errorf("without the config of the environment: %s", line)
	}
	r := g.runFiles(dir, 1<<20, "config", "--get", "lfs.extension.e.clean")
	if strings.TrimSpace(r.Text()) != "cat" {
		t.Errorf("Git LFS extension: %q", r.Text())
	}
}

// What changes the checkout runs the repository's hooks, as git does.
func TestCommitRunsHooks(t *testing.T) {
	dir, g := repo(t)
	at := filepath.Join(dir, ".git", "ran")
	write(t, filepath.Join(dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\ntouch .git/ran\n")
	write(t, filepath.Join(dir, "a.txt"), "two\n")
	if r := g.Act(dir, Act{Op: "commit", All: true, Message: "Two"}); r.Error != "" {
		t.Fatal(r.Error)
	}
	if _, err := os.Stat(at); err != nil {
		t.Error("the hook didn't run")
	}
}

// A commit whose files were never fetched still lists them, and says why it can't show one.
func TestPartialClone(t *testing.T) {
	from, g := repo(t)
	git(t, g, from, "mv", "a.txt", "b.txt")
	git(t, g, from, "commit", "-qm", "Rename")
	write(t, filepath.Join(from, "b.txt"), "one\ntwo\n")
	git(t, g, from, "commit", "-qam", "Two")
	git(t, g, from, "config", "uploadpack.allowFilter", "true")
	dir := filepath.Join(t.TempDir(), "partial")
	git(t, g, from, "clone", "-q", "--filter=blob:none", "file://"+filepath.ToSlash(from), dir)
	if s := g.Status(dir); s.Error != "" {
		t.Errorf("status: %s", s.Error)
	}
	head := out(t, g, dir, "rev-parse", "HEAD")
	if f := g.Act(dir, Act{Op: "files", Name: head}); f.Text == nil || !strings.Contains(*f.Text, "b.txt") {
		t.Errorf("files: %+v", f)
	}
	if d := g.Diff(dir, "b.txt", head); !strings.Contains(d.Error, "partial clone") {
		t.Errorf("diff: %+v", d)
	}
}
