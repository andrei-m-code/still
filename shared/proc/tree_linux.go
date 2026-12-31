package proc

import (
	"os"
	"strconv"
	"strings"
	"time"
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

func held(pid int) map[int]string {
	dir := "/proc/" + strconv.Itoa(pid) + "/fd"
	list, _ := os.ReadDir(dir)
	out := map[int]string{}
	for _, d := range list {
		if fd, err := strconv.Atoi(d.Name()); err == nil {
			if path, err := os.Readlink(dir + "/" + d.Name()); err == nil && strings.HasPrefix(path, "/") {
				out[fd] = path
			}
		}
	}
	return out
}

func began(int) time.Time { return time.Time{} }
