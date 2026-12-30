package proc

import (
	"os"
	"strconv"
	"strings"
)

func entries() (all []entry) {
	dir, _ := os.ReadDir("/proc")
	for _, d := range dir {
		pid, err := strconv.Atoi(d.Name())
		if err != nil {
			continue
		}
		raw, _ := os.ReadFile("/proc/" + d.Name() + "/stat")
		// The name, in brackets, may hold anything: the fields are read from behind it.
		f := strings.Fields(string(raw)[strings.LastIndexByte(string(raw), ')')+1:])
		if len(f) < 5 {
			continue
		}
		e := entry{pid: pid}
		e.up, _ = strconv.Atoi(f[1])
		e.group, _ = strconv.Atoi(f[2])
		e.tty, _ = strconv.Atoi(f[4])
		all = append(all, e)
	}
	return all
}

func argv(pid int) []string {
	raw, _ := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/cmdline")
	if len(raw) == 0 {
		return nil
	}
	return strings.Split(strings.TrimSuffix(string(raw), "\x00"), "\x00")
}
