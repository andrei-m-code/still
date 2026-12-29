// The Mac menu bar's commands as a Windows menu bar that is only there after a tap on Alt, so it costs no row.
// It registers no accelerators: every key belongs to the page and the terminal in it. Edit has no menu, as
// its commands are not the page's to be asked for.
package main

import (
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/w32"
	"golang.org/x/sys/windows"
)

const altTapped = "still.menu"

// altScript tells when Alt is tapped on its own. The page has the keys: the window never sees them.
const altScript = `(() => {
  if (window.__stillAlt || !window.chrome?.webview) return
  window.__stillAlt = true
  let alone = false
  addEventListener('keydown', e => { if (!e.repeat) alone = e.key === 'Alt' && !e.ctrlKey && !e.shiftKey && !e.metaKey }, true)
  addEventListener('keyup', e => {
    const tap = alone && e.key === 'Alt'
    alone = false
    if (tap) { e.preventDefault(); chrome.webview.postMessage('` + altTapped + `') }
  }, true)
  for (const type of ['pointerdown', 'wheel', 'blur']) addEventListener(type, () => { alone = false }, true)
})()`

type menuItem struct {
	title string // empty for a separator
	run   func(h *host)
}

// onPage is a command the page carries out, by the name runCommand knows it by.
func onPage(title, name string) menuItem {
	return menuItem{title, func(*host) { desk.out.call("menu", name) }}
}

var menus = []struct {
	title string
	items []menuItem
}{
	{"&Still", []menuItem{onPage("&Settings\u2026", "settings"), onPage("&Check for Updates\u2026", "checkUpdates"), {},
		{"&Quit Still", (*host).quit}}},
	{"&File", []menuItem{onPage("&Open Workspace\u2026", "openFolder"), onPage("&Join Shared Project\u2026", "joinShared"), {},
		onPage("&Quick Open File\u2026", "quickOpen")}},
	{"&View", []menuItem{onPage("&Command Palette\u2026", "palette"), onPage("&Find Session\u2026", "findSession"), {},
		onPage("&Sessions", "modeSessions"), onPage("F&iles", "modeFiles"), onPage("C&hanges", "modeChanges"), {},
		onPage("&Toggle Sidebar", "toggleSidebar"), {},
		{"F&ull Screen", func(*host) { desk.ui.win.ToggleFullscreen() }}}},
	{"&Window", []menuItem{{"Mi&nimize", func(*host) { desk.ui.win.Minimise() }},
		{"Ma&ximize", func(*host) { desk.ui.win.ToggleMaximise() }}}},
}

const firstCommand = 0x4100

// These belong to the main thread.
var (
	menuBar w32.HMENU
	actions []func(*host) // by command number, from firstCommand
	inMenu  bool
)

// named is a title in the page's language. In English it keeps its underlined letter, which others go without.
func named(title string) string {
	plain := strings.ReplaceAll(title, "&", "")
	if t := say(plain); t != plain {
		return t
	}
	return title
}

// retitle has the bar built anew when it is next asked for.
func retitle() {
	application.InvokeAsync(func() {
		if menuBar != 0 && !inMenu {
			w32.DestroyMenu(menuBar)
			menuBar, actions = 0, nil
		}
	})
}

func buildMenu() w32.HMENU {
	if menuBar != 0 {
		return menuBar
	}
	label := func(s string) *uint16 {
		p, _ := windows.UTF16PtrFromString(s)
		return p
	}
	menuBar = w32.CreateMenu()
	for _, m := range menus {
		sub := w32.HMENU(w32.CreatePopupMenu())
		for _, it := range m.items {
			if it.title == "" {
				w32.AppendMenu(sub, w32.MF_SEPARATOR, 0, nil)
				continue
			}
			w32.AppendMenu(sub, w32.MF_STRING, uintptr(firstCommand+len(actions)), label(named(it.title)))
			actions = append(actions, it.run)
		}
		w32.AppendMenu(menuBar, w32.MF_POPUP, uintptr(sub), label(named(m.title)))
	}
	return menuBar
}

// openMenu shows the bar, in the keyboard's menu mode, until something is picked or it is left.
func (h *host) openMenu() {
	if h.hidden { // menus answer a hidden copy as if cancelled
		return
	}
	application.InvokeSync(func() {
		hwnd := w32.HWND(win.hwnd.Load())
		if hwnd == 0 || inMenu || w32.GetForegroundWindow() != hwnd {
			return
		}
		bar := buildMenu()
		inMenu = true
		w32.SetFocus(hwnd) // out of the page, which would keep the arrows
		w32.SetMenu(hwnd, bar)
		w32.SendMessage(hwnd, wmSysCommand, w32.SC_KEYMENU, 0) // returns when the menu is done with
		w32.SetMenu(hwnd, 0)
		inMenu = false
		if w32.GetForegroundWindow() == hwnd {
			desk.ui.win.Focus()
		}
	})
}

// menuMessage takes the window's messages that are the menu's.
func (h *host) menuMessage(hwnd uintptr, msg uint32, wparam, lparam uintptr) (uintptr, bool) {
	switch msg {
	case wmCommand:
		i := int(wparam&0xffff) - firstCommand
		if lparam == 0 && wparam>>16 == 0 && i >= 0 && i < len(actions) {
			go actions[i](h)
			return 0, true
		}
	case wmSize, wmSetFocus:
		// While the bar is up the page keeps its size, so no terminal is resized for a look at the menu, and
		// Wails doesn't take the keys back into the page.
		if inMenu {
			return 0, true
		}
	case wmSysCommand:
		// Alt or F10 on the window itself, or passed up by the page.
		if wparam&0xfff0 == w32.SC_KEYMENU && lparam == 0 && !inMenu {
			go h.openMenu()
			return 0, true
		}
	}
	return 0, false
}
