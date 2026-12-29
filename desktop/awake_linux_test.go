package main

import (
	"bufio"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
)

// A desktop's service that keeps what it holds, as the real ones do.
type fakeKeeper struct {
	mu   sync.Mutex
	next uint32
	held map[uint32]string
	said []string
}

func (f *fakeKeeper) take(what string) uint32 {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.next++
	f.held[f.next] = what
	f.said = append(f.said, "+"+what)
	return f.next
}

func (f *fakeKeeper) drop(cookie uint32) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.said = append(f.said, "-"+f.held[cookie])
	delete(f.held, cookie)
}

// is waits for what is held, and holds nothing else.
func (f *fakeKeeper) is(t *testing.T, want ...string) {
	t.Helper()
	var got []string
	for end := time.Now().Add(2 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		f.mu.Lock()
		got = got[:0]
		for _, what := range f.held {
			got = append(got, what)
		}
		f.mu.Unlock()
		if strings.Join(got, ",") == strings.Join(want, ",") {
			return
		}
	}
	t.Fatalf("held %q, want %q", got, want)
}

// startBus runs a message bus of the test's own, for Still to find under env.
func startBus(t *testing.T, env string) *dbus.Conn {
	t.Helper()
	cmd := exec.Command("dbus-daemon", "--session", "--nofork", "--print-address")
	out, err := cmd.StdoutPipe()
	if err == nil {
		err = cmd.Start()
	}
	if err != nil {
		t.Skip("no dbus-daemon here: ", err)
	}
	t.Cleanup(func() { cmd.Process.Kill(); cmd.Wait() })
	address, err := bufio.NewReader(out).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(env, strings.TrimSpace(address))
	bus, err := dbus.Connect(strings.TrimSpace(address))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { bus.Close() })
	return bus
}

// buses are a session's and a system's, with nobody on them yet, and Still without a connection to either.
func buses(t *testing.T) (session, system *dbus.Conn) {
	session, system = startBus(t, "DBUS_SESSION_BUS_ADDRESS"), startBus(t, "DBUS_SYSTEM_BUS_ADDRESS")
	sessionBus, systemBus, letGo = nil, nil, nil
	t.Cleanup(func() { holdAwake(false, false); sessionBus, systemBus = nil, nil })
	return
}

func serveKeeper(t *testing.T, bus *dbus.Conn, k keeper, inhibit func(*fakeKeeper) any) *fakeKeeper {
	t.Helper()
	f := &fakeKeeper{held: map[uint32]string{}}
	err := bus.ExportMethodTable(map[string]any{
		"Inhibit": inhibit(f),
		k.release: func(cookie uint32) *dbus.Error { f.drop(cookie); return nil },
	}, dbus.ObjectPath(k.path), k.name)
	if err == nil {
		_, err = bus.RequestName(k.name, dbus.NameFlagDoNotQueue)
	}
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func plain(what string) func(*fakeKeeper) any {
	return func(f *fakeKeeper) any {
		return func(app, why string) (uint32, *dbus.Error) { return f.take(what), nil }
	}
}

func TestAwakeOnGnome(t *testing.T) {
	session, _ := buses(t)
	f := serveKeeper(t, session, gnomeSession, func(f *fakeKeeper) any {
		return func(app string, window uint32, why string, flags uint32) (uint32, *dbus.Error) {
			return f.take(fmt.Sprint(flags)), nil
		}
	})
	holdAwake(true, false)
	f.is(t, "4") // the screen may still turn off
	holdAwake(true, true)
	f.is(t, "12")
	holdAwake(false, false)
	f.is(t)
	if got := strings.Join(f.said, " "); got != "+4 +12 -4 -12" { // never a moment with no hold
		t.Errorf("asked %s", got)
	}
}

func TestAwakeOnKDE(t *testing.T) {
	session, _ := buses(t)
	sleep, screen := serveKeeper(t, session, power, plain("sleep")), serveKeeper(t, session, screenSaver, plain("screen"))
	holdAwake(true, false)
	sleep.is(t, "sleep")
	screen.is(t)
	holdAwake(true, true)
	sleep.is(t, "sleep")
	screen.is(t, "screen")
	holdAwake(false, false)
	sleep.is(t)
	screen.is(t)
}

// Without a desktop there is systemd, whose hold is a file kept open.
func TestAwakeOnLogind(t *testing.T) {
	_, system := buses(t)
	var asked []string
	var ends *os.File
	err := system.ExportMethodTable(map[string]any{"Inhibit": func(what, who, why, mode string) (dbus.UnixFD, *dbus.Error) {
		asked = append(asked, what+" "+mode)
		r, w, _ := os.Pipe()
		ends = r
		fd, _ := syscall.Dup(int(w.Fd()))
		syscall.CloseOnExec(fd)
		w.Close()
		time.AfterFunc(200*time.Millisecond, func() { syscall.Close(fd) }) // once it has been sent
		return dbus.UnixFD(fd), nil
	}}, "/org/freedesktop/login1", "org.freedesktop.login1.Manager")
	if err == nil {
		_, err = system.RequestName("org.freedesktop.login1", dbus.NameFlagDoNotQueue)
	}
	if err != nil {
		t.Fatal(err)
	}
	over := func(within time.Duration) bool { // the pipe ends when nobody has its other side open
		ends.SetReadDeadline(time.Now().Add(within))
		_, err := ends.Read(make([]byte, 1))
		return err != nil && !os.IsTimeout(err)
	}
	holdAwake(true, true)
	if len(asked) != 1 || asked[0] != "sleep:idle block" {
		t.Fatalf("asked %q", asked)
	}
	child := exec.Command("sleep", "5") // what Still starts must not keep the hold
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { child.Process.Kill(); child.Wait() }()
	if over(500 * time.Millisecond) {
		t.Fatal("it let go by itself")
	}
	holdAwake(false, false)
	if !over(2 * time.Second) {
		t.Error("still held")
	}
}

// Nobody to ask is no reason to stop working.
func TestAwakeWithNobody(t *testing.T) {
	buses(t)
	holdAwake(true, true)
	if letGo != nil {
		t.Error("it holds what nobody gave")
	}
	holdAwake(false, false)
}
