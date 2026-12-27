package main

import (
	"encoding/binary"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// processKids says which processes each one started.
func processKids() map[int][]int {
	kids := map[int][]int{}
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return kids
	}
	defer windows.CloseHandle(snap)
	e := windows.ProcessEntry32{Size: uint32(unsafe.Sizeof(windows.ProcessEntry32{}))}
	for err = windows.Process32First(snap, &e); err == nil; err = windows.Process32Next(snap, &e) {
		kids[int(e.ParentProcessID)] = append(kids[int(e.ParentProcessID)], int(e.ProcessID))
	}
	return kids
}

var tcpTable = windows.NewLazySystemDLL("iphlpapi.dll").NewProc("GetExtendedTcpTable")

// listeningTable is the system's table of one family's listening sockets, with who holds each.
func listeningTable(family uintptr) []byte {
	const ownerPidListeners = 3
	var size uint32
	var buf []byte
	for range 5 { // it can grow between the asking and the reading
		r, _, _ := tcpTable.Call(uintptr(unsafe.Pointer(unsafe.SliceData(buf))), uintptr(unsafe.Pointer(&size)), 0, family, ownerPidListeners, 0)
		if r == 0 {
			return buf
		}
		if syscall.Errno(r) != windows.ERROR_INSUFFICIENT_BUFFER {
			break
		}
		buf = make([]byte, size)
	}
	return nil
}

// listeners gives the ports a process listens on.
func listeners() func(pid int) []int {
	ports := map[int][]int{}
	// A row's length, and where its port and process are: MIB_TCPROW_OWNER_PID and MIB_TCP6ROW_OWNER_PID.
	for _, t := range []struct {
		family         uintptr
		row, port, pid int
	}{{windows.AF_INET, 24, 8, 20}, {windows.AF_INET6, 56, 20, 52}} {
		buf := listeningTable(t.family)
		if len(buf) < 4 {
			continue
		}
		for i := range int(binary.LittleEndian.Uint32(buf)) {
			at := 4 + i*t.row
			if at+t.row > len(buf) {
				break
			}
			pid := int(binary.LittleEndian.Uint32(buf[at+t.pid:]))
			ports[pid] = append(ports[pid], int(binary.BigEndian.Uint16(buf[at+t.port:])))
		}
	}
	return func(pid int) []int { return ports[pid] }
}
