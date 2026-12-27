package main

import (
	"testing"
	"time"
)

func TestKeepAwake(t *testing.T) {
	wants, held := make(chan wake), make(chan [2]bool, 8)
	go keepAwake(wants, 60*time.Millisecond, func(system, display bool) { held <- [2]bool{system, display} })
	defer close(wants)

	next := func(system, display bool) {
		t.Helper()
		select {
		case got := <-held:
			if got != [2]bool{system, display} {
				t.Fatalf("held %v, want %v", got, [2]bool{system, display})
			}
		case <-time.After(2 * time.Second):
			t.Fatal("nothing changed")
		}
	}
	quiet := func(d time.Duration) {
		t.Helper()
		select {
		case got := <-held:
			t.Fatalf("changed to %v too soon", got)
		case <-time.After(d):
		}
	}

	wants <- wake{On: true}
	next(true, false)
	wants <- wake{Linger: true} // work ended: let go later
	quiet(20 * time.Millisecond)
	next(false, false)

	wants <- wake{On: true, Display: true}
	next(true, true)
	wants <- wake{Linger: true}
	wants <- wake{On: true} // work began again before the time was up
	next(true, false)
	quiet(120 * time.Millisecond)

	wants <- wake{} // switched off
	next(false, false)
}
