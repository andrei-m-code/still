//go:build !windows

package main

import "os"

// onlyMine lets nobody but its owner read a file.
func onlyMine(path string) error { return os.Chmod(path, 0o600) }
