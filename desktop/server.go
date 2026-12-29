// This computer on Still Cloud. The account's other devices, and people it invites, reach what runs here through a
// still-server that Still fetches from Still Cloud, links to the account and runs beside itself for as long as it is
// open. It opens no port: it connects out to Still Cloud, and shows the projects that were chosen for it alone.
// Everything of it is in `server` in the data folder. native/Server.swift is the same for the Mac. On Linux the
// system can run it instead, from the moment the computer starts (boot.go).
package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/andrei-m-code/still/shared/proc"
)

var (
	errServerGet   = errors.New("The program that connects this computer to Still Cloud couldn’t be downloaded.")
	errServerSum   = errors.New("The program that connects this computer to Still Cloud didn’t match its checksum.")
	errServerStart = errors.New("The program that connects this computer to Still Cloud couldn’t start.")
)

type server struct {
	app, dir string     // the app's data folder, and this server's in it
	units    string     // where the system keeps this user's services, or "" where Still sets none up
	work     sync.Mutex // fetching, linking and starting, one after another

	mu    sync.Mutex
	input io.WriteCloser
	proc  *os.Process
	ended chan struct{} // closed when the program that runs has ended
	off   bool          // nothing starts any more: Still is quitting, or the account was left
	fresh bool          // the newest build was looked for since Still opened
	noted *string       // what listed holds, once it was read or written
	was   bool          // the system's service ran when systemd was last asked,
	asked time.Time     // which was then
}

func newServer(data string) *server { return &server{app: data, dir: filepath.Join(data, "server")} }

func (s *server) program(name string) string {
	return filepath.Join(s.dir, "bin", name+exeSuffix())
}

// computer is which of the account's computers this one was linked as, or "".
func (s *server) computer() string { return linkedAs(s.dir) }

// byHand is the same for a still-server that someone installed and linked with the one-line command: it shows this
// app's sessions as well.
func byHand() string {
	home, err := os.UserHomeDir()
	if err != nil || os.Getenv("STILL_DATA_DIR") != "" {
		return ""
	}
	return linkedAs(filepath.Join(home, ".still-server"))
}

// listed holds a mark of the sign-in Still Cloud last listed this computer under, never its token. With it the
// server starts as Still opens, before the page is there to ask Still Cloud again.
func (s *server) listed() string { return filepath.Join(s.dir, "listed") }

