//go:build unix

package files

import (
	"io/fs"
	"syscall"
)

// identity is what tells two names of one file apart from two files: the device and the number on it.
func identity(st fs.FileInfo) (dev, ino uint64) {
	if s, ok := st.Sys().(*syscall.Stat_t); ok {
		return uint64(s.Dev), uint64(s.Ino)
	}
	return 0, 0
}
