//go:build !windows

package main

import (
	"os"
	"strconv"
	"strings"
)

// processKids says which processes each one started, as Linux's /proc has it.
func processKids() map[int][]int {
	kids := map[int][]int{}
	entries, _ := os.ReadDir("/proc")
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		raw, _ := os.ReadFile("/proc/" + e.Name() + "/stat")
		// The name, in brackets, may hold anything: the fields are read from behind it.
		f := strings.Fields(string(raw)[strings.LastIndexByte(string(raw), ')')+1:])
		if len(f) > 1 {
			if parent, err := strconv.Atoi(f[1]); err == nil {
				kids[parent] = append(kids[parent], pid)
			}
		}
	}
	return kids
}

// listeners gives the ports a process listens on: its sockets, looked up in the table of listening ones.
func listeners() func(pid int) []int {
	sockets := map[string]int{} // "socket:[inode]" to its port
	for _, table := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		raw, _ := os.ReadFile(table)
		for _, line := range strings.Split(string(raw), "\n") {
			f := strings.Fields(line)
			if len(f) < 10 || f[3] != "0A" { // listening
				continue
			}
			_, hex, _ := strings.Cut(f[1], ":")
			if port, err := strconv.ParseUint(hex, 16, 16); err == nil {
				sockets["socket:["+f[9]+"]"] = int(port)
			}
		}
	}
	return func(pid int) (ports []int) {
		dir := "/proc/" + strconv.Itoa(pid) + "/fd/"
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			if to, err := os.Readlink(dir + e.Name()); err == nil {
				if port, ok := sockets[to]; ok {
					ports = append(ports, port)
				}
			}
		}
		return ports
	}
}
