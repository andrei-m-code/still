// What the window and the taskbar do to get the user's attention and to look at home: where the window was, its
// title bar and menu, the badge, and the notice on closing. As native/App.swift does on the Mac.
package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// frame is what Still remembers of its window between runs, in window.json in the data folder.
type frame struct {
	X, Y, Width, Height int // where it sat when neither maximised nor minimised, as Wails measures
	PX, PY              int // the middle of its title bar then, in the screen's own pixels
	Maximised           bool
	QuitUnasked         bool // "Don't ask again", on the question when closing
}

func readFrame(path string) (f frame) {
	if b, err := os.ReadFile(path); err == nil && json.Unmarshal(b, &f) != nil {
		f = frame{}
	}
	return f
}

func writeFrame(path string, f frame) {
	b, _ := json.Marshal(f)
	if os.WriteFile(path+".new", b, 0o600) == nil {
		os.Rename(path+".new", path)
	}
}

// place puts a window where the last one was, if its title bar would still be on a screen, and says whether it
// was maximised.
func (f frame) place(o *application.WebviewWindowOptions, visible func(x, y int) bool) (maximised bool) {
	if f.Width >= o.MinWidth && f.Height >= o.MinHeight {
		o.Width, o.Height = f.Width, f.Height
		if visible(f.PX, f.PY) {
			o.InitialPosition, o.X, o.Y = application.WindowXY, f.X, f.Y
		}
	}
	return f.Maximised
}

// desk is the state of the one window.
var desk struct {
	sync.Mutex // guards saved, later and theme
	saved      frame
	later      *time.Timer // writes the frame once the window has come to rest
	theme      string      // as the page last sent it

	ui     shell
	out    *outbox
	busy   atomic.Int32 // agents in the middle of a turn
	badge  atomic.Int32 // sessions that want the user
	asking atomic.Bool  // the notice on closing is up
}

func (h *host) frameFile() string { return filepath.Join(h.data, "window.json") }

// keep changes what is remembered, and writes it soon. A hidden copy remembers nothing.
func (h *host) keep(change func(f *frame)) {
	if h.hidden {
		return
	}
	desk.Lock()
	defer desk.Unlock()
	f := desk.saved
	change(&f)
	if f == desk.saved {
		return
	}
	desk.saved = f
	if desk.later == nil {
		desk.later = time.AfterFunc(time.Second, h.writeKept)
	} else {
		desk.later.Reset(time.Second)
	}
}

func (h *host) writeKept() {
	desk.Lock()
	defer desk.Unlock()
	writeFrame(h.frameFile(), desk.saved)
}

// appOptions adds what the app needs before it is made.
func (h *host) appOptions(o *application.Options) { h.platformOptions(o) }

// windowOptions adjusts the window before it is made.
func (h *host) windowOptions(app *application.App, o *application.WebviewWindowOptions) {
	if h.hidden {
		hideFromTaskbar(o)
		return
	}
	f := readFrame(h.frameFile())
	desk.Lock()
	desk.saved = f
	desk.Unlock()
	if f.place(o, onScreen) {
		startMaximised(o)
	}
}

// windowReady is called once the window is there, before the app runs.
func (h *host) windowReady(ui shell, out *outbox) {
	desk.ui, desk.out = ui, out
	moved := func(*application.WindowEvent) { h.remember() }
	for _, e := range []events.WindowEventType{events.Common.WindowDidMove, events.Common.WindowDidResize,
		events.Common.WindowMaximise, events.Common.WindowUnMaximise} {
		ui.win.OnWindowEvent(e, moved)
	}
	ui.win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if !h.closesQuietly() {
			e.Cancel()
			go h.askToClose()
		}
	})
	h.platformReady(ui, out)
}

// remember notes where the window is now.
func (h *host) remember() {
	win := desk.ui.win
	b := win.Bounds()
	if h.hidden || b.Width == 0 || win.IsMinimised() || win.IsFullscreen() {
		return
	}
	max := win.IsMaximised()
	px, py := titlePoint(win)
	h.keep(func(f *frame) {
		f.Maximised = max
		if !max {
			f.X, f.Y, f.Width, f.Height, f.PX, f.PY = b.X, b.Y, b.Width, b.Height, px, py
		}
	})
}

// windowClosed is called after the app has stopped.
func (h *host) windowClosed() {
	desk.Lock()
	defer desk.Unlock()
	if desk.later != nil && desk.later.Stop() {
		writeFrame(h.frameFile(), desk.saved)
	}
}

// attention takes what the page says about sessions: "badge" (how many want the user) and "busy" (how many
// agents are in the middle of a turn).
func (h *host) attention(ui shell, m string, raw json.RawMessage) {
	n := int32(arg[struct{ N int }](raw).N)
	switch m {
	case "busy":
		desk.busy.Store(n)
	case "badge":
		desk.badge.Store(n)
		if !h.hidden {
			setBadge(ui.win, int(n))
		}
	}
}

type closing int

const (
	closeCancel closing = iota
	closeQuit
)

// closesQuietly says whether Still may close without asking: nothing is cut off that the user would miss.
func (h *host) closesQuietly() bool {
	desk.Lock()
	defer desk.Unlock()
	return h.hidden || !canAskToClose || desk.busy.Load() == 0 || desk.saved.QuitUnasked
}

// quit is Quit Still from the menu: the same as closing the window.
func (h *host) quit() {
	if h.closesQuietly() {
		desk.ui.app.Quit()
		return
	}
	h.askToClose()
}

func (h *host) askToClose() {
	if !desk.asking.CompareAndSwap(false, true) {
		return
	}
	defer desk.asking.Store(false)
	choice, dontAsk := closeNotice(desk.ui.win, int(desk.busy.Load()))
	if choice != closeQuit {
		return
	}
	if dontAsk {
		h.keep(func(f *frame) { f.QuitUnasked = true })
	}
	desk.ui.app.Quit()
}

// appearance gives the title bar the page's theme: "light", "dark" or "system".
func (h *host) appearance(ui shell, raw json.RawMessage) (any, error) {
	theme := arg[struct{ Theme string }](raw).Theme
	desk.Lock()
	desk.theme = theme
	desk.Unlock()
	setTitleTheme(ui.win, theme)
	return true, nil
}

func darkTitle(theme string, systemDark bool) bool {
	switch theme {
	case "dark":
		return true
	case "light", "paper":
		return false
	}
	return systemDark
}