func mark(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// note keeps that Still Cloud lists this computer for the sign-in who, or ("") that it no longer does.
func (s *server) note(who string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.noted != nil && *s.noted == who {
		return
	}
	s.noted = &who
	if who == "" {
		os.Remove(s.listed())
	} else {
		os.WriteFile(s.listed(), []byte(who), 0o600)
	}
}

// early starts it as Still opens, when Still Cloud listed this computer under the same sign-in the last time it was
// asked. What it says now is heard a moment later, and stops the server again if this computer is no longer the
// account's.
func (s *server) early(cloud, who string) {
	if was, _ := os.ReadFile(s.listed()); s.computer() == "" || string(was) != who {
		return
	}
	s.mu.Lock()
	s.noted = &who
	s.mu.Unlock()
	s.start(cloud)
}

func linkedAs(dir string) string {
	var c struct{ Computer string }
	if raw, err := os.ReadFile(filepath.Join(dir, "cloud.json")); err == nil {
		_ = json.Unmarshal(raw, &c)
	}
	return c.Computer
}

func (s *server) here() map[string]any {
	return map[string]any{"computer": s.computer(), "hand": byHand(), "on": s.on(), "shared": s.shared()}
}

// held is there while sharing this computer is switched off, which outlasts Still: nobody reaches it, though it
// stays linked.
func (s *server) held() string { return filepath.Join(s.dir, "off") }

func (s *server) shared() bool {
	_, err := os.Stat(s.held())
	return err != nil
}

// share switches sharing off, or on again. What others started here runs on meanwhile, and ends when Still quits.
func (s *server) share(on bool, cloud string) error {
	word := "on\n"
	if on {
		os.Remove(s.held())
	} else if err := os.WriteFile(s.held(), nil, 0o600); err != nil {
		return err
	} else {
		word = "off\n"
	}
	if s.atBoot() { // the system's has no ear for a word: it stops, and isn't started while the file is there
		if on {
			s.start(cloud)
		} else {
			s.stop(false)
		}
		return nil
	}
	s.mu.Lock()
	running := s.running()
	if running {
		io.WriteString(s.input, word)
	}
	s.mu.Unlock()
	if on && !running {
		s.start(cloud)
	}
	return nil
}

func (s *server) on() bool {
	if s.atBoot() {
		return s.active()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.running()
}

func (s *server) running() bool {
	if s.ended == nil {
		return false
	}
	select {
	case <-s.ended:
		return false
	default:
		return true
	}
}

// link links this computer with a link from Still Cloud, and starts.
func (s *server) link(link, name, cloud string) error {
	s.allow()
	os.Remove(s.held())
	s.work.Lock()
	defer s.work.Unlock()
	if err := s.fetch(cloud); err != nil {
		return err
	}
	s.stop(false) // one that is linked to another account
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, s.program("still-server"), "link", link, "--data", s.dir, "--name", name)
	cmd.Env = append(plainEnv(), "STILL_FROM_INSTALLER=1")
	proc.NoWindow(cmd)
	var said bytes.Buffer
	cmd.Stderr = &said
	if err := cmd.Run(); err != nil {
		if why := strings.TrimSpace(strings.TrimPrefix(said.String(), "still-server: ")); why != "" {
			return errors.New(why)
		}
		return errServerStart
	}
	return s.up(cloud)
}

// start starts it, unless it runs. One that ended is started again the next time Still Cloud is asked for the
// computers.
func (s *server) start(cloud string) {
	s.allow()
	s.work.Lock()
	defer s.work.Unlock()
	if err := s.up(cloud); err != nil {
		log.Print("still-server: ", err)
	}
}

func (s *server) up(cloud string) error {
	boot := s.atBoot()
	if !s.shared() || !boot && s.on() {
		return nil
	}
	s.mu.Lock()
	looked := s.fresh
	s.mu.Unlock()
	build := s.build()
	if err := s.fetch(cloud); err != nil {
		return err
	}
	if boot {
		s.mu.Lock()
		off := s.off
		s.mu.Unlock()
		// A newer build takes the place of the one the system runs, looked for once each time Still opens.
		verb := "start"
		if !looked && (s.rewrite() || s.build() != build) {
			verb = "restart"
		} else if s.active() {
			return nil
		}
		if !off && s.service(verb) != nil {
			return errServerStart
		}
		return nil
	}
	cmd := exec.Command(s.program("still-server"), "serve", "--data", s.dir, "--listen", "none", "--with-app", "--app", s.app)
	cmd.Env, cmd.Dir = plainEnv(), s.dir
	proc.NoWindow(cmd)
	in, err := cmd.StdinPipe() // it stops when this closes
	if err != nil {
		return errServerStart
	}
	if out, err := os.OpenFile(filepath.Join(s.dir, "server.log"), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600); err == nil {
		cmd.Stderr = out
		defer out.Close()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.off || !s.shared() {
		in.Close()
		return nil
	}
	if err := cmd.Start(); err != nil {
		in.Close()
		return errServerStart
	}
	ended := make(chan struct{})
	s.input, s.proc, s.ended = in, cmd.Process, ended
	go func() { cmd.Wait(); close(ended) }()
	return nil
}

// stop stops it and waits, and with end ends the sessions others started here, as Still ends its own.
func (s *server) stop(end bool) {
	if s.atBoot() {
		if s.service("stop"); end {
			s.endOwn()
		}
		return
	}
	s.mu.Lock()
	in, p, ended, on := s.input, s.proc, s.ended, s.running()
	s.input, s.proc, s.ended = nil, nil, nil
	s.mu.Unlock()
	if !on {
		return
	}
	if end {
		io.WriteString(in, "end\n")
	}
	in.Close()
	select {
	case <-ended:
	case <-time.After(3500 * time.Millisecond):
		p.Kill()
	}
}

// leave stops it for good, or until link or start: nobody is signed in any more, or the account no longer has this
// computer. Then nothing is shared from startup either.
func (s *server) leave(end bool) {
	s.mu.Lock()
	s.off = true
	s.mu.Unlock()
	if s.atBoot() {
		s.service("stop")
		s.unboot()
		if end {
			s.endOwn()
		}
		return
	}
	s.stop(end)
}

// quit is Still closing: the server beside it goes too, with what others started here. The system's stays, which
// is what it is for.
func (s *server) quit() {
	if !s.atBoot() {
		s.leave(true)
	}
}

// forget forgets the account this computer was linked to. The projects that were chosen stay chosen for the next time.
func (s *server) forget() {
	s.leave(true)
	s.note("")
	os.Remove(filepath.Join(s.dir, "cloud.json"))
}

func (s *server) allow() {
	s.mu.Lock()
	s.off = false
	s.mu.Unlock()
}

// plainEnv is this app's own environment, without what is meant for a session or a test.
func plainEnv() (env []string) {
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, "STILL_") {
			env = append(env, kv)
		}
	}
	return env
}

