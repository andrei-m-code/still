// New versions of Still, as native/Update.swift has them on the Mac: a release's SHA256SUMS names its files and says
// what each must hash to, and counts only with a signature by the key releases are made with. The new files are fetched and checked while Still runs, into a folder beside its own, and
// take their place whenever it closes, once its sessions have ended.
package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

// releaseKey is the public half of the key SHA256SUMS is signed with: see native/Update.swift, which has the same.
const releaseKey = "BA7bwqAJPuKhIzjprtGMJ68kRI8Z8o6phGnBK7gDLUwsrWJBiQwNDSFJpUb0vrJFlAUNPKlyv8gz3sw5eK8WDik="

type release struct{ version, file, hash string }

// ready is a new version that is here and checked, in dir. reopen: Still is quitting for it, and opens again.
type ready struct {
	version, dir string
	reopen       atomic.Bool
}

var (
	errNoReach   = errors.New("Still’s downloads can’t be reached.")
	errNoPlace   = errors.New("Still can’t replace itself where it is.")
	errDamaged   = errors.New("The download is damaged.")
	errNotNewer  = errors.New("There is no newer version of Still.")
	errNoApp     = errors.New("The latest release has no app for this computer.")
	errSignature = errors.New("The latest release isn’t signed by Still.")
	errLibraries = errors.New("The new version needs something that isn’t on this computer yet.")
)

// releaseFile is what this computer's app is called in a release.
func releaseFile() *regexp.Regexp {
	end := `-windows-x64\.zip`
	if runtime.GOOS != "windows" {
		end = `-linux-` + runtime.GOARCH + `\.tar\.gz`
	}
	return regexp.MustCompile(`^([0-9a-f]{64})  (Still-([0-9.]+)` + end + `)$`)
}

// newer is the latest release if it is newer than this app, else nil.
func (h *host) newer() (*release, error) {
	// A test copy that replaced itself would replace what was built to be tested.
	if h.hidden && os.Getenv("STILL_RELEASES") == "" {
		return nil, nil
	}
	sums, err := download("SHA256SUMS")
	if err != nil {
		return nil, err
	}
	signature, err := download("SHA256SUMS.sig")
	if err != nil {
		return nil, err
	}
	key := releaseKey
	if other := os.Getenv("STILL_RELEASES_KEY"); h.hidden && other != "" { // for a test's made-up release
		key = other
	}
	if !signed(sums, signature, key) {
		return nil, errSignature
	}
	return newerIn(string(sums), releaseFile(), version)
}

func signed(sums, signature []byte, key string) bool {
	raw, err := base64.StdEncoding.DecodeString(key)
	if err != nil {
		return false
	}
	public, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), raw)
	if err != nil {
		return false
	}
	sum := sha256.Sum256(sums)
	return ecdsa.VerifyASN1(public, sum[:], signature)
}

func newerIn(sums string, file *regexp.Regexp, than string) (*release, error) {
	for line := range strings.Lines(sums) {
		if m := file.FindStringSubmatch(strings.TrimSpace(line)); m != nil {
			if !later(m[3], than) {
				return nil, nil
			}
			return &release{m[3], m[2], m[1]}, nil
		}
	}
	return nil, errNoApp
}

func later(a, b string) bool {
	x, y := strings.Split(a, "."), strings.Split(b, ".")
	for i := range max(len(x), len(y)) {
		var n, m int
		if i < len(x) {
			n, _ = strconv.Atoi(x[i])
		}
		if i < len(y) {
			m, _ = strconv.Atoi(y[i])
		}
		if n != m {
			return n > m
		}
	}
	return false
}

func download(file string) ([]byte, error) {
	from := os.Getenv("STILL_RELEASES") // for tests, as in scripts/install.sh
	if from == "" {
		from = "https://github.com/andrei-m-code/still/releases/latest/download"
	}
	data, err := get(from+"/"+file, 10*time.Minute)
	if err != nil {
		return nil, errNoReach
	}
	return data, nil
}

func get(url string, within time.Duration) ([]byte, error) {
	r, err := (&http.Client{Timeout: within}).Get(url)
	if err != nil {
		return nil, err
	}
	defer r.Body.Close()
	if r.StatusCode != http.StatusOK {
		return nil, errors.New(r.Status)
	}
	return io.ReadAll(r.Body)
}

// home is the folder the app's own files are in.
func home() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	return filepath.Dir(exe)
}

