// The TCP ports each session's processes listen on.
package main

import (
	"slices"

	"github.com/andrei-m-code/still/shared/proc"
)

// shellsBusy says whether any of these shells is running something. With no answer, it may be.
func shellsBusy(pids map[string]int) bool {
	if len(pids) == 0 {
		return false
	}
	tree := proc.Look()
	if tree.Empty() {
		return true
	}
	for _, p := range pids {
		if len(tree.Kids(p)) > 0 {
			return true
		}
	}
	return false
}

// scanPorts goes through each process tree. Ids in skipRoot leave out the root's own sockets (Claude's internal
// port).
func scanPorts(pids map[string]int, skipRoot []string) map[string][]int {
	out := map[string][]int{}
	if len(pids) == 0 {
		return out
	}
	tree, listens := proc.Look(), listeners()
	for id, root := range pids {
		stack, seen, found := []int{root}, map[int]bool{}, []int{}
		for len(stack) > 0 && len(seen) < 2000 {
			p := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			if p <= 0 || seen[p] {
				continue
			}
			seen[p] = true
			if p != root || !slices.Contains(skipRoot, id) {
				found = append(found, listens(p)...)
			}
			stack = append(stack, tree.Kids(p)...)
		}
		if slices.Sort(found); len(found) > 0 {
			out[id] = slices.Compact(found)
		}
	}
	return out
}

// procsBelow is what runs below each session's program, itself first.
func procsBelow(pids map[string]int) map[string][]proc.Process {
	out, tree := map[string][]proc.Process{}, proc.Look()
	for id, pid := range pids {
		out[id] = tree.Below(pid)
	}
	return out
}
