package proc

import (
	"syscall"
	"time"
	"unsafe"
)

func entries() (all []entry) {
	snap, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil
	}
	defer syscall.CloseHandle(snap)
	e := syscall.ProcessEntry32{Size: uint32(unsafe.Sizeof(syscall.ProcessEntry32{}))}
	for err = syscall.Process32First(snap, &e); err == nil; err = syscall.Process32Next(snap, &e) {
		all = append(all, entry{pid: int(e.ProcessID), up: int(e.ParentProcessID)})
	}
	return all
}

var queryProcess = syscall.NewLazyDLL("ntdll.dll").NewProc("NtQueryInformationProcess")

func argv(pid int) []string {
	const limited, commandLine = 0x1000, 60 // PROCESS_QUERY_LIMITED_INFORMATION, ProcessCommandLineInformation
	p, err := syscall.OpenProcess(limited, false, uint32(pid))
	if err != nil {
		return nil
	}
	defer syscall.CloseHandle(p)
	// A UNICODE_STRING, with the text it points to behind it.
	type text struct {
		length, max uint16
		at          *uint16
	}
	buf := make([]uint64, 9000) // the longest there can be is 64 KB
	size := uint32(len(buf) * 8)
	if r, _, _ := queryProcess.Call(uintptr(p), commandLine, uintptr(unsafe.Pointer(&buf[0])), uintptr(size), uintptr(unsafe.Pointer(&size))); r != 0 {
		return nil
	}
	t := (*text)(unsafe.Pointer(&buf[0]))
	if t.length == 0 || t.at == nil {
		return nil
	}
	line := append(append([]uint16{}, unsafe.Slice(t.at, t.length/2)...), 0)
	var n int32
	args, err := syscall.CommandLineToArgv(&line[0], &n)
	if err != nil {
		return nil
	}
	defer syscall.LocalFree(syscall.Handle(unsafe.Pointer(args)))
	var out []string
	for i := range min(int(n), len(args)) {
		out = append(out, syscall.UTF16ToString(args[i][:]))
	}
	return out
}

func held(int) map[int]string { return nil }

func began(pid int) time.Time {
	const limited = 0x1000
	p, err := syscall.OpenProcess(limited, false, uint32(pid))
	if err != nil {
		return time.Time{}
	}
	defer syscall.CloseHandle(p)
	var made, ended, kernel, user syscall.Filetime
	if syscall.GetProcessTimes(p, &made, &ended, &kernel, &user) != nil {
		return time.Time{}
	}
	return time.Unix(0, made.Nanoseconds())
}
