package proc

import (
	"slices"
	"strings"
)

// Process is one that runs below another: a command an agent started, or an agent that another one did.
type Process struct {
	PID int `json:"pid"`
	Up  int `json:"up"` // the one that started it
	// Own says that it has a terminal to itself, not that of the one that started it. Windows can't tell.
	Own  bool     `json:"own"`
	Argv []string `json:"argv"`
}

// entry is what the system's list says of a process.
type entry struct{ pid, up, group, tty int }

// Tree is every process there is, by the one that started it, as of when it was read.
type Tree struct {
	all  map[int]entry
	kids map[int][]int
}

// Look reads the system's list of processes. It is empty where that can't be read.
func Look() Tree {
	t := Tree{all: map[int]entry{}, kids: map[int][]int{}}
	for _, e := range entries() {
		t.all[e.pid] = e
		if e.pid != e.up {
			t.kids[e.up] = append(t.kids[e.up], e.pid)
		}
	}
	return t
}

// Empty says that the list couldn't be read.
func (t Tree) Empty() bool { return len(t.all) == 0 }

// Kids are the processes this one started.
func (t Tree) Kids(pid int) []int { return t.kids[pid] }

// Below is a process and all that runs below it, itself first and each after the one that started it.
func (t Tree) Below(root int) []Process {
	const most = 200
	out := []Process{}
	if _, ok := t.all[root]; !ok || root <= 1 {
		return out
	}
	seen := map[int]bool{}
	for next := []int{root}; len(next) > 0 && len(out) < most; {
		pid := next[0]
		next = next[1:]
		if seen[pid] {
			continue
		}
		seen[pid] = true
		e := t.all[pid]
		out = append(out, Process{PID: pid, Up: e.up, Own: e.tty > 0 && e.group == pid && e.tty != t.all[e.up].tty, Argv: short(argv(pid))})
		kids := slices.Clone(t.kids[pid])
		slices.Sort(kids)
		next = append(next, kids...)
	}
	return out
}

// RunBy says whether a worker of ours holds this process for that run.
func (t Tree) RunBy(pid int, run string) bool {
	e, ok := t.all[pid]
	return ok && e.up > 1 && run != "" && slices.Contains(argv(e.up), run)
}

// short leaves of a command line what tells what it is for. Claude sets its shell up in front of the command that it was
// given, which begins at an eval.
func short(argv []string) []string {
	const words, long, given = 24, 240, 1000
	out := []string{}
	for _, a := range argv[:min(len(argv), words)] {
		if len(a) > long {
			if at := strings.Index(a, "eval '"); at >= 0 {
				a = a[at:]
				if len(a) > given {
					a = strings.ToValidUTF8(a[:given], "") + "…"
				}
				out = append(out, strings.ToValidUTF8(a, ""))
				continue
			}
			a = strings.ToValidUTF8(a[:long], "") + "…"
		}
		out = append(out, strings.ToValidUTF8(a, ""))
	}
	return out
}
