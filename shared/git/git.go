// Package git reads and changes a checkout by calling git, with the answers Still's page already knows from
// its own Mac (Git in native/System.swift). Every action maps to fixed arguments: names and revisions from an
// app never start an option, and paths always follow "--".
package git

import (
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/andrei-m-code/still/shared/files"
	"github.com/andrei-m-code/still/shared/proc"
)

// Git runs the git program at Exe.
type Git struct {
	Exe string   // "" when git isn't installed
	Env []string // the environment it runs in
}

const missing = "Git is not installed"

// run is git for reading, which runs nothing the repository names (files.GitArgs).
func (g *Git) run(dir string, timeout time.Duration, args ...string) proc.Output {
	return g.read(proc.Options{Dir: dir, Env: files.GitEnv(g.Env), Timeout: timeout}, args)
}

func (g *Git) read(o proc.Options, args []string) proc.Output {
	head := append(files.GitArgs(), "--literal-pathspecs", "-c", "core.quotepath=off", "-c", "color.ui=false", "-c", "log.showSignature=false")
	return proc.Run(g.Exe, append(head, args...), o)
}

// runFiles is run for what reads the files of a checkout, which git puts through filters first. A filter is a
// program: the user's own run, as Git LFS does, and those of the repository's config don't, nor do the
// extensions it names for Git LFS. They are set over in the environment, since "-c" splits a name at its first "=".
func (g *Git) runFiles(dir string, maxOut int, args ...string) proc.Output {
	r := g.run(dir, 5*time.Second, "config", "--show-scope", "--includes", "-z", "--get-regexp", `^(filter|lfs\.extension)\.`)
	if r.Code != 0 && r.Code != 1 { // 1: there are none
		return r
	}
	env := files.GitEnv(g.Env)
	n := 0
	for _, e := range env {
		if v, ok := strings.CutPrefix(e, "GIT_CONFIG_COUNT="); ok {
			n, _ = strconv.Atoi(v)
		}
	}
	mine, theirs := map[string]string{}, map[string]bool{}
	l := strings.Split(r.Text(), "\x00") // scope, then the key and its value on a line each
	for i := 0; i+1 < len(l); i += 2 {
		key, value, ok := strings.Cut(l[i+1], "\n")
		if !ok {
			value = "true"
		}
		if l[i] == "local" || l[i] == "worktree" {
			theirs[key] = true
		} else {
			mine[key] = value
		}
	}
	for key := range theirs {
		value, ok := mine[key]
		if !ok && strings.HasPrefix(key, "lfs.") {
			if !strings.HasSuffix(key, ".clean") && !strings.HasSuffix(key, ".smudge") {
				continue
			}
			value = "cat" // with no program at all Git LFS fails, and the status with it
		}
		env = append(env, fmt.Sprintf("GIT_CONFIG_KEY_%d=%s", n, key), fmt.Sprintf("GIT_CONFIG_VALUE_%d=%s", n, value))
		n++
	}
	return g.read(proc.Options{Dir: dir, Env: append(env, fmt.Sprintf("GIT_CONFIG_COUNT=%d", n)), Timeout: 20 * time.Second, MaxOut: maxOut}, args)
}

// Info says whether a folder is in a checkout, and of which branch.
type Info struct {
	Git      bool   `json:"git"`
	Top      string `json:"top,omitempty"`
	Worktree bool   `json:"worktree,omitempty"`
	Branch   string `json:"branch,omitempty"` // "@" and a short hash when no branch is checked out
}

// Info looks at the folder.
func (g *Git) Info(path string) Info {
	if g.Exe == "" {
		return Info{}
	}
	// One call says it all on a branch that has a commit, which is nearly always, and this is asked often.
	r := g.run(path, 5*time.Second, "rev-parse", "--show-toplevel", "--git-dir", "--git-common-dir", "--abbrev-ref", "HEAD")
	l := strings.Split(strings.TrimRight(r.Text(), "\n"), "\n")
	if len(l) < 3 {
		return Info{}
	}
	// Git writes some of these in full and some from here. Both are made alike, to compare them.
	abs := func(s string) string {
		if !filepath.IsAbs(s) {
			s = filepath.Join(path, s)
		}
		return files.Real(s)
	}
	// With no commit yet git fails at HEAD, after the folders; with no branch checked out it says HEAD; and a
	// name it had to tell apart from a tag's or a remote's comes as "heads/…". Those are asked for one by one.
	branch := ""
	if r.Code == 0 && len(l) > 3 && l[3] != "HEAD" && !strings.HasPrefix(l[3], "heads/") {
		branch = l[3]
	} else if branch = strings.TrimSpace(g.run(path, 5*time.Second, "symbolic-ref", "--short", "-q", "HEAD").Text()); branch == "" {
		if h := g.run(path, 5*time.Second, "rev-parse", "--short", "HEAD"); h.Code == 0 {
			branch = "@" + strings.TrimSpace(h.Text())
		}
	}
	return Info{Git: true, Top: l[0], Worktree: abs(l[1]) != abs(l[2]), Branch: branch}
}

