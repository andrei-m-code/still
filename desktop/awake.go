package main

import "time"

// wake is what the page asks of Keep Awake.
type wake struct{ On, Display, Linger bool }

// keepAwake holds the computer while the page asks for it, as the Mac app does: work that ends (Linger) lets go a
// little later, so a pause between turns is no chance to fall asleep, and the switch lets go at once.
func keepAwake(wants <-chan wake, linger time.Duration, hold func(system, display bool)) {
	var later <-chan time.Time
	for {
		select {
		case w, ok := <-wants:
			if !ok {
				return
			}
			later = nil
			switch {
			case w.On:
				hold(true, w.Display)
			case w.Linger:
				later = time.After(linger)
			default:
				hold(false, false)
			}
		case <-later:
			later = nil
			hold(false, false)
		}
	}
}
