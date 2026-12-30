package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// A stand-in for still-cloud-connector: it links as a computer named after the link, and while it serves notes what its input
// says before that closes.
const standIn = `#!/bin/sh
case $1 in
  link) case $2 in *bad) echo "still-cloud-connector: That code has been used." >&2; exit 1 ;; esac
    echo "{\"computer\":\"${2##*/}\"}" > "$4/cloud.json" ;;
  serve) echo "$@" > "$3/args"; cat > "$3/said"; echo gone >> "$3/said" ;;
esac
`

// This computer is linked from the app: the program is fetched, checked, run, and goes when the app does.
// A computer linked with the one-line command is known by either name of its data folder.
func TestLinkedByHand(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("STILL_DATA_DIR", "")
	for _, c := range []struct{ folder, id string }{{"", ""}, {".still-server", "before"}, {".still-cloud-connector", "moved"}} {
		if c.folder != "" {
			os.Mkdir(filepath.Join(home, c.folder), 0o700)
			os.WriteFile(filepath.Join(home, c.folder, "cloud.json"), []byte(`{"computer":"`+c.id+`"}`), 0o600)
		}
		if got := byHand(); got != c.id {
			t.Errorf("with %q: %q", c.folder, got)
		}
	}
}

func TestLinkThisComputer(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the stand-in is a shell script")
	}
	pack := func(program string, more ...string) []byte {
		var out bytes.Buffer
		gz := gzip.NewWriter(&out)
		tw := tar.NewWriter(gz)
		files := map[string]string{"still-cloud-connector": program, "still-session": "#!/bin/sh\n"}
		for _, name := range more {
			files[name] = "no"
		}
		for name, body := range files {
			tw.WriteHeader(&tar.Header{Name: name, Mode: 0o755, Size: int64(len(body)), Typeflag: tar.TypeReg})
			tw.Write([]byte(body))
		}
		tw.Close()
		gz.Close()
		return out.Bytes()
	}
	archive, fetched, broken := pack(standIn, "../../escaped"), 0, true
	kind := runtime.GOOS + "-" + runtime.GOARCH
	if runtime.GOOS == "darwin" {
		kind = "darwin-universal"
	}
	name := "still-cloud-connector-1.2-" + kind + ".tar.gz"
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/download/SHA256SUMS":
			sum := sha256.Sum256(archive)
			fmt.Fprintf(w, "%s  still-cloud-connector-1.2-plan9-mips.tar.gz\n%s  %s\n", strings.Repeat("0", 64), hex.EncodeToString(sum[:]), name)
		case "/download/" + name:
			fetched++
			if broken {
				w.Write([]byte("something else"))
				return
			}
			w.Write(archive)
		default:
			http.NotFound(w, r)
		}
	}))
	defer web.Close()
	data := t.TempDir()
	s := newServer(data)
	defer s.leave(false)
	read := func(name string) string {
		raw, _ := os.ReadFile(filepath.Join(data, "server", name))
		return string(raw)
	}
	soon := func(what string, ok func() bool) {
		t.Helper()
		for i := 0; !ok(); i++ {
			if i == 250 {
				t.Fatalf("it never happened: %s", what)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}

	if err := s.link(web.URL+"/link/one", "PC", web.URL); err != errServerSum {
		t.Fatalf("a download that isn't what was promised: %v", err)
	}
	if _, err := os.Stat(s.program("still-cloud-connector")); err == nil || s.computer() != "" {
		t.Fatal("it was kept, or run")
	}
	broken = false
	if err := s.link(web.URL+"/link/one", "PC", web.URL); err != errServerGet {
		t.Errorf("an archive with a file that belongs elsewhere: %v", err)
	}
	archive = pack(standIn)
	if err := s.link(web.URL+"/link/bad", "PC", web.URL); err == nil || err.Error() != "That code has been used." || s.on() {
		t.Errorf("a link that is refused: %v", err)
	}
	if err := s.link(web.URL+"/link/one", "PC", web.URL); err != nil || s.computer() != "one" || !s.on() {
		t.Fatalf("linking: %v, as %q, on %v", err, s.computer(), s.on())
	}
	if escaped, _ := filepath.Glob(filepath.Join(data, "escaped*")); fetched != 3 || len(escaped) > 0 {
		t.Errorf("fetched %d times, and out of its folder: %v", fetched, escaped)
	}
	soon("it serves", func() bool { return read("args") != "" })
	if got := read("args"); !strings.Contains(got, "--listen none --with-app --app "+data) {
		t.Errorf("it was started with %s", got)
	}
	s.start(web.URL) // it runs already

	// Sharing is switched off and on while it runs, and stays off for the next time.
	s.share(false, web.URL)
	if s.here()["shared"] != false || !s.on() {
		t.Error("switched off, it is shared or it stopped")
	}
	s.share(true, web.URL)

	// Still quits: the sessions end with it, and nothing starts it again until somebody asks.
	s.leave(true)
	if got := read("said"); got != "off\non\nend\ngone\n" || s.on() {
		t.Errorf("on leaving it heard %q, on %v", got, s.on())
	}
	s.share(false, web.URL)
	if off := newServer(data); off.shared() {
		t.Error("it forgot that it was switched off")
	} else if off.start(web.URL); off.on() {
		t.Error("it started though sharing is off")
	} else if off.share(true, web.URL); !off.on() {
		t.Error("switched on, it doesn't start")
	} else {
		off.leave(false)
	}
	s.leave(true)
	if err := s.up(web.URL); err != nil || s.on() {
		t.Errorf("it started after Still had left: %v", err)
	}

	// The next time Still opens, a newer build is taken, and without Still Cloud the one that is there will do.
	archive = pack(standIn + "# newer\n")
	next := newServer(data)
	next.start(web.URL)
	if raw, _ := os.ReadFile(next.program("still-cloud-connector")); !next.on() || !strings.HasSuffix(string(raw), "# newer\n") {
		t.Error("the newer build wasn't taken")
	}
	next.leave(false)
	if got := read("said"); got != "gone\n" {
		t.Errorf("a stop that ends nothing said %q", got)
	}

	// As Still opens it starts by itself, for the sign-in Still Cloud listed this computer under and for no other.
	next.note("me")
	early := newServer(data)
	if early.early(web.URL, "someone else"); early.on() {
		t.Error("it started for another sign-in")
	}
	if early.early(web.URL, "me"); !early.on() {
		t.Error("it didn't start for the sign-in it is listed under")
	}
	early.leave(false)
	web.Close()
	last := newServer(data)
	if last.start(web.URL); !last.on() {
		t.Error("it doesn't start without Still Cloud's list")
	}
	last.forget()
	if last.on() || last.computer() != "" || read("listed") != "" {
		t.Error("it is linked still")
	}
}