// Text is the answer of most calls: what git printed, or why it failed.
type Text struct {
	Error string  `json:"error,omitempty"`
	Text  *string `json:"text,omitempty"`
	Raw   *string `json:"raw,omitempty"`   // a status, as git prints it for programs
	Note  string  `json:"note,omitempty"`  // what git said beside its answer
	Ahead *string `json:"ahead,omitempty"` // with a log: the commits no remote has yet
}

func failed(msg string) Text { return Text{Error: msg} }
func text(s string) Text     { return Text{Text: &s} }

// Status is the checkout's status in git's porcelain v2 form, which the page parses. A submodule shows when it
// is on another commit, not for its edited files: to find those, git would run what the submodule's config names.
func (g *Git) Status(root string) Text {
	if g.Exe == "" {
		return failed(missing)
	}
	r := g.runFiles(root, 32<<20, "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--ignore-submodules=dirty")
	if r.Code != 0 {
		return failed(strings.TrimSpace(r.Err))
	}
	raw := r.Text()
	return Text{Raw: &raw}
}

// Diff is one file's diff: staged, unstaged, untracked, or what a commit changed in it.
func (g *Git) Diff(root, path, kind string) Text {
	if g.Exe == "" {
		return failed(missing)
	}
	common := []string{"--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short", "--ignore-submodules=dirty"}
	var args []string
	switch kind {
	case "untracked":
		args = append(append([]string{"diff", "--no-index"}, common...), "--", "/dev/null", path)
	case "staged":
		args = append(append([]string{"diff", "--cached", "-M"}, common...), "--", path)
	case "unstaged", "":
		args = append(append([]string{"diff"}, common...), "--", path)
	default:
		if !hash(kind) {
			return failed("Not a revision.")
		}
		args = append(append([]string{"show", "--format=", "-M"}, common...), kind, "--", path)
	}
	r := g.runFiles(root, 8<<20, args...)
	if r.Code > 1 || r.Code < 0 {
		if strings.Contains(r.Err, "lazy fetching disabled") {
			return failed("This file’s contents aren’t on this computer: the repository is a partial clone.")
		}
		return failed(strings.TrimSpace(r.Err))
	}
	return text(r.Text())
}

// Act is one action on a checkout.
type Act struct {
	Op        string   `json:"op"`
	Paths     []string `json:"paths"`
	Untracked []string `json:"untracked"`
	Name      string   `json:"name"`
	Message   string   `json:"message"`
	All       bool     `json:"all"`
	Amend     bool     `json:"amend"`
	Max       int      `json:"max"`
}

// Reads reports whether an action only reads: those leave no line in the activity log.
func (a Act) Reads() bool {
	switch a.Op {
	case "message", "branches", "log", "files":
		return true
	}
	return false
}

func plain(s string) bool { return s != "" && !strings.HasPrefix(s, "-") && !strings.Contains(s, "\n") }

// hash reports whether s is a commit's. A revision such as "HEAD:path" would read any file the repository has had.
func hash(s string) bool {
	return len(s) >= 4 && len(s) <= 64 && strings.Trim(s, "0123456789abcdef") == ""
}

