//go:build !unix

package files

import "io/fs"

func identity(fs.FileInfo) (dev, ino uint64) { return 0, 0 }
