package main

import (
	"fmt"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/wailsapp/wails/v3/pkg/w32"
	"golang.org/x/sys/windows"
)

const canAskToClose = true

const (
	wmSize       = 0x0005
	wmSetFocus   = 0x0007
	wmShowWindow = 0x0018
	wmCommand    = 0x0111
	wmSysCommand = 0x0112
	scMaximize   = 0xF030
)

// win is what only Windows needs of the window. All but the atomics belong to the main thread.
var win struct {
	hwnd          atomic.Uintptr // known once the window shows
	maximise      atomic.Bool    // maximise it when it does
	buttonCreated uint32         // the message that says the taskbar has a button for it
}

// platformOptions looks at every message of the window: for what Wails has no word for.
func (h *host) platformOptions(o *application.Options) {
	name, _ := windows.UTF16PtrFromString("TaskbarButtonCreated")
	win.buttonCreated = w32.RegisterWindowMessage(name)
	o.Windows.WndProcInterceptor = h.intercept
	prev := o.RawMessageHandler
	o.RawMessageHandler = func(w application.Window, raw string, origin *application.OriginInfo) {
		if raw == altTapped {
			go h.openMenu()
			return
		}
		prev(w, raw, origin)
	}
}

func (h *host) intercept(hwnd uintptr, msg uint32, wparam, lparam uintptr) (uintptr, bool) {
	// The first window to show is Still's own: the only other one here is never shown.
	if msg == wmShowWindow && wparam != 0 && win.hwnd.CompareAndSwap(0, hwnd) && win.maximise.Load() {
		w32.PostMessage(w32.HWND(hwnd), wmSysCommand, scMaximize, 0)
	}
	if hwnd != win.hwnd.Load() {
		return 0, false
	}
	if msg == win.buttonCreated && msg != 0 && !h.hidden {
		go setBadge(desk.ui.win)
	}
	return h.menuMessage(hwnd, msg, wparam, lparam)
}

func (h *host) platformReady(ui shell, out *outbox) {
	ui.win.OnWindowEvent(events.Common.WindowRuntimeReady, func(*application.WindowEvent) { ui.win.ExecJS(altScript) })
	// Wails turns the title bar with the system, whatever the page has chosen: choose it again afterwards.
	ui.app.Event.OnApplicationEvent(events.Common.ThemeChanged, func(*application.ApplicationEvent) {
		time.AfterFunc(300*time.Millisecond, func() {
			desk.Lock()
			theme := desk.theme
			desk.Unlock()
			if theme != "" {
				setTitleTheme(ui.win, theme)
			}
		})
	})
}

func hideFromTaskbar(o *application.WebviewWindowOptions) { o.Windows.HiddenOnTaskbar = true }

// startMaximised waits for the window to show: Wails would maximise it first and move it afterwards.
func startMaximised(*application.WebviewWindowOptions) { win.maximise.Store(true) }

// onScreen says whether a point, in the screen's own pixels, is where a window can be taken hold of.
func onScreen(x, y int) bool {
	m := w32.MonitorFromPoint(x, y, w32.MONITOR_DEFAULTTONULL)
	if m == 0 {
		return false
	}
	info := w32.MONITORINFO{CbSize: uint32(unsafe.Sizeof(w32.MONITORINFO{}))}
	return w32.GetMonitorInfo(m, &info) && x >= int(info.RcWork.Left) && x < int(info.RcWork.Right) &&
		y >= int(info.RcWork.Top) && y < int(info.RcWork.Bottom)
}

func titlePoint(w *application.WebviewWindow) (x, y int) {
	application.InvokeSync(func() {
		if h := w.NativeWindow(); h != nil {
			r := w32.GetWindowRect(w32.HWND(h))
			x, y = int(r.Left+r.Right)/2, int(r.Top)+14
		}
	})
	return
}

func setTitleTheme(w *application.WebviewWindow, theme string) {
	application.InvokeSync(func() {
		if h := w.NativeWindow(); h != nil {
			w32.SetTitleBarDark(uintptr(h), darkTitle(theme, w32.IsCurrentlyDarkMode()))
		}
	})
}

// ---------------------------------------------------------------- badge

var taskbar *w32.ITaskbarList3 // made on the main thread and kept

// setBadge lays the number of sessions that want the user over Still's taskbar button, or takes it away. The
// number is read where it is drawn, so of two calls the later one never draws the older number.
func setBadge(w *application.WebviewWindow) {
	application.InvokeSync(func() {
		n := int(desk.badge.Load())
		h := w.NativeWindow()
		if h == nil {
			return
		}
		if taskbar == nil {
			t, err := w32.NewTaskbarList3()
			if err != nil {
				return
			}
			taskbar = t
		}
		var icon w32.HICON
		var says *uint16
		if n > 0 {
			icon, _ = w32.CreateSmallHIconFromImage(badgePNG(n, w32.GetSystemMetrics(w32.SM_CXSMICON)))
			says, _ = windows.UTF16PtrFromString(fmt.Sprintf("%d waiting", n))
		}
		taskbar.SetOverlayIcon(w32.HWND(h), icon, says) // the taskbar keeps a copy of the icon
		if icon != 0 {
			w32.DestroyIcon(icon)
		}
	})
}

// ---------------------------------------------------------------- the notice on closing

func closeNotice(w *application.WebviewWindow, busy int) (choice closing, dontAsk bool) {
	if w.IsMinimised() { // its dialog would be out of sight with it
		w.UnMinimise()
	}
	application.InvokeSync(func() {
		var err error
		choice, dontAsk, err = closeDialog(uintptr(w.NativeWindow()), busy, nil)
		if err != nil {
			choice = closeQuit // closing was asked for, and nothing is lost that can't be resumed
		}
	})
	return
}

