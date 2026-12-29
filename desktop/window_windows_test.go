package main

import (
	"runtime"
	"testing"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/w32"
	"golang.org/x/sys/windows"
)

// onUnseenDesktop runs fn on a thread whose windows go to a desktop of their own, which is never shown.
func onUnseenDesktop(t *testing.T, fn func()) {
	user32 := windows.NewLazySystemDLL("user32.dll")
	name, _ := windows.UTF16PtrFromString("still-test")
	done := make(chan string)
	go func() {
		runtime.LockOSThread() // never unlocked: the thread ends with the goroutine
		const everything = 0x10000000
		desktop, _, err := user32.NewProc("CreateDesktopW").Call(uintptr(unsafe.Pointer(name)), 0, 0, 0, everything, 0)
		if desktop == 0 {
			done <- "no desktop: " + err.Error()
			return
		}
		if ok, _, err := user32.NewProc("SetThreadDesktop").Call(desktop); ok == 0 {
			done <- "not moved to the desktop: " + err.Error() // nothing may be shown then
			return
		}
		fn()
		done <- ""
	}()
	if why := <-done; why != "" {
		t.Skip(why)
	}
}

// The dialog's struct is written out by hand, so it is shown for real, out of sight, and answered.
func TestCloseDialog(t *testing.T) {
	const clickButton, clickVerification = 0x0466, 0x0471
	for _, c := range []struct {
		button uintptr
		check  bool
		want   closing
	}{{100, false, closeQuit}, {100, true, closeQuit}, {2, true, closeCancel}} {
		onUnseenDesktop(t, func() {
			choice, dontAsk, err := closeDialog(0, notice{"2 agents are still working", "Closing Still stops them.", "Close Still", "Cancel", "Don’t ask again"}, func(dialog uintptr) {
				if c.check {
					w32.SendMessage(w32.HWND(dialog), clickVerification, 1, 0)
				}
				w32.PostMessage(w32.HWND(dialog), clickButton, c.button, 0)
			})
			if err != nil || choice != c.want || dontAsk != c.check {
				t.Errorf("button %d: %v %v %v", c.button, choice, dontAsk, err)
			}
		})
	}
}

func TestBadgeIcon(t *testing.T) {
	icon, err := w32.CreateSmallHIconFromImage(badgePNG(3, w32.GetSystemMetrics(w32.SM_CXSMICON)))
	if err != nil || icon == 0 {
		t.Fatal(icon, err)
	}
	w32.DestroyIcon(icon)
}

func TestMenuBar(t *testing.T) {
	old := desk.out
	desk.out = newOutbox()
	defer func() { desk.out = old }()
	bar := buildMenu()
	count := windows.NewLazySystemDLL("user32.dll").NewProc("GetMenuItemCount")
	if n, _, _ := count.Call(uintptr(bar)); int(n) != len(menus) {
		t.Fatalf("%d menus", n)
	}
	h := &host{hidden: true}
	if _, handled := h.menuMessage(1, wmCommand, firstCommand, 0); !handled {
		t.Fatal("the first command went unhandled")
	}
	if got := (<-desk.out.items).js; got != `__still.menu("settings")` {
		t.Fatal(got)
	}
	for _, other := range []uintptr{firstCommand - 1, uintptr(firstCommand + len(actions))} {
		if _, handled := h.menuMessage(1, wmCommand, other, 0); handled {
			t.Fatal("took a command that isn't the menu's")
		}
	}
	// Outside the menu the window keeps its size and focus messages.
	if _, handled := h.menuMessage(1, wmSize, 0, 0); handled {
		t.Fatal("swallowed a resize")
	}
}

func TestOnScreen(t *testing.T) {
	if !onScreen(100, 100) || onScreen(-100000, -100000) {
		t.Fatal("the primary screen's corner is on it, and far off isn't")
	}
}
