// Still Connect from end to end: a real server on loopback, real sessions on it, and the connector the app has.
// The server is a program of its own (Still Cloud's still-cloud-connector), so these run only where STILL_SERVER names one.
package main

import (
	"bufio"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/andrei-m-code/still/shared/files"
	"github.com/andrei-m-code/still/shared/invite"
	"github.com/andrei-m-code/still/shared/keys"
	"github.com/andrei-m-code/still/shared/runs"
)

// TestSignInWithAPassword is the way in without an invite: ask the address for its key, then sign in to the
// server that has it.
func TestSignInWithAPassword(t *testing.T) {
	addUser, invited, _, _, r := testServer(t)
	const password = "correct horse battery"
	for _, login := range []string{"ben", "cat"} {
		addUser(login, password)
	}
	addr := r.ln.Addr().String()
	data := t.TempDir()
	out := newOutbox()
	shown := newPage(out)
	c := newConnector(data, out)
	defer c.close()

	found, err := asked(t, c, "", "connect.probe", map[string]any{"addr": " " + addr + " "})
	if err != nil {
		t.Fatal(err)
	}
	if found["pin"] != invited.Pin || found["name"] == "" || found["fingerprint"] != keys.Fingerprint(invited.Pin) {
		t.Fatalf("found: %v", found)
	}
	if _, err := os.Stat(filepath.Join(data, "device.key")); err == nil {
		t.Error("asking who is there made a key")
	}

	signin := func(pin, login, password string) (map[string]any, error) {
		t.Helper()
		return asked(t, c, "", "connect.signin", map[string]any{"addr": addr, "pin": pin, "login": login, "password": password})
	}
	// A server that isn't the one that was shown gets no password.
	if _, err := signin(strings.Repeat("A", 43), "ben", password); err == nil || !strings.Contains(err.Error(), "key") {
		t.Fatalf("another key: %v", err)
	}
	if _, err := signin(invited.Pin, "ben", "not the password"); err == nil || !strings.Contains(err.Error(), "don’t match") {
		t.Fatalf("a wrong password: %v", err)
	}
	c.mu.Lock()
	kept := len(c.links)
	c.mu.Unlock()
	if kept != 0 {
		t.Fatalf("%d servers kept after being refused", kept)
	}

	got, err := signin(invited.Pin, "Ben", password)
	if err != nil {
		t.Fatal(err)
	}
	host := got["host"].(map[string]any)
	up := fmt.Sprintf(`__still.remote("%s","up",`, invited.Pin)
	if host["id"] != invited.Pin || host["person"] == "" || host["device"] == "" {
		t.Fatalf("signed in: %v", got)
	}
	await(t, "the page to hear the server is up", func() bool { return shown.count(up) == 1 })
	if st, err := asked(t, c, invited.Pin, "state.sync", map[string]any{"rev": 0}); err != nil || st["full"] == nil {
		t.Fatalf("state.sync: %v, %v", st, err)
	}

	// Again as the same one changes nothing. As another, the connection becomes theirs.
	again, err := signin(invited.Pin, "ben", password)
	if err != nil || again["host"].(map[string]any)["device"] != host["device"] || shown.count(up) != 1 {
		t.Fatalf("signing in again: %v, %v", again, err)
	}
	other, err := signin(invited.Pin, "cat", password)
	if err != nil || other["host"].(map[string]any)["person"] == host["person"] {
		t.Fatalf("signing in as another: %v, %v", other, err)
	}
	await(t, "the page to hear it is up again", func() bool { return shown.count(up) == 2 })
	if st, err := asked(t, c, invited.Pin, "state.sync", map[string]any{"rev": 0}); err != nil || st["full"] == nil {
		t.Fatalf("state.sync as another: %v, %v", st, err)
	}

	for typed, want := range map[string]string{"box": "box:7455", "box:9": "box:9", "10.0.0.7": "10.0.0.7:7455", "[::1]": "[::1]:7455", "::1": "[::1]:7455"} {
		if got, err := address(typed); err != nil || got != want {
			t.Errorf("address(%q) = %q, %v", typed, got, err)
		}
	}
	for _, typed := range []string{"", "  ", "box/path", "me@box", "a box"} {
		if got, err := address(typed); err == nil {
			t.Errorf("address(%q) = %q", typed, got)
		}
	}
}

// TestConnectProgram is the program the test below runs in its terminal: this test program again, saying back
// every line.
func TestConnectProgram(t *testing.T) {
	if os.Getenv("STILL_TEST_PROGRAM") == "" {
		t.Skip("not asked to be the program")
	}
	fmt.Println("ready")
	for lines := bufio.NewScanner(os.Stdin); lines.Scan(); {
		fmt.Printf("got[%s]\n", lines.Text())
	}
}