// Act does one action. Whatever asks, nothing here waits for a terminal: a missing credential fails.
func (g *Git) Act(root string, a Act) Text {
	if g.Exe == "" {
		return failed(missing)
	}
	env := append(append([]string{}, g.Env...), "GIT_TERMINAL_PROMPT=0", "GIT_EDITOR=true", "GIT_MERGE_AUTOEDIT=no")
	// A path is a file's name and never a pattern: "app/[id]/page.tsx" would stage, or discard, "app/i/page.tsx" too.
	// What changes the checkout is the user's own doing, and runs the repository's hooks and filters as git does.
	run := func(timeout time.Duration, input []byte, args ...string) proc.Output {
		if a.Reads() {
			return g.run(root, timeout, args...)
		}
		return proc.Run(g.Exe, append([]string{"--literal-pathspecs", "-c", "core.quotepath=off", "-c", "color.ui=false"}, args...),
			proc.Options{Dir: root, Env: env, Input: input, Timeout: timeout})
	}
	quick := func(args ...string) proc.Output { return run(30*time.Second, nil, args...) }
	done := func(r proc.Output) Text {
		errText, out := strings.TrimSpace(r.Err), strings.TrimSpace(r.Text())
		if r.Code == 0 {
			t := r.Text()
			return Text{Text: &t, Note: errText}
		}
		switch {
		case errText != "":
			return failed(errText)
		case out != "":
			return failed(out)
		}
		return failed("Git failed (" + strconv.Itoa(r.Code) + ").")
	}
	with := func(head []string, tail ...string) []string { return append(append([]string{}, head...), tail...) }
	switch a.Op {
	// "." is the folder shown, which may lie inside a larger repository: the rest of it is left alone.
	case "stage":
		paths := a.Paths
		if len(paths) == 0 {
			paths = []string{"."}
		}
		return done(quick(with([]string{"add", "-A", "--"}, paths...)...))
	case "unstage":
		if r := quick(with([]string{"reset", "-q", "--"}, a.Paths...)...); r.Code == 0 {
			return done(r)
		}
		return done(quick(with([]string{"rm", "-r", "-q", "--cached", "--"}, a.Paths...)...)) // no commit yet
	case "discard":
		if len(a.Paths) > 0 {
			if r := quick(with([]string{"restore", "--worktree", "--"}, a.Paths...)...); r.Code != 0 {
				return done(r)
			}
		}
		if len(a.Untracked) > 0 {
			if r := quick(with([]string{"clean", "-f", "-q", "--"}, a.Untracked...)...); r.Code != 0 {
				return done(r)
			}
		}
		return text("")
	case "commit":
		if a.All {
			if r := quick("add", "-A", "--", "."); r.Code != 0 {
				return done(r)
			}
		}
		args := []string{"commit", "-q", "-F", "-"}
		if a.Amend {
			args = append(args, "--amend")
		}
		return done(run(120*time.Second, []byte(a.Message), args...))
	case "undo":
		return done(quick("reset", "--soft", "HEAD~1"))
	case "message":
		return done(quick("log", "-1", "--format=%B"))
	case "branches":
		return done(quick("for-each-ref", "--sort=-committerdate", "--format=%(refname)%09%(upstream:short)%09%(HEAD)", "refs/heads", "refs/remotes"))
	case "switch":
		if !plain(a.Name) {
			return failed("Not a branch name.")
		}
		return done(run(60*time.Second, nil, "switch", a.Name))
	case "branch":
		if !plain(a.Name) {
			return failed("Not a branch name.")
		}
		return done(run(60*time.Second, nil, "switch", "-c", a.Name))
	case "fetch":
		return done(run(180*time.Second, nil, "fetch", "--prune"))
	case "pull":
		return done(run(300*time.Second, nil, "pull"))
	case "push":
		if quick("rev-parse", "--abbrev-ref", "@{u}").Code == 0 {
			return done(run(300*time.Second, nil, "push"))
		}
		remote := ""
		for _, r := range strings.Fields(quick("remote").Text()) {
			if remote == "" || r == "origin" {
				remote = r
			}
		}
		if remote == "" {
			return failed("This repository has no remote to push to.")
		}
		return done(run(300*time.Second, nil, "push", "-u", remote, "HEAD"))
	case "log":
		n := a.Max
		if n == 0 {
			n = 40
		}
		n = min(max(n, 1), 500)
		r := quick("log", "-n", strconv.Itoa(n), "--format=%H%x09%h%x09%an%x09%at%x09%s")
		empty := ""
		if r.Code != 0 {
			return Text{Text: &empty, Ahead: &empty} // no commit yet
		}
		// The commits no remote has yet. A repository with no remote has nothing to push to, so none are marked.
		ahead := ""
		if strings.TrimSpace(quick("remote").Text()) != "" {
			if up := quick("rev-list", "-n", "500", "HEAD", "--not", "--remotes"); up.Code == 0 {
				ahead = up.Text()
			}
		}
		t := r.Text()
		return Text{Text: &t, Ahead: &ahead}
	case "files":
		if !hash(a.Name) {
			return failed("Not a revision.")
		}
		r := quick("show", "--format=", "--name-status", "-M", "--relative", a.Name, "--")
		if r.Code != 0 { // telling a renamed file takes its contents, which a partial clone may not have
			r = quick("show", "--format=", "--name-status", "--no-renames", "--relative", a.Name, "--")
		}
		return done(r)
	}
	return failed("Unknown Git action.")
}
