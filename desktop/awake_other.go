//go:build !windows && !linux

package main

// holdAwake is only for the build that runs the tests on a Mac: its app is the one in native/.
func holdAwake(system, display bool) {}
