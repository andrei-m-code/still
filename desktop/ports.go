// The TCP ports each session's processes listen on.
package main

import "slices"

// scanPorts goes through each process tree. Ids in skipRoot leave out the root's own sockets (Claude's internal
// port).
func scanPorts(pids map[string]int, skipRoot []string) map[string][]int {
	out := map[string][]int{}
	if len(pids) == 0 {
		return out
	}
	kids, listens := processKids(), listeners()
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
			stack = append(stack, kids[p]...)
		}
		if slices.Sort(found); len(found) > 0 {
			out[id] = slices.Compact(found)
		}
	}
	return out
}
