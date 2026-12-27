package main

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestFrameKept(t *testing.T) {
	path := filepath.Join(t.TempDir(), "window.json")
	want := frame{X: -1200, Y: 40, Width: 900, Height: 600, PX: -750, PY: 54, Maximised: true, QuitUnasked: true}
	writeFrame(path, want)
	writeFrame(path, want) // over the first
	if got := readFrame(path); got != want {
		t.Fatalf("got %+v", got)
	}
	os.WriteFile(path, []byte(`{"X":5,"Width":`), 0o600)
	if got := readFrame(path); got != (frame{}) {
		t.Fatalf("a broken file gave %+v", got)
	}
}

func TestFramePlaced(t *testing.T) {
	options := func() application.WebviewWindowOptions {
		return application.WebviewWindowOptions{Width: 1320, Height: 840, MinWidth: 760, MinHeight: 460}
	}
	f := frame{X: 10, Y: 20, Width: 900, Height: 600, PX: 460, PY: 34, Maximised: true}
	o := options()
	if !f.place(&o, func(x, y int) bool { return x == 460 && y == 34 }) || o.X != 10 || o.Y != 20 ||
		o.Width != 900 || o.Height != 600 || o.InitialPosition != application.WindowXY {
		t.Fatalf("on screen: %+v", o)
	}
	o = options() // its screen is gone: the size comes back, the place doesn't
	f.place(&o, func(int, int) bool { return false })
	if o.Width != 900 || o.X != 0 || o.InitialPosition == application.WindowXY {
		t.Fatalf("off screen: %+v", o)
	}
	o = options() // nothing remembered
	if (frame{}).place(&o, func(int, int) bool { return true }) || o.Width != 1320 || o.InitialPosition == application.WindowXY {
		t.Fatalf("first run: %+v", o)
	}
}

func TestHiddenCopyKeepsAndSaysNothing(t *testing.T) {
	h := &host{data: t.TempDir(), hidden: true}
	h.keep(func(f *frame) { f.Width = 900 })
	h.windowClosed()
	if _, err := os.Stat(h.frameFile()); err == nil {
		t.Fatal("a hidden copy saved its window")
	}
	desk.busy.Store(3)
	defer desk.busy.Store(0)
	if !h.closesQuietly() || h.mayNotify() || (&host{custom: true}).mayNotify() {
		t.Fatal("a hidden or development copy would show something")
	}
}

func TestDarkTitle(t *testing.T) {
	for theme, want := range map[string][2]bool{ // on a light system, on a dark one
		"dark": {true, true}, "light": {false, false}, "paper": {false, false}, "system": {false, true},
	} {
		if darkTitle(theme, false) != want[0] || darkTitle(theme, true) != want[1] {
			t.Error(theme)
		}
	}
}

func TestBadgeImage(t *testing.T) {
	for _, size := range []int{16, 20, 24, 32} {
		for _, n := range []int{1, 8, 12} {
			img := badgeImage(n, size)
			white := 0
			for y := range size {
				for x := range size {
					if c := img.NRGBAAt(x, y); c.G == 255 {
						white++
					}
				}
			}
			if img.Bounds().Dx() != size || white < 5 || img.NRGBAAt(size/2, 0).A == 0 {
				t.Errorf("%d at %d: %d white", n, size, white)
			}
			if out := os.Getenv("STILL_BADGE_DIR"); out != "" {
				os.WriteFile(filepath.Join(out, fmt.Sprintf("badge-%d-%d.png", n, size)), badgePNG(n, size), 0o600)
			}
		}
	}
}

// Every command a menu sends is one the page knows.
func TestMenuCommandsExist(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "ui", "src", "commands.ts"))
	if err != nil {
		t.Skip(err)
	}
	for _, name := range []string{"settings", "openFolder", "joinShared", "quickOpen", "palette",
		"findSession", "modeSessions", "modeFiles", "modeChanges", "toggleSidebar"} {
		if !regexp.MustCompile(`case '` + name + `'`).Match(src) {
			t.Error("runCommand has no", name)
		}
	}
}
