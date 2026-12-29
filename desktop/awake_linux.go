package main

import (
	"context"
	"errors"
	"log"
	"syscall"
	"time"

	"github.com/godbus/dbus/v5"
)

// Linux has no one place to ask for Keep Awake: each desktop has a service of its own. They are asked directly.
// The portal in front of them answers yes before it has heard them, also where they can't.
type keeper struct{ name, path, release string }

var (
	gnomeSession = keeper{"org.gnome.SessionManager", "/org/gnome/SessionManager", "Uninhibit"} // Cinnamon's and MATE's too
	power        = keeper{"org.freedesktop.PowerManagement.Inhibit", "/org/freedesktop/PowerManagement/Inhibit", "UnInhibit"}
	screenSaver  = keeper{"org.freedesktop.ScreenSaver", "/org/freedesktop/ScreenSaver", "UnInhibit"}
)

// What GNOME's session takes.
const (
	gnomeSuspend = 4
	gnomeIdle    = 8
)

const awakeWhy = "Keep Awake is on"

var (
	sessionBus, systemBus *dbus.Conn
	letGo                 []func() // what ends the hold of the moment
)

// holdAwake keeps the computer from its idle sleep, or lets go. A hold ends with Still's connection too, so one that
// crashed holds nothing. What a closed lid does is left to the system.
func holdAwake(system, display bool) {
	before := letGo
	letGo = nil
	if system {
		var err error
		if letGo, err = takeHold(display); err != nil {
			log.Println("Keep Awake:", err)
		}
	}
	for _, end := range before { // after the new one is there, so nothing slips in between
		end()
	}
}

func takeHold(display bool) (ends []func(), err error) {
	flags, what := uint32(gnomeSuspend), "sleep"
	if display {
		flags, what = flags|gnomeIdle, what+":idle"
	}
	session, noSession := onBus(&sessionBus, dbus.ConnectSessionBus)
	if noSession == nil {
		if end := gnomeSession.ask(session, "Still", uint32(0), awakeWhy, flags); end != nil {
			return []func(){end}, nil
		}
		if end := power.ask(session, "Still", awakeWhy); end != nil {
			ends = append(ends, end)
		}
	}
	if ends == nil { // no desktop that answers: systemd's own, which window managers without one go by
		end, err := logind(what)
		if err != nil {
			return nil, errors.Join(errors.New("nothing here holds off sleep"), noSession, err)
		}
		ends = append(ends, end)
	}
	if display && noSession == nil {
		if end := screenSaver.ask(session, "Still", awakeWhy); end != nil {
			ends = append(ends, end)
		}
	}
	return ends, nil
}

// ask takes a hold and gives what ends it, or nil where the service isn't there or refuses. It is never started for
// this: one that doesn't run isn't what this desktop goes by.
func (k keeper) ask(bus *dbus.Conn, args ...any) func() {
	o := bus.Object(k.name, dbus.ObjectPath(k.path))
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	c := o.CallWithContext(ctx, k.name+".Inhibit", dbus.FlagNoAutoStart, args...)
	if c.Err != nil || len(c.Body) == 0 {
		return nil
	}
	cookie := c.Body[0]
	return func() { o.Go(k.name+"."+k.release, dbus.FlagNoReplyExpected|dbus.FlagNoAutoStart, nil, cookie) }
}

// logind holds for as long as the file it answers with is open.
func logind(what string) (func(), error) {
	bus, err := onBus(&systemBus, dbus.ConnectSystemBus)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var fd dbus.UnixFD
	err = bus.Object("org.freedesktop.login1", "/org/freedesktop/login1").
		CallWithContext(ctx, "org.freedesktop.login1.Manager.Inhibit", 0, what, "Still", awakeWhy, "block").Store(&fd)
	if err != nil {
		return nil, err
	}
	return func() { syscall.Close(int(fd)) }, nil
}

// onBus is the connection to a bus, made anew if it was lost.
func onBus(conn **dbus.Conn, connect func(...dbus.ConnOption) (*dbus.Conn, error)) (*dbus.Conn, error) {
	if *conn == nil || !(*conn).Connected() {
		c, err := connect()
		if err != nil {
			return nil, err
		}
		*conn = c
	}
	return *conn, nil
}
