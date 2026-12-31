// Still for Windows: the Mac app's web UI in a Wails window, with this program where the Swift code is there.
// Sessions run in still-session processes, which are ended when the window closes and brought back at the next launch.
package main

import (
	"embed"
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	asker "github.com/andrei-m-code/still/shared/ask"
	"github.com/andrei-m-code/still/shared/runs"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

//go:embed all:dist
var dist embed.FS

//go:embed all:web
var webFiles embed.FS

// images are the only files of the machine the page may load, as the Mac app's still-img scheme.
var images = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
	".svg": "image/svg+xml", ".bmp": "image/bmp", ".ico": "image/x-icon", ".avif": "image/avif",
}

func (h *host) bootScript() []byte {
	boot, _ := json.Marshal(map[string]any{
		"ws": h.saved(), "home": web(h.home), "worker": web(h.worker), "runs": web(filepath.Join(h.data, "runs")),
		"shell": web(h.shell), "version": version, "debug": os.Getenv("STILL_DEBUG") == "1",
		"os": runtime.GOOS, "build": windowsBuild(), "img": "/img/",
	})
	return []byte("window.__STILL_BOOT__=" + string(boot) + ";")
}

// pages serves the UI: the built page as it is, with this platform's scripts and styles put in.
func (h *host) pages() http.Handler {
	ui, _ := fs.Sub(dist, "dist")
	extra, _ := fs.Sub(webFiles, "web")
	uiFiles, extraFiles := http.FileServerFS(ui), http.FileServerFS(extra)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		if path, ok := strings.CutPrefix(r.URL.Path, "/img/"); ok {
			path = native(path)
			if t := images[strings.ToLower(filepath.Ext(path))]; t != "" && filepath.IsAbs(path) {
				if data, err := os.ReadFile(path); err == nil {
					w.Header().Set("Content-Type", t)
					w.Write(data)
					return
				}
			}
			http.NotFound(w, r)
			return
		}
		switch r.URL.Path {
		case "/", "/index.html":
			page, err := fs.ReadFile(ui, "index.html")
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			s := strings.Replace(string(page), "</head>", `<link rel="stylesheet" href="platform.css">`+"\n</head>", 1)
			s = strings.Replace(s, `<script src="app.js">`, `<script src="boot.js"></script><script src="shim.js"></script><script src="app.js">`, 1)
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Write([]byte(s))
		case "/boot.js":
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			w.Write(h.bootScript())
		case "/shim.js", "/platform.css":
			extraFiles.ServeHTTP(w, r)
		default:
			uiFiles.ServeHTTP(w, r)
		}
	})
}

func main() {
	out := newOutbox()
	h, err := newHost(out)
	if err != nil {
		fail(err)
	}
	if runtime.GOOS == "linux" && len(os.Args) > 1 && os.Args[1] == bootFlag { // started with the computer, where nobody may be logged in
		h.background()
		return
	}
	go h.remote.server.alone()
	in := newInbox()
	var ui shell

	var browserArgs []string
	if os.Getenv("STILL_DEBUG") == "1" { // development only: scripts/dbg drives the page through this port
		port := os.Getenv("STILL_DEBUG_PORT")
		if port == "" {
			port = "9333"
		}
		browserArgs = append(browserArgs, "--remote-debugging-port="+port)
	}

	options := application.Options{
		Name:   "Still",
		Assets: application.AssetOptions{Handler: h.pages(), DisableLogging: true},
		RawMessageHandler: func(_ application.Window, raw string, origin *application.OriginInfo) {
			// Only the page this program serves may speak.
			if origin == nil || ownPage(origin.Origin) {
				in.receive(raw)
			}
		},
		Windows: application.WindowsOptions{
			WebviewUserDataPath:   filepath.Join(h.data, "webview"),
			AdditionalBrowserArgs: browserArgs,
		},
	}
	h.appOptions(&options)
	if !h.custom { // one copy of the user's own: two would write over each other's workspace
		options.SingleInstance = &application.SingleInstanceOptions{
			UniqueID: "app.still.desktop",
			OnSecondInstanceLaunch: func(application.SecondInstanceData) {
				if ui.win != nil {
					ui.win.Restore()
					ui.win.Focus()
				}
			},
		}
	}
	ui.app = application.New(options)

	window := application.WebviewWindowOptions{
		Title: "Still", Width: 1320, Height: 840, MinWidth: 760, MinHeight: 460,
		BackgroundColour: application.NewRGB(23, 25, 27),
		URL:              "/",
		EnableFileDrop:   true,
	}
	if h.hidden { // drawn, so it can be looked at through the debug port, but nowhere on the screen
		window.InitialPosition, window.X, window.Y = application.WindowXY, -20000, -20000
	}
	h.windowOptions(ui.app, &window)
	ui.win = ui.app.Window.NewWithOptions(window)
	ui.win.OnWindowEvent(events.Common.WindowFocus, func(*application.WindowEvent) { out.call("focus", true) })
	ui.win.OnWindowEvent(events.Common.WindowLostFocus, func(*application.WindowEvent) { out.call("focus", false) })

	h.remote.serveEarly()
	h.remote.browse = func(page string) error {
		if h.hidden { // nothing opens on anyone's screen: whoever tests it finds the page in the log
			log.Println("open", page)
			return nil
		}
		return ui.app.Browser.OpenURL(page)
	}

	out.eval = ui.win.ExecJS
	h.windowReady(ui, out)
	go out.pump()
	go func() {
		runtime.LockOSThread() // a hold belongs to its thread
		keepAwake(h.wake, 30*time.Second, holdAwake)
	}()
	go h.keepSaving()
	go h.serve(ui, in, out)

	if err := ui.app.Run(); err != nil {
		fail(err)
	}
	asker.StopAll()
	var left sync.WaitGroup // what others started on this computer ends at the same time
	left.Go(h.remote.server.quit)
	if h.remote.server.atBoot() { // Still runs on with no window, and so does what runs here
		h.att.detachAll()
	} else {
		h.endSessions()
	}
	left.Wait()
	h.remote.close()
	h.windowClosed()
	h.install()
}