// closeDialog is the task dialog: the one Windows dialog with its own button titles and a checkbox. pressed, for
// tests, is told of the dialog once it is up.
func closeDialog(owner uintptr, busy int, pressed func(dialog uintptr)) (closing, bool, error) {
	const (
		quitID, cancelID      = 100, 2
		allowCancel, relative = 0x0008, 0x1000
		created               = 0 // TDN_CREATED
	)
	heading, rest := "An agent is still working", "it. It picks"
	if busy != 1 {
		heading, rest = fmt.Sprintf("%d agents are still working", busy), "them. They pick"
	}
	var pins runtime.Pinner
	defer pins.Unpin()
	text := func(t string) uintptr {
		p, _ := windows.UTF16PtrFromString(t)
		pins.Pin(p)
		return uintptr(unsafe.Pointer(p))
	}
	// TASKDIALOGCONFIG and TASKDIALOG_BUTTON are packed to the byte, so they are written out.
	var buttons []byte
	for _, b := range []struct {
		id    uint32
		title string
	}{{quitID, "Close Still"}, {cancelID, "Cancel"}} {
		buttons = appendPointer(appendUint32(buttons, b.id), text(b.title))
	}
	pins.Pin(&buttons[0])

	var callback uintptr
	if pressed != nil {
		callback = windows.NewCallback(func(hwnd, msg, wparam, lparam, data uintptr) uintptr {
			if msg == created {
				pressed(hwnd)
			}
			return 0
		})
	}

	var c []byte
	u := func(v uint32) { c = appendUint32(c, v) }
	p := func(v uintptr) { c = appendPointer(c, v) }
	u(0) // cbSize, set below
	p(owner)
	p(0) // hInstance
	u(allowCancel | relative)
	u(0) // no common buttons
	p(text("Still"))
	p(0) // icon
	p(text(heading))
	p(text("Closing Still stops " + rest + " up again when you open Still, but a command that is running now is cut off."))
	u(2)
	p(uintptr(unsafe.Pointer(&buttons[0])))
	u(quitID) // the default
	u(0)      // no radio buttons
	p(0)
	u(0)
	p(text("Don\u2019t ask again"))
	for range 5 { // expanded information and its two controls, footer icon, footer
		p(0)
	}
	p(callback)
	p(0) // callback data
	u(0) // width
	c[0], c[1] = byte(len(c)), byte(len(c)>>8)
	pins.Pin(&c[0])

	indirect, done, err := themedTaskDialog()
	if err != nil {
		return closeCancel, false, err
	}
	defer done()
	// The results come back to the heap: the dialog runs Go code in its message loop, which may move this stack.
	answer := new(struct{ button, checked int32 })
	pins.Pin(answer)
	hr, _, _ := syscall.SyscallN(indirect, uintptr(unsafe.Pointer(&c[0])), uintptr(unsafe.Pointer(&answer.button)), 0,
		uintptr(unsafe.Pointer(&answer.checked)))
	if int32(hr) < 0 {
		return closeCancel, false, fmt.Errorf("task dialog: %#x", uint32(hr))
	}
	choice := closeCancel
	switch answer.button {
	case quitID:
		choice = closeQuit
	}
	return choice, answer.checked != 0, nil
}

func appendUint32(b []byte, v uint32) []byte {
	return append(b, byte(v), byte(v>>8), byte(v>>16), byte(v>>24))
}

func appendPointer(b []byte, v uintptr) []byte {
	for i := range unsafe.Sizeof(v) {
		b = append(b, byte(v>>(8*i)))
	}
	return b
}

// themedTaskDialog finds TaskDialogIndirect, which only version 6 of the common controls has. Still.exe has no
// manifest that asks for it, so the one inside shell32 is borrowed until done is called, on the same thread.
func themedTaskDialog() (proc uintptr, done func(), err error) {
	type actctx struct {
		size, flags            uint32
		source                 *uint16
		architecture, language uint16
		directory              *uint16
		resource               uintptr
		application            *uint16
		module                 uintptr
	}
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return proc, nil, err
	}
	source, _ := windows.UTF16PtrFromString(filepath.Join(system, "shell32.dll"))
	const resourceName = 0x008
	context := actctx{flags: resourceName, source: source, resource: 124}
	context.size = uint32(unsafe.Sizeof(context))
	kernel := windows.NewLazySystemDLL("kernel32.dll")
	h, _, e := kernel.NewProc("CreateActCtxW").Call(uintptr(unsafe.Pointer(&context)))
	if windows.Handle(h) == windows.InvalidHandle {
		return proc, nil, fmt.Errorf("activation context: %w", e)
	}
	var cookie uintptr
	if ok, _, e := kernel.NewProc("ActivateActCtx").Call(h, uintptr(unsafe.Pointer(&cookie))); ok == 0 {
		kernel.NewProc("ReleaseActCtx").Call(h)
		return proc, nil, fmt.Errorf("activation context: %w", e)
	}
	done = func() {
		kernel.NewProc("DeactivateActCtx").Call(0, cookie)
		kernel.NewProc("ReleaseActCtx").Call(h)
	}
	dll, err := windows.LoadLibrary("comctl32.dll") // the context decides which one
	if err == nil {
		proc, err = windows.GetProcAddress(dll, "TaskDialogIndirect")
	}
	if err != nil {
		done()
		return proc, nil, err
	}
	return proc, done, nil
}
