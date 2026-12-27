//go:build !windows

package files

import "path/filepath"

// Real follows every link in a path. A path that doesn't exist comes back as it is.
func Real(path string) string {
	if r, err := filepath.EvalSymlinks(path); err == nil {
		return r
	}
	return path
}