// prepare has the newest version here, checked, in a folder inside the app's own, and says which that is. One that
// is here already stays when it is still the newest.
func (h *host) prepare() (string, error) {
	h.fetching.Lock()
	defer h.fetching.Unlock()
	r, err := h.newer()
	if err != nil {
		return "", err
	}
	if r == nil {
		return "", errNotNewer
	}
	if u := h.update.Load(); u != nil && u.version == r.version {
		return u.version, nil
	}
	if u := h.update.Swap(nil); u != nil {
		os.RemoveAll(u.dir)
	}
	dir := filepath.Join(home(), ".update")
	os.RemoveAll(dir)
	if err := os.Mkdir(dir, 0o755); err != nil {
		return "", errNoPlace
	}
	err = func() error {
		data, err := download(r.file)
		if err != nil {
			return err
		}
		if sum := sha256.Sum256(data); hex.EncodeToString(sum[:]) != r.hash {
			return errors.New("The download doesn’t match its checksum.")
		}
		if err := unpack(data, dir); err != nil {
			return errDamaged
		}
		for _, name := range []string{appFile(), "still-session" + exeSuffix()} {
			if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
				return errDamaged
			}
		}
		if runtime.GOOS == "linux" { // a version that needs a library this system lacks would never open
			out, _ := exec.Command("ldd", filepath.Join(dir, appFile())).CombinedOutput()
			if bytes.Contains(out, []byte("not found")) {
				return errLibraries
			}
		}
		return nil
	}()
	if err != nil {
		os.RemoveAll(dir)
		return "", err
	}
	h.update.Store(&ready{version: r.version, dir: dir})
	return r.version, nil
}

func appFile() string {
	if runtime.GOOS == "windows" {
		return "Still.exe"
	}
	return "still"
}

// unpack writes an archive's files into dir. A release's are all at its top: anything else is refused.
func unpack(data []byte, dir string) error {
	put := func(name string, from io.Reader) error {
		if name != filepath.Base(name) || strings.ContainsAny(name, `/\:`) || strings.HasPrefix(name, ".") {
			return fmt.Errorf("unexpected file %q", name)
		}
		f, err := os.OpenFile(filepath.Join(dir, name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o755)
		if err != nil {
			return err
		}
		_, err = io.Copy(f, from)
		return errors.Join(err, f.Close())
	}
	if bytes.HasPrefix(data, []byte("PK")) {
		z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
		if err != nil {
			return err
		}
		for _, f := range z.File {
			r, err := f.Open()
			if err != nil {
				return err
			}
			err = put(f.Name, r)
			r.Close()
			if err != nil {
				return err
			}
		}
		return nil
	}
	g, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return err
	}
	t := tar.NewReader(g)
	for {
		h, err := t.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		if err := put(h.Name, t); err != nil {
			return err
		}
	}
}

// quitInto quits for the new version and has it open again. Whoever is asked about a working agent may say no: then
// it goes in when Still next closes. unasked: Still does so by itself, with nobody there to answer.
func (h *host) quitInto(unasked bool) {
	u := h.update.Load()
	if u == nil {
		return
	}
	u.reopen.Store(true)
	if unasked {
		h.leave()
		return
	}
	h.quit()
	if !desk.left.Load() {
		u.reopen.Store(false)
	}
}

// install is the last thing Still does: it puts a new version's files in place, if one is here, and opens the app
// again when it closed for that.
func (h *host) install() {
	u := h.update.Swap(nil)
	if u == nil {
		return
	}
	to := filepath.Dir(u.dir)
	if err := replace(u.dir, to); err != nil {
		log.Println("Still couldn’t be replaced:", err)
	}
	os.RemoveAll(u.dir)
	if h.hidden || !u.reopen.Load() { // a test copy would come back on the screen
		return
	}
	if err := exec.Command(filepath.Join(to, appFile())).Start(); err != nil {
		log.Println(err)
	}
}

// replace moves the files of one folder over those of another: all of them, or none. A program that runs can't be
// written over on Windows, only moved aside, and is deleted by the next update (or by scripts/install.ps1).
func replace(from, to string) error {
	files, err := os.ReadDir(from)
	if err != nil {
		return err
	}
	type move struct{ at, aside string }
	var done []move
	back := func() {
		for _, m := range done {
			os.Remove(m.at)
			os.Rename(m.aside, m.at)
		}
	}
	for _, f := range files {
		at := filepath.Join(to, f.Name())
		if older, _ := filepath.Glob(at + ".*.old"); older != nil {
			for _, o := range older {
				os.Remove(o)
			}
		}
		m := move{at, fmt.Sprintf("%s.%d.old", at, time.Now().UnixNano())}
		if err := os.Rename(at, m.aside); err != nil && !os.IsNotExist(err) {
			back()
			return err
		}
		done = append(done, m)
		if err := os.Rename(filepath.Join(from, f.Name()), at); err != nil {
			back()
			return err
		}
	}
	for _, m := range done {
		os.Remove(m.aside)
	}
	return nil
}
