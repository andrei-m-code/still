package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
)

func TestNewerRelease(t *testing.T) {
	hash := strings.Repeat("a", 64)
	sums := hash + "  Still-0.0.10.zip\n" + hash + "  Still-0.0.10-linux-amd64.tar.gz\n"
	file := regexp.MustCompile(`^([0-9a-f]{64})  (Still-([0-9.]+)-linux-amd64\.tar\.gz)$`)
	for than, want := range map[string]bool{"0.0.9": true, "0.0.10": false, "0.1.0": false, "0.0": true} {
		r, err := newerIn(sums, file, than)
		if err != nil || (r != nil) != want {
			t.Errorf("newer than %s: %v, %v", than, r, err)
		}
	}
	if _, err := newerIn(hash+"  Still-0.0.10.zip\n", file, "0.0.1"); err != errNoApp {
		t.Errorf("a release with no app for this computer: %v", err)
	}
}

func zipped(t *testing.T, files map[string]string) []byte {
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	for name, text := range files {
		w, err := z.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		w.Write([]byte(text))
	}
	z.Close()
	return b.Bytes()
}

func TestUnpackAndReplace(t *testing.T) {
	to := t.TempDir()
	from := filepath.Join(to, ".update")
	os.Mkdir(from, 0o755)
	os.WriteFile(filepath.Join(to, "still"), []byte("old"), 0o755)
	os.WriteFile(filepath.Join(to, "still.1.old"), nil, 0o755)
	if err := unpack(zipped(t, map[string]string{"still": "new", "still.png": "icon"}), from); err != nil {
		t.Fatal(err)
	}
	if err := replace(from, to); err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]string{"still": "new", "still.png": "icon"} {
		if got, _ := os.ReadFile(filepath.Join(to, name)); string(got) != want {
			t.Errorf("%s is %q", name, got)
		}
	}
	if old, _ := filepath.Glob(filepath.Join(to, "*.old")); old != nil {
		t.Errorf("left behind: %v", old)
	}
}

// A file that can't take its place leaves everything as it was.
func TestReplaceAllOrNothing(t *testing.T) {
	to := t.TempDir()
	from := filepath.Join(to, ".update")
	os.Mkdir(from, 0o755)
	os.WriteFile(filepath.Join(to, "a"), []byte("old"), 0o644)
	os.WriteFile(filepath.Join(from, "a"), []byte("new"), 0o644)
	os.Chmod(from, 0o555) // nothing can be moved out of it
	defer os.Chmod(from, 0o755)
	if os.Getuid() <= 0 {
		t.Skip("permissions don't hold here")
	}
	if err := replace(from, to); err == nil {
		t.Fatal("it should have failed")
	}
	if got, _ := os.ReadFile(filepath.Join(to, "a")); string(got) != "old" {
		t.Errorf("a is %q", got)
	}
}

func TestUnpackRefusesPaths(t *testing.T) {
	for _, name := range []string{"../still", "a/still", `a\still`, "C:still", ".update"} {
		if unpack(zipped(t, map[string]string{name: "x"}), t.TempDir()) == nil {
			t.Errorf("%q was unpacked", name)
		}
	}
}

// Both apps carry the same key.
func TestReleaseKey(t *testing.T) {
	mac, err := os.ReadFile("../native/Update.swift")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(mac), `"`+releaseKey+`"`) {
		t.Error("native/Update.swift has another key")
	}
	raw, _ := base64.StdEncoding.DecodeString(releaseKey)
	if _, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), raw); err != nil {
		t.Error(err)
	}
}

// The whole way from a release to a folder of checked files, beside the program that runs: this test.
func TestFetchUpdate(t *testing.T) {
	worker := "still-session" + exeSuffix()
	files := map[string]string{appFile(): "app", worker: "worker"}
	name, data := "Still-99.0.0-windows-x64.zip", zipped(t, files)
	if runtime.GOOS != "windows" {
		var b bytes.Buffer
		g := gzip.NewWriter(&b)
		w := tar.NewWriter(g)
		for n, text := range files {
			w.WriteHeader(&tar.Header{Name: n, Mode: 0o755, Size: int64(len(text))})
			w.Write([]byte(text))
		}
		w.Close()
		g.Close()
		name, data = "Still-99.0.0-linux-"+runtime.GOARCH+".tar.gz", b.Bytes()
	}
	sums := fmt.Sprintf("%x  %s\n", sha256.Sum256(data), name)
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	public, _ := key.PublicKey.Bytes()
	t.Setenv("STILL_RELEASES_KEY", base64.StdEncoding.EncodeToString(public))
	signer := key
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/SHA256SUMS":
			w.Write([]byte(sums))
		case "/SHA256SUMS.sig":
			sum := sha256.Sum256([]byte(sums))
			b, _ := ecdsa.SignASN1(rand.Reader, signer, sum[:])
			w.Write(b)
		case "/" + name:
			w.Write(data)
		default:
			http.NotFound(w, r)
		}
	}))
	defer s.Close()
	t.Setenv("STILL_RELEASES", s.URL)

	h := &host{hidden: true}
	if v, err := h.prepare(); err != nil || v != "99.0.0" {
		t.Fatal(v, err)
	}
	first := h.update.Load()
	dir := first.dir
	defer os.RemoveAll(dir)
	if _, err := h.prepare(); err != nil || h.update.Load() != first {
		t.Errorf("what is here already was fetched again: %v", err)
	}
	for n, want := range files {
		if got, _ := os.ReadFile(filepath.Join(dir, n)); string(got) != want {
			t.Errorf("%s is %q", n, got)
		}
	}

	h.update.Store(nil)
	sums = strings.Repeat("0", 64) + "  " + name + "\n"
	if _, err := h.prepare(); err == nil || h.update.Load() != nil {
		t.Error("a download with another checksum was taken")
	}
	if _, err := os.Stat(dir); err == nil {
		t.Error("a refused download was left behind")
	}
	if _, err := (&host{}).newer(); err != errSignature {
		t.Errorf("a copy that isn't a test took a test's key: %v", err)
	}
	signer, _ = ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if _, err := h.prepare(); err != errSignature {
		t.Errorf("signed by someone else: %v", err)
	}
	s.Close()
	if _, err := h.prepare(); err != errNoReach {
		t.Errorf("with nothing there: %v", err)
	}
	t.Setenv("STILL_RELEASES", "")
	if r, err := h.newer(); r != nil || err != nil {
		t.Errorf("a hidden copy looked for a release: %v, %v", r, err)
	}
}