// page is what the app's page would have been handed.
type page struct {
	mu   sync.Mutex
	js   []string
	seen map[string]*strings.Builder // what each run's terminal showed
}

func newPage(out *outbox) *page {
	p := &page{seen: map[string]*strings.Builder{}}
	go func() {
		for it := range out.items {
			p.mu.Lock()
			if it.data == nil {
				p.js = append(p.js, it.js)
			} else {
				if p.seen[it.run] == nil {
					p.seen[it.run] = &strings.Builder{}
				}
				p.seen[it.run].Write(it.data)
			}
			p.mu.Unlock()
		}
	}()
	return p
}

// count is how many of the calls start so.
func (p *page) count(prefix string) (n int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, s := range p.js {
		if strings.HasPrefix(s, prefix) {
			n++
		}
	}
	return n
}

func (p *page) output(run string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	if b := p.seen[run]; b != nil {
		return b.String()
	}
	return ""
}

// replayed reports whether any replay of a run's journal handed to the page printed text.
func replayed(p *page, run, text string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, s := range p.js {
		args, ok := strings.CutPrefix(s, "__still.replay(")
		if !ok {
			continue
		}
		var a []any
		if json.Unmarshal([]byte("["+strings.TrimSuffix(args, ")")+"]"), &a) != nil || a[0] != run {
			continue
		}
		records, _ := base64.StdEncoding.DecodeString(a[1].(string))
		var printed strings.Builder
		for len(records) >= 13 { // type, length, time, then as many bytes
			n := int(binary.LittleEndian.Uint32(records[1:]))
			if n > len(records)-13 {
				break
			}
			if records[0] == 'o' {
				printed.Write(records[13 : 13+n])
			}
			records = records[13+n:]
		}
		if strings.Contains(printed.String(), text) {
			return true
		}
	}
	return false
}

func await(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(30 * time.Second); !ok(); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("waited in vain for %s", what)
		}
	}
}

// relay stands between the app and the server, so that a test can cut the connection.
type relay struct {
	ln    net.Listener
	mu    sync.Mutex
	conns []net.Conn
}

func (r *relay) serve(to string) {
	for {
		in, err := r.ln.Accept()
		if err != nil {
			return
		}
		out, err := net.Dial("tcp", to)
		if err != nil {
			in.Close()
			continue
		}
		r.mu.Lock()
		r.conns = append(r.conns, in, out)
		r.mu.Unlock()
		go func() { io.Copy(out, in); out.Close() }()
		go func() { io.Copy(in, out); in.Close() }()
	}
}

func (r *relay) cut() {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, c := range r.conns {
		c.Close()
	}
	r.conns = nil
}

// serverApp is the app's data folder whose sessions the tests' server shows, as a Still's own server does. The
// link is then for the person who runs the server, whose app it is.
var serverApp = "off"

