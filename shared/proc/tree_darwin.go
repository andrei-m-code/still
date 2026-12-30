package proc

import (
	"bytes"
	"encoding/binary"
	"syscall"
	"unsafe"
)

// sysctl reads a value that Go's own syscall package has no name for.
func sysctl(mib ...int32) []byte {
	for range 5 { // it can grow between the asking and the reading
		var size uintptr
		ask := func(buf unsafe.Pointer) syscall.Errno {
			_, _, err := syscall.Syscall6(syscall.SYS___SYSCTL, uintptr(unsafe.Pointer(&mib[0])), uintptr(len(mib)), uintptr(buf), uintptr(unsafe.Pointer(&size)), 0, 0)
			return err
		}
		if ask(nil) != 0 || size == 0 {
			return nil
		}
		size += size / 8
		buf := make([]byte, size)
		switch ask(unsafe.Pointer(&buf[0])) {
		case 0:
			return buf[:size]
		case syscall.ENOMEM:
		default:
			return nil
		}
	}
	return nil
}

func entries() (all []entry) {
	const row, pid, up, group, tty = 648, 40, 560, 564, 572 // of struct kinfo_proc, the same on both processors
	raw := sysctl(1, 14, 0)                                 // CTL_KERN, KERN_PROC, KERN_PROC_ALL
	for ; len(raw) >= row; raw = raw[row:] {
		at := func(i int) int { return int(int32(binary.LittleEndian.Uint32(raw[i:]))) }
		all = append(all, entry{pid: at(pid), up: at(up), group: at(group), tty: at(tty)})
	}
	return all
}

func argv(pid int) []string {
	raw := sysctl(1, 49, int32(pid)) // CTL_KERN, KERN_PROCARGS2: how many, the program's path, zeros, then each
	if len(raw) < 4 {
		return nil
	}
	n := int(binary.LittleEndian.Uint32(raw))
	_, rest, _ := bytes.Cut(raw[4:], []byte{0})
	rest = bytes.TrimLeft(rest, "\x00")
	var out []string
	for ; n > 0 && len(rest) > 0; n-- {
		var a []byte
		a, rest, _ = bytes.Cut(rest, []byte{0})
		out = append(out, string(a))
	}
	return out
}
