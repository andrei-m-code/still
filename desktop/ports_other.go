//go:build !windows

package main

import (
	"os"
	"strconv"
	"strings"
)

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