// serve takes the page's messages one at a time, in the order they were sent. Requests that may take a while
// are answered on goroutines of their own.
func (h *host) serve(ui shell, in *inbox, out *outbox) {
	for m := range in.out {
		if m.M == "page.loaded" { // a new load of the page: nothing of the last one is attached
			h.att.detachAll()
			h.remote.detachAll()
			h.wake <- wake{}
			continue
		}
		if m.ID == 0 {
			h.tell(ui, m)
			continue
		}
		reply := func(result any, err error) {
			text := ""
			if err != nil {
				text = err.Error()
			}
			out.reply(m.Epoch, m.ID, result, text)
		}
		// The workspace is long and comes after every change: it is read once, here, and written by the saver,
		// so neither holds up what is typed behind it.
		if m.M == "ws.save" {
			h.saves <- saving{arg[struct {
				JSON string `json:"json"`
			}](m.A).JSON, func(err error) { reply(err == nil, err) }}
			continue
		}
		answer := func() { reply(h.call(ui, m.M, m.A)) }
		// What goes to a server must not hold up the messages behind it.
		switch a := arg[struct{ ID, Host, After string }](m.A); {
		case m.M == "run.attach" && a.Host != "":
			h.remote.attach(a.Host, a.ID, a.After, func(ok bool) { out.reply(m.Epoch, m.ID, ok, "") })
		case inOrder[m.M] && a.Host == "":
			answer()
		default:
			go answer()
		}
	}
}

// tell handles what wants no answer: mostly what is typed.
func (h *host) tell(ui shell, m message) {
	a := arg[struct {
		ID         string
		D          string
		Cols, Rows int
		Ask        string
		Code       int
		Out, Err   string
	}](m.A)
	if h.remote.has(a.ID) { // a run on a server: the same messages, sent there
		switch m.M {
		case "w":
			h.remote.send(a.ID, 'i', []byte(a.D))
		case "wa":
			h.remote.send(a.ID, 'a', []byte(a.D))
		case "wb":
			h.remote.send(a.ID, 'i', latin1(a.D))
		case "resize":
			h.remote.send(a.ID, 'r', runs.Size(a.Cols, a.Rows))
		case "nudge":
			h.remote.send(a.ID, 'n', nil)
		case "detach":
			h.remote.detach(a.ID)
		}
		return
	}
	switch m.M {
	case "w", "wa":
		h.att.send(a.ID, 'i', []byte(a.D))
	case "wb":
		h.att.send(a.ID, 'i', latin1(a.D))
	case "resize":
		if a.Cols > 0 && a.Rows > 0 {
			h.att.send(a.ID, 'r', runs.Size(a.Cols, a.Rows))
		}
	case "nudge":
		h.att.send(a.ID, 'n', nil)
	case "answer":
		h.att.send(a.ID, 'a', answered(a.Ask, a.Code, a.Out, a.Err))
	case "detach":
		h.att.detach(a.ID)
	case "awake":
		h.wake <- arg[wake](m.A)
	case "badge", "busy":
		h.attention(ui, m.M, m.A)
	case "titles":
		words := arg[struct{ Words map[string]string }](m.A).Words
		desk.titles.Store(&words)
		retitle()
	case "flushed": // what leave waits for: the page has sent what it had yet to save, and here it is behind that
		h.saves <- saving{done: func(error) {
			select {
			case h.flushed <- struct{}{}:
			default:
			}
		}}
	}
	// "drag" is for the Mac window, which has no title bar of the system's to drag it by.
}

// ownPage reports whether an origin is the page this program serves, and not one that only starts the same way.
func ownPage(origin string) bool {
	u, err := url.Parse(origin)
	return err == nil && (u.Scheme == "wails" || u.Scheme == "http" && u.Hostname() == "wails.localhost")
}
