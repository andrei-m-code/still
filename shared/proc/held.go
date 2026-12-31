package proc

import (
	"os"
	"time"
)

// Files are the ordinary files a process has open, by their number: 1 is what it prints. Windows doesn't tell.
func Files(pid int) map[int]string {
	out := map[int]string{}
	for fd, path := range held(pid) {
		if st, err := os.Stat(path); err == nil && st.Mode().IsRegular() {
			out[fd] = path
		}
	}
	return out
}

// Began is when a process started, on Windows, which doesn't tell its files. Elsewhere it is zero.
func Began(pid int) time.Time { return began(pid) }
