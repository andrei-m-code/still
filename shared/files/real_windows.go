package files

import (
	"errors"
	"io/fs"
	"os"
	"strings"
	"syscall"
	"unsafe"
)

var finalPath = syscall.NewLazyDLL("kernel32.dll").NewProc("GetFinalPathNameByHandleW")

// Real follows every link in a path: symlinks, and junctions, which filepath.EvalSymlinks leaves alone. So
// Windows is asked where the file it would open really is. A path that doesn't exist comes back as it is, and
// one that can't be looked up comes back empty, which lies in no project.
func Real(path string) string {
	f, err := os.Open(path)
	if errors.Is(err, fs.ErrNotExist) {
		return path
	} else if err != nil {
		return ""
	}
	defer f.Close()
	for buf := make([]uint16, 512); ; {
		n, _, _ := finalPath.Call(f.Fd(), uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)), 0)
		switch {
		case n == 0:
			return ""
		case int(n) < len(buf):
			s := syscall.UTF16ToString(buf[:n])
			if share, ok := strings.CutPrefix(s, `\\?\UNC\`); ok {
				return `\\` + share
			}
			return strings.TrimPrefix(s, `\\?\`)
		}
		buf = make([]uint16, n) // a longer path than there was room for
	}
}