// ------------------------------------------------------------ the program

// build is the checksum of the build that is here.
func (s *server) build() string {
	sum, _ := os.ReadFile(filepath.Join(s.dir, "bin", "sum"))
	return string(sum)
}

// fetch brings the newest build here, looked for once each time Still opens. Without Still Cloud's answer the one
// that is here will do, and isn't kept waiting for it: at login the network comes a moment after the apps.
func (s *server) fetch(cloud string) error {
	names := []string{"still-worker", "still-server"}
	_, err := os.Stat(s.program(names[1]))
	have := err == nil
	s.mu.Lock()
	fresh := s.fresh
	s.mu.Unlock()
	if have && fresh {
		return nil
	}
	done := func() error {
		s.mu.Lock()
		s.fresh = true
		s.mu.Unlock()
		return nil
	}
	without := func(err error) error {
		if have {
			return nil
		}
		return err
	}
	kind := runtime.GOOS + "-" + runtime.GOARCH + `\.tar\.gz`
	switch runtime.GOOS {
	case "windows":
		kind = `windows-x64\.zip`
	case "darwin":
		kind = `darwin-universal\.tar\.gz`
	}
	within := 20 * time.Second
	if have {
		within = 4 * time.Second
	}
	list, err := get(cloud+"/download/SHA256SUMS", within)
	row := regexp.MustCompile(`(?m)^([0-9a-f]{64})  (still-server-[0-9A-Za-z._+-]+-` + kind + `)\r?$`).FindSubmatch(list)
	if err != nil || row == nil {
		return without(errServerGet)
	}
	sum, mark := string(row[1]), filepath.Join(s.dir, "bin", "sum")
	if have && s.build() == sum {
		return done()
	}
	archive, err := get(cloud+"/download/"+string(row[2]), 5*time.Minute)
	if err != nil {
		return without(errServerGet)
	}
	if is := sha256.Sum256(archive); hex.EncodeToString(is[:]) != sum {
		return errServerSum
	}
	if err := os.MkdirAll(filepath.Join(s.dir, "bin"), 0o700); err != nil {
		return err
	}
	fetched := filepath.Join(s.dir, "new")
	os.RemoveAll(fetched)
	defer os.RemoveAll(fetched)
	if err := os.Mkdir(fetched, 0o700); err != nil {
		return err
	}
	if unpack(archive, fetched) != nil {
		return errServerGet
	}
	for _, name := range names {
		to := s.program(name)
		from := filepath.Join(fetched, filepath.Base(to))
		if _, err := os.Stat(from); err != nil {
			return errServerGet
		}
		// A program that runs can't be written over on Windows, only moved aside. A session's worker carries on there.
		if old, _ := filepath.Glob(to + ".*.old"); runtime.GOOS == "windows" {
			for _, f := range old {
				os.Remove(f)
			}
			if os.Remove(to) != nil {
				os.Rename(to, to+"."+time.Now().Format("20060102150405.000")+".old")
			}
		}
		if err := os.Rename(from, to); err != nil {
			return err
		}
	}
	if err := os.WriteFile(mark, []byte(sum), 0o600); err != nil {
		return err
	}
	return done()
}
