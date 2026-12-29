//go:build !windows

// Linux remembers the window's size and notifies. It has no badge, menu bar or notice on closing: closing just
// quits, without asking, and ends the sessions as on Windows.
package main

import "github.com/wailsapp/wails/v3/pkg/application"

const canAskToClose = false

// The id is the name of the entry scripts/install.sh adds to the menu, which is how a desktop finds the icon.
func (h *host) platformOptions(o *application.Options) { o.Linux.ApplicationID = "app.still.Still" }

func (h *host) platformReady(shell, *outbox) {}

func hideFromTaskbar(*application.WebviewWindowOptions) {}

func startMaximised(o *application.WebviewWindowOptions) {
	o.StartState = application.WindowStateMaximised
}

// Only the size comes back: a Wayland window can't say where it goes, or know where it was.
func onScreen(int, int) bool { return false }

func titlePoint(*application.WebviewWindow) (int, int) { return 0, 0 }

func setTitleTheme(*application.WebviewWindow, string) {}

func retitle() {}

func setBadge(*application.WebviewWindow) {}

func closeNotice(*application.WebviewWindow, notice) (closing, bool) { return closeQuit, false }