// testServer starts the server program on loopback, with a project and a link that lets one person in.
// addUser gives someone a login there.
func testServer(t *testing.T) (addUser func(login, password string), link invite.Link, project, dir string, r *relay) {
	t.Helper()
	program := os.Getenv("STILL_SERVER")
	if program == "" {
		t.Skip("there is no server to talk to: STILL_SERVER names a still-cloud-connector program")
	}
	worker := os.Getenv("STILL_WORKER")
	if worker == "" {
		name := "../build/still-session"
		if runtime.GOOS == "windows" {
			name = "../build/windows/still-session.exe"
		}
		worker, _ = filepath.Abs(name)
	}
	if st, err := os.Stat(worker); err != nil || st.IsDir() {
		t.Skip("still-session is not built: build it, or set STILL_WORKER")
	}
	temp := ""
	if runtime.GOOS != "windows" {
		temp = "/tmp" // short, for the workers' sockets
	}
	data, err := os.MkdirTemp(temp, "still-")
	if err != nil {
		t.Fatal(err)
	}
	folder, err := os.MkdirTemp(temp, "still-project-")
	if err != nil {
		t.Fatal(err)
	}
	dir = files.Real(folder)
	free := func() net.Listener {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		return ln
	}
	ln := free() // where the server will listen: let go of just before it starts
	listen := ln.Addr().String()
	ln.Close()
	front := free()
	r = &relay{ln: front}
	go r.serve(listen)
	dead := free() // an address where nobody answers, tried first
	dead.Close()

	var said strings.Builder
	env := append(os.Environ(), "STILL_SERVER_DATA="+data) // where the server and its commands find each other
	server := exec.Command(program, "serve", "--listen", listen, "--addr", dead.Addr().String(),
		"--addr", front.Addr().String(), "--worker", worker, "--app", serverApp, "--name", "test")
	server.Env, server.Stdout, server.Stderr = env, &said, &said
	if err := server.Start(); err != nil {
		t.Fatal(err)
	}
	// run asks the running server for something, as its own commands do.
	run := func(stdin string, args ...string) (string, error) {
		c := exec.Command(program, args...)
		c.Env, c.Stdin = env, strings.NewReader(stdin)
		var out, complaint strings.Builder
		c.Stdout, c.Stderr = &out, &complaint
		if err := c.Run(); err != nil {
			return "", fmt.Errorf("still-cloud-connector %s: %v: %s", strings.Join(args, " "), err, complaint.String())
		}
		return strings.TrimSpace(out.String()), nil
	}
	t.Cleanup(func() {
		server.Process.Kill()
		server.Wait()
		if m, err := runs.New(filepath.Join(data, "runs"), worker); err == nil {
			m.KillAll() // nothing a test started outlives it
		}
		front.Close()
		r.cut()
		for i := 0; i < 50; i++ { // Windows holds a program's folder until it is gone
			if os.RemoveAll(data) == nil && os.RemoveAll(folder) == nil {
				break
			}
			time.Sleep(100 * time.Millisecond)
		}
	})
	for end := time.Now().Add(15 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		if _, err = run("", "status"); err == nil {
			break
		}
		if time.Now().After(end) {
			t.Fatalf("the server didn't come up: %v\n%s", err, said.String())
		}
	}
	must := func(stdin string, args ...string) string {
		t.Helper()
		out, err := run(stdin, args...)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	must("", "project", "add", "--name", "Checkout", dir)
	var st struct {
		Projects []struct{ ID string } `json:"projects"`
	}
	if err := json.Unmarshal([]byte(must("", "status", "--json")), &st); err != nil || len(st.Projects) != 1 {
		t.Fatalf("status: %v, %v", st, err)
	}
	words := []string{"invite"}
	if serverApp != "off" {
		words = append(words, "--admin")
	}
	if link, err = invite.Parse(must("", words...)); err != nil {
		t.Fatal(err)
	}
	addUser = func(login, password string) {
		t.Helper()
		must(password+"\n", "user", "add", login)
	}
	return addUser, link, st.Projects[0].ID, dir, r
}

// asked calls the connector as the page does, and returns the answer as the page gets it.
func asked(t *testing.T, c *connector, host, m string, args map[string]any) (map[string]any, error) {
	t.Helper()
	if args == nil {
		args = map[string]any{}
	}
	if host != "" {
		args["host"] = host
	}
	raw, _ := json.Marshal(args)
	res, err := c.call(host, m, raw)
	if err != nil {
		return nil, err
	}
	var got map[string]any
	back, _ := json.Marshal(res)
	_ = json.Unmarshal(back, &got)
	return got, nil
}

func TestConnect(t *testing.T) {
	_, invited, project, _, r := testServer(t)
	pin := invited.Pin
	data := t.TempDir()
	out := newOutbox()
	shown := newPage(out)
	c := newConnector(data, out)
	defer c.close()

	ask := func(c *connector, host, m string, args map[string]any) (map[string]any, error) {
		t.Helper()
		return asked(t, c, host, m, args)
	}
	must := func(c *connector, host, m string, args map[string]any) map[string]any {
		t.Helper()
		got, err := ask(c, host, m, args)
		if err != nil {
			t.Fatalf("%s: %v", m, err)
		}
		return got
	}
	refused := func(c *connector, host, m string, args map[string]any, words string) {
		t.Helper()
		if _, err := ask(c, host, m, args); err == nil || !strings.Contains(err.Error(), words) {
			t.Fatalf("%s: wanted %q, got %v", m, words, err)
		}
	}

	refused(c, "", "connect.join", map[string]any{"link": "https://example.com", "name": "Ann"}, "isn’t an invite link")
	other := invited
	other.Pin = strings.Repeat("A", 43)
	refused(c, "", "connect.join", map[string]any{"link": other.String(), "name": "Ann"}, "different key")
	wrong := invited
	wrong.Secret = strings.Repeat("A", len(invited.Secret))
	if _, err := ask(c, "", "connect.join", map[string]any{"link": wrong.String(), "name": "Ann"}); err == nil {
		t.Fatal("a wrong secret got in")
	}

	// Join, by the second of the invite's addresses.
	joined := must(c, "", "connect.join", map[string]any{"link": invited.String(), "name": "Ann", "email": "ann@example.com"})
	host := joined["host"].(map[string]any)
	device := host["device"].(string)
	if host["id"] != pin || device == "" || host["person"] == "" || joined["project"] != nil {
		t.Fatalf("joined: %v", joined)
	}
	up := fmt.Sprintf(`__still.remote("%s","up",`, pin)
	await(t, "the page to hear the server is up", func() bool { return shown.count(up) == 1 })

	// Requests are forwarded, and answer as the server does.
	if state := must(c, pin, "state.sync", map[string]any{"rev": 0}); state["full"] == nil {
		t.Fatalf("state.sync: %v", state)
	}
	refused(c, pin, "session.update", map[string]any{"id": "nothing-there", "name": "x"}, "gone")
	session := must(c, pin, "session.create", map[string]any{"project": project, "kind": "shell", "name": "one"})["id"].(string)
	self, _ := os.Executable()
	run := must(c, pin, "run.spawn", map[string]any{"session": session, "argv": []string{self, "-test.run=^TestConnectProgram$"},
		"cols": 80, "rows": 24, "extra": map[string]string{"STILL_TEST_PROGRAM": "1"}})["id"].(string)

	// The terminal: attach, type, see it come back, and a new size.
	attach := func(c *connector) {
		t.Helper()
		done := make(chan bool, 1)
		c.attach(pin, run, "", func(ok bool) { done <- ok })
		if !c.has(run) {
			t.Fatal("the run isn't the server's once attach returns")
		}
		select {
		case ok := <-done:
			if !ok {
				t.Fatal("the server didn't open the terminal")
			}
		case <-time.After(20 * time.Second):
			t.Fatal("attach said nothing")
		}
	}
	// What has been shown, whether it came in a replay or live.
	showed := func(p *page, text string) bool {
		if strings.Contains(p.output(run), text) {
			return true
		}
		return replayed(p, run, text)
	}
	attach(c)
	await(t, "the program", func() bool { return showed(shown, "ready") })
	c.send(run, 'r', runs.Size(100, 30))
	c.send(run, 'i', []byte("hello\r"))
	await(t, "the echo", func() bool { return showed(shown, "got[hello]") })
	await(t, "the size", func() bool { return shown.count(fmt.Sprintf(`__still.size("%s",100,30)`, run)) > 0 })

	// The connection is cut: the page hears it, and the server is found again.
	r.cut()
	await(t, "the server to be down", func() bool { return shown.count(fmt.Sprintf(`__still.remote("%s","down",`, pin)) == 1 })
	if c.has(run) || shown.count(fmt.Sprintf(`__still.closed("%s","offline")`, run)) != 1 {
		t.Fatalf("the terminal outlived its connection: %q", shown.js)
	}
	await(t, "the server to be up again", func() bool { return shown.count(up) == 2 })
	replays := shown.count("__still.replay(")
	attach(c)
	await(t, "the replay", func() bool { return shown.count("__still.replay(") > replays })
	c.send(run, 'i', []byte("again\r"))
	await(t, "the echo after reconnecting", func() bool { return showed(shown, "got[again]") })
	c.detachAll()
	if c.has(run) {
		t.Fatal("still attached")
	}
	c.close()

	// Still opens again: the same key, kept in the data folder, signs in.
	if info, err := os.Stat(filepath.Join(data, "device.key")); err != nil || info.Size() != 32 {
		t.Fatalf("device.key: %v %v", info, err)
	}
	out2 := newOutbox()
	shown2 := newPage(out2)
	c2 := newConnector(data, out2)
	defer c2.close()
	opened := must(c2, pin, "connect.open", map[string]any{"addrs": invited.Addrs, "device": device})
	if opened["person"] != host["person"] || opened["device"] != device {
		t.Fatalf("opened: %v", opened)
	}
	attach(c2)
	await(t, "what was typed before", func() bool { return showed(shown2, "got[again]") })
	must(c2, pin, "connect.forget", nil)
	refused(c2, pin, "state.sync", nil, "isn’t connected")
	if c2.has(run) {
		t.Fatal("a forgotten server still has a terminal")
	}

	// A device the server doesn't know is turned away, and the page told.
	refused(c2, pin, "connect.open", map[string]any{"addrs": invited.Addrs, "device": "nobody-at-all"}, "")
	await(t, "the page to hear it was turned away", func() bool {
		return shown2.count(fmt.Sprintf(`__still.remote("%s","denied",`, pin)) == 1
	})
}
