// Still Connect: the connections to the servers a team shares projects on, as native/Connect.swift makes them.
// One link for each server, known by the pin of its key, and on it one channel for each open terminal.
package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/andrei-m-code/still/shared/client"
	"github.com/andrei-m-code/still/shared/invite"
	"github.com/andrei-m-code/still/shared/keys"
	"github.com/andrei-m-code/still/shared/wire"
	"github.com/andrei-m-code/still/shared/ws"
)

const (
	speaks      = 1      // the newest protocol this app knows
	defaultPort = "7455" // a server's, when an address names none
	tooNew      = "This server is newer than your Still. Update Still to connect to it."
	replayTail  = 256 << 10 // as much of a full-screen program's replay as a local run's
	dialWithin  = 10 * time.Second
	writeWithin = 30 * time.Second
	pingEvery   = 8 * time.Second
	deadAfter   = 25 * time.Second // nothing at all for this long, not even the answer to a ping
)

var errNoLink = errors.New("This computer isn’t connected to that server.")

type connector struct {
	data string // the data folder, where this computer's key is kept
	out  *outbox

	mu     sync.Mutex // guards the maps and every link. Never held while the page is handed something
	links  map[string]*link
	byRun  map[string]*link // whose terminal a run is
	closed bool             // Still is quitting: the page hears nothing more

	keyMu sync.Mutex
	key   *keys.Device

	server    *server                 // this computer as one of the account's
	browse    func(page string) error // opens a page in the browser
	callOff   context.CancelFunc      // ends the wait for the browser's answer (cloudMu)
	cloudMu   sync.Mutex
	cloud     *cloudAt // the sign-in to Still Cloud, once cloud.json has been read
	cloudRead bool
}

// link is one server this computer has joined, connected or not, or one computer of its Still Cloud account.
type link struct {
	c       *connector
	pin     string   // what the page calls it: the server's pin, or the computer's id at Still Cloud
	through *cloudAt // Still Cloud, for a computer that is reached through it. Set when the link is made
	key     string   // the server's own pin: the one an invite named, or the one a computer's server showed
	addrs   []string
	next    int    // the address being tried
	device  string // this computer as the server knows it. Empty until it has joined
	person  string

	hello    client.Hello
	lastWord string  // why the server ended things
	sock     *socket // the connection, or nil
	greeted  bool    // the server has said hello
	up       bool    // and has let this computer in
	signing  bool
	wanted   bool // connect again when the connection goes
	dropped  bool // forgotten, or Still is quitting
	failures int
	retry    *time.Timer

	onGreeted, onUp []chan error

	ids      uint64
	pending  map[uint64]func(json.RawMessage, error) // called on the goroutine that reads, or with why it ended
	channels map[uint32]string                       // channel → run
	runs     map[string]uint32                       // run → channel
	last     uint32
}

// socket is one connection. What is written waits in a queue, so that typing never waits for the network.
type socket struct {
	stop  context.CancelFunc // ends a dial
	ws    *ws.Conn           // set once dialed
	mu    sync.Mutex
	queue [][]byte
	wake  chan struct{}
	done  chan struct{}
}

func newConnector(data string, out *outbox) *connector {
	return &connector{data: data, out: out, links: map[string]*link{}, byRun: map[string]*link{}, server: newServer(data)}
}

// call answers connect.join, connect.probe, connect.signin, connect.open, connect.forget and Still Cloud's
// cloud.signin, cloud.browser, cloud.calloff, cloud.offer, cloud.here, cloud.computers, cloud.changes, cloud.link, cloud.unlink, cloud.share, cloud.people and cloud.signout, and any request that names a server (hostID), with the shape the same request has on this computer. It may take as long as
// the server does.
func (c *connector) call(hostID, m string, raw json.RawMessage) (any, error) {
	switch m {
	case "connect.join":
		return c.join(raw)
	case "connect.probe":
		return c.probe(raw)
	case "connect.signin":
		return c.signin(raw)
	case "connect.open":
		if arg[struct{ Cloud bool }](raw).Cloud {
			return c.openComputer(hostID)
		}
		return c.open(hostID, raw)
	case "cloud.signin":
		return c.cloudSignIn(raw)
	case "cloud.browser":
		return c.cloudBrowser(raw)
	case "cloud.calloff":
		c.waitFor(nil)
		return true, nil
	case "cloud.offer":
		return c.cloudOffer(raw)
	case "cloud.here":
		return c.cloudHere(raw, os.Getenv("STILL_HIDDEN") == "1")
	case "cloud.computers":
		return c.cloudComputers()
	case "cloud.changes":
		return c.cloudChanges(arg[struct{ Since string }](raw).Since)
	case "cloud.signout":
		return c.cloudSignOut()
	case "cloud.link":
		return c.cloudLink()
	case "cloud.unlink", "cloud.contacts":
		var a struct{ ID, Email string }
		if err := json.Unmarshal(raw, &a); err != nil {
			return nil, errors.New("Bad request")
		}
		if m == "cloud.contacts" {
			return c.cloudContacts(a.Email)
		}
		return c.cloudUnlink(a.ID)
	case "cloud.share", "cloud.people":
		var a struct {
			Act, ID, Email, Name string
			On                   bool
		}
		if err := json.Unmarshal(raw, &a); err != nil {
			return nil, errors.New("Bad request")
		}
		if m == "cloud.share" {
			return c.cloudShare(a.On)
		}
		return c.cloudPeople(a.Act, a.ID, a.Email, a.Name, a.On)
	case "connect.forget":
		c.forget(hostID)
		return true, nil
	}
	c.mu.Lock()
	l := c.links[hostID]
	c.mu.Unlock()
	if l == nil {
		return nil, errNoLink
	}
	var args map[string]json.RawMessage
	if json.Unmarshal(raw, &args) != nil {
		return nil, errors.New("Bad request")
	}
	delete(args, "host")
	res, err := l.ask(m, args, false, nil)
	if err != nil {
		return nil, err
	}
	return res, nil
}

// join takes an invite link to its server and keeps the server it gets in to.
func (c *connector) join(raw json.RawMessage) (any, error) {
	var a struct{ Link, Name, Email string }
	_ = json.Unmarshal(raw, &a)
	inv, err := invite.Parse(a.Link)
	if err != nil {
		return nil, errors.New("That isn’t an invite link. It starts with still://join/")
	}
	key, err := c.deviceKey()
	if err != nil {
		return nil, fmt.Errorf("This computer’s key couldn’t be saved: %w", err)
	}

	c.mu.Lock()
	var stale *link
	if old := c.links[inv.Pin]; old != nil && old.device == "" {
		stale = old
		delete(c.links, inv.Pin)
	}
	l := c.link(inv.Pin, nil)
	addrs := slices.Clone(inv.Addrs)
	for _, a := range l.addrs {
		if !slices.Contains(addrs, a) {
			addrs = append(addrs, a)
		}
	}
	l.addrs = addrs
	c.mu.Unlock()
	if stale != nil {
		stale.drop()
	}

	var got client.SignedIn
	err = l.wait(false)
	if err == nil {
		c.mu.Lock()
		nonce := l.hello.Nonce
		c.mu.Unlock()
		var sig string
		if sig, err = sign(key, "join", nonce, inv.Pin); err == nil {
			args := map[string]any{"parts": true, "secret": inv.Secret, "name": a.Name, "email": a.Email, "device": computerName(),
				"key": key.Public(), "sig": sig}
			_, err = l.ask("join", args, true, func(r json.RawMessage) {
				_ = json.Unmarshal(r, &got)
				l.signedIn(got.Device, got.Person)
			})
		}
	}
	if err != nil {
		c.mu.Lock()
		unjoined := l.device == ""
		if unjoined && c.links[l.pin] == l {
			delete(c.links, l.pin)
		}
		c.mu.Unlock()
		if unjoined {
			l.drop()
		}
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return map[string]any{"host": l.describe()}, nil
}

// computerName is what a server calls this computer.
func computerName() string {
	if name, _ := os.Hostname(); name != "" {
		return name
	}
	return "PC"
}

// address is what somebody typed as a server's address, with the port Still uses when they named none.
func address(typed string) (string, error) {
	typed = strings.TrimSpace(typed)
	if typed == "" || strings.ContainsAny(typed, "/?#@ \t\r\n") {
		return "", errors.New("Enter the server’s address, as name or name:port.")
	}
	if _, _, err := net.SplitHostPort(typed); err != nil {
		typed = net.JoinHostPort(strings.Trim(typed, "[]"), defaultPort)
	}
	return typed, nil
}

// probe asks whoever is at an address for its key, which the person then compares with what the server shows.
// Nothing is known of the server yet, so any key is taken, and nothing is sent to it but the asking.
func (c *connector) probe(raw json.RawMessage) (any, error) {
	var a struct{ Addr string }
	_ = json.Unmarshal(raw, &a)
	addr, err := address(a.Addr)
	if err != nil {
		return nil, err
	}
	var pin string
	anyKey := &tls.Config{
		MinVersion:         tls.VersionTLS13,
		InsecureSkipVerify: true,
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 {
				return errors.New("no certificate")
			}
			pub, ok := cs.PeerCertificates[0].PublicKey.(*ecdsa.PublicKey)
			if !ok {
				return errors.New("a key of an unknown kind")
			}
			var err error
			pin, err = keys.Pin(pub)
			return err
		},
	}
	ctx, cancel := context.WithTimeout(context.Background(), dialWithin)
	defer cancel()
	conn, err := ws.Dial(ctx, addr, "/", anyKey)
	if err != nil {
		return nil, errors.New("The server can’t be reached.")
	}
	defer conn.Close(ws.CloseNormal)
	conn.SetIdle(dialWithin)
	var h client.Hello
	msg, err := conn.Read()
	if err == nil {
		err = wire.Each(msg, func(f wire.Frame) error {
			var ev wire.Ev
			if f.Channel == wire.Control && f.Type == wire.Event && json.Unmarshal(f.Payload, &ev) == nil && ev.Name == "hello" {
				return json.Unmarshal(ev.Data, &h)
			}
			return nil
		})
	}
	switch {
	case err != nil || h.Nonce == "" || h.Pin != pin:
		return nil, errors.New("What answers there isn’t a Still server.")
	case h.Protocol > speaks:
		return nil, errors.New(tooNew)
	}
	name := []rune(h.Name)
	return map[string]any{"pin": pin, "name": string(name[:min(len(name), 80)]), "fingerprint": keys.Fingerprint(pin)}, nil
}

// signin gets this computer into a server with a login and a password: the server whose key has the pin that
// probe found, and no other. From then on the computer's key is enough, as after joining with a link.
func (c *connector) signin(raw json.RawMessage) (any, error) {
	var a struct{ Addr, Pin, Login, Password string }
	_ = json.Unmarshal(raw, &a)
	addr, err := address(a.Addr)
	if err != nil {
		return nil, err
	}
	if a.Pin == "" || a.Login == "" || a.Password == "" {
		return nil, errors.New("Enter your login and your password.")
	}
	key, err := c.deviceKey()
	if err != nil {
		return nil, fmt.Errorf("This computer’s key couldn’t be saved: %w", err)
	}

	// On a connection of its own, so that a server this computer is on already stays as it is until the
	// password has been taken.
	ctx, cancel := context.WithTimeout(context.Background(), dialWithin)
	defer cancel()
	asking, err := client.Dial(ctx, addr, a.Pin)
	if err != nil {
		return nil, errors.New("The server can’t be reached, or its key is another than a moment ago.")
	}
	defer asking.Close()
	defer time.AfterFunc(writeWithin, asking.Close).Stop()
	sig, err := sign(key, "signin", asking.Hello.Nonce, a.Pin)
	if err != nil {
		return nil, err
	}
	var got client.SignedIn
	if err := asking.Call("signin", map[string]string{"login": a.Login, "password": a.Password, "device": computerName(),
		"key": key.Public(), "sig": sig}, &got); err != nil {
		return nil, err
	}

	c.mu.Lock()
	old := c.links[a.Pin]
	addrs := []string{addr}
	if old != nil {
		for _, known := range old.addrs {
			if known != addr {
				addrs = append(addrs, known)
			}
		}
		if old.up && old.device == got.Device { // this very sign-in is there already
			old.addrs = addrs
			d := old.describe()
			c.mu.Unlock()
			return map[string]any{"host": d}, nil
		}
	}
	c.mu.Unlock()
	if old != nil {
		c.forget(a.Pin)
	}
	c.mu.Lock()
	l := c.link(a.Pin, addrs)
	l.device, l.wanted = got.Device, true
	c.mu.Unlock()
	if err := l.wait(true); err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return map[string]any{"host": l.describe()}, nil
}

// open connects to a server this computer has joined, and stays connected.
func (c *connector) open(host string, raw json.RawMessage) (any, error) {
	var a struct {
		Addrs  []string
		Device string
	}
	_ = json.Unmarshal(raw, &a)
	if host == "" || len(a.Addrs) == 0 || a.Device == "" {
		return nil, errors.New("Bad request")
	}
	c.mu.Lock()
	l := c.link(host, a.Addrs)
	l.device, l.wanted = a.Device, true
	was, d := l.up, l.describe()
	c.mu.Unlock()
	if was { // a page that started over hasn't heard it
		c.tell("remote", host, "up", d)
		return d, nil
	}
	if err := l.wait(true); err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return l.describe(), nil
}

// forget leaves a server alone: its connection closes and isn't made again.
func (c *connector) forget(host string) {
	c.mu.Lock()
	l := c.links[host]
	delete(c.links, host)
	c.mu.Unlock()
	if l != nil {
		l.drop()
	}
}

// attach opens a run's terminal on a server. The run is the server's (has) when it returns; done says later
// whether the server opened it. It must not block: it is called between keystrokes.
// after is the last of what the page has of the run, in base64: it is told only what came since, where that is found.
func (c *connector) attach(hostID, run, after string, done func(ok bool)) {
	c.mu.Lock()
	defer c.mu.Unlock()
	l := c.links[hostID]
	if l == nil {
		go done(false)
		return
	}
	if old := c.byRun[run]; old != nil {
		old.let(run)
	}
	l.last++
	ch, s := l.last, l.sock
	l.channels[ch], l.runs[run], c.byRun[run] = run, ch, l
	err := l.request("run.open", map[string]any{"run": run, "channel": ch, "tail": replayTail, "after": after}, false, func(_ json.RawMessage, err error) {
		c.mu.Lock()
		wanted := l.sock == s && l.channels[ch] == run
		switch {
		case wanted && err == nil:
			s.push(wire.Append(nil, wire.Frame{Channel: ch, Type: wire.Attach}))
		case wanted:
			l.let(run)
		case err == nil && l.sock == s: // let go while the server was opening it
			_ = l.request("run.close", map[string]any{"channel": ch}, false, nil)
		}
		quit := c.closed
		c.mu.Unlock()
		if !quit {
			done(wanted && err == nil)
		}
	})
	if err != nil {
		l.let(run)
		go done(false)
	}
}

// has reports whether a run is on a server: its input goes there, and not to a worker here.
func (c *connector) has(run string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.byRun[run] != nil
}

// send writes a frame on a run's channel: 'i' keys, 'a' the terminal's own answer, 'r' the size, 'n' draw again.
// It must not block.
func (c *connector) send(run string, typ byte, payload []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if l := c.byRun[run]; l != nil && l.up {
		l.sock.push(wire.Append(nil, wire.Frame{Channel: l.runs[run], Type: typ, Payload: payload}))
	}
}

func (c *connector) detach(run string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if l := c.byRun[run]; l != nil {
		l.let(run)
	}
}

// detachAll closes every terminal and keeps the connections: the page starts over.
func (c *connector) detachAll() {
	c.mu.Lock()
	defer c.mu.Unlock()
	for run, l := range c.byRun {
		l.let(run)
	}
}

func (c *connector) close() {
	c.mu.Lock()
	c.closed = true
	links := c.links
	c.links = map[string]*link{}
	c.mu.Unlock()
	for _, l := range links {
		l.drop()
	}
}

// tell calls a function of the page, unless Still is quitting.
func (c *connector) tell(fn string, args ...any) {
	c.mu.Lock()
	quit := c.closed
	c.mu.Unlock()
	if !quit {
		c.out.call(fn, args...)
	}
}

// ------------------------------------------------------------ one server

// link finds a server's link, or makes one. The lock is held.
func (c *connector) link(pin string, addrs []string) *link {
	l := c.links[pin]
	if l == nil {
		l = &link{c: c, pin: pin, key: pin, addrs: addrs, pending: map[uint64]func(json.RawMessage, error){},
			channels: map[uint32]string{}, runs: map[string]uint32{}}
		c.links[pin] = l
	}
	return l
}

// describe is the server as the page keeps it. The lock is held.
func (l *link) describe() map[string]any {
	return map[string]any{"id": l.pin, "name": l.hello.Name, "os": l.hello.OS, "version": l.hello.Version,
		"addrs": l.addrs, "device": l.device, "person": l.person, "pin": l.key}
}

// wait connects if need be and waits until the server has said hello or, with signedIn, let this computer in.
func (l *link) wait(signedIn bool) error {
	got := make(chan error, 1)
	l.c.mu.Lock()
	switch {
	case l.dropped:
		l.c.mu.Unlock()
		return errors.New("Disconnected.")
	case signedIn && l.up, !signedIn && l.greeted:
		l.c.mu.Unlock()
		return nil
	case signedIn:
		l.onUp = append(l.onUp, got)
	default:
		l.onGreeted = append(l.onGreeted, got)
	}
	greeted := l.greeted
	if l.sock == nil {
		l.again(0)
	}
	l.c.mu.Unlock()
	if signedIn && greeted {
		l.signIn()
	}
	return <-got
}

// again starts over with the address at index i, now. The lock is held.
func (l *link) again(i int) {
	if l.retry != nil {
		l.retry.Stop()
		l.retry = nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), dialWithin)
	s := &socket{stop: cancel, wake: make(chan struct{}, 1), done: make(chan struct{})}
	l.sock, l.next, l.lastWord = s, i, ""
	addr := ""
	if l.through == nil {
		addr = l.addrs[i]
	}
	go l.read(ctx, s, addr)
}

// dial connects to the server at an address, whose key has to be the one the invite named, or to a computer
// through Still Cloud.
func (l *link) dial(ctx context.Context, addr string) (*ws.Conn, error) {
	if l.through != nil {
		return l.through.dial(ctx, l.pin)
	}
	wrongKey := false
	trust := keys.Trust(l.pin)
	check := trust.VerifyConnection
	trust.VerifyConnection = func(cs tls.ConnectionState) error {
		err := check(cs)
		wrongKey = err != nil
		return err
	}
	conn, err := ws.Dial(ctx, addr, "/", trust)
	if wrongKey {
		return nil, errors.New("The server at that address has a different key than the invite named.")
	}
	if err != nil {
		return nil, errors.New("The server can’t be reached.")
	}
	return conn, nil
}

// read dials an address and then takes what the server sends, in order, until the connection ends.
func (l *link) read(ctx context.Context, s *socket, addr string) {
	defer s.stop()
	conn, err := l.dial(ctx, addr)
	if err != nil {
		l.lost(s, err.Error())
		return
	}
	conn.SetIdle(deadAfter)
	l.c.mu.Lock()
	if l.sock != s {
		l.c.mu.Unlock()
		conn.Close(ws.CloseNormal)
		return
	}
	s.ws = conn
	l.c.mu.Unlock()
	go s.write()
	var parts wire.Joiner
	for {
		msg, err := conn.Read()
		if err == nil {
			err = wire.Each(msg, func(f wire.Frame) error {
				if f, whole := parts.Join(f); whole {
					l.frame(s, f)
				}
				return nil
			})
		}
		if err != nil {
			why := "The connection to the server was lost."
			if errors.Is(err, ws.ErrClosed) {
				why = "The server closed the connection."
			}
			l.lost(s, why)
			return
		}
	}
}

// lost ends a connection, tells whoever waited on it and, for a server that is wanted, sets the next try.
func (l *link) lost(s *socket, why string) {
	c := l.c
	c.mu.Lock()
	if l.sock != s {
		c.mu.Unlock()
		return
	}
	wasUp, wasGreeted := l.up, l.greeted
	l.sock, l.up, l.greeted, l.signing = nil, false, false, false
	pending := l.pending
	l.pending = map[uint64]func(json.RawMessage, error){}
	var runs []string
	for run := range l.runs {
		runs = append(runs, run)
		delete(c.byRun, run)
	}
	clear(l.runs)
	clear(l.channels)
	var waiters []chan error
	reason := errors.New(why)
	if !l.dropped && !wasGreeted && l.next+1 < len(l.addrs) {
		l.again(l.next + 1) // whoever waits goes on waiting
	} else {
		waiters = append(l.onGreeted, l.onUp...)
		l.onGreeted, l.onUp = nil, nil
		if l.lastWord != "" && !l.dropped {
			reason = errors.New(l.lastWord)
		}
		// A computer that was never reached is tried again when the page asks: Still Cloud says when it is on.
		if l.wanted && !l.dropped && l.device != "" {
			wait := time.Second
			if wasUp {
				l.failures = 0
			} else {
				l.failures++
				wait = min(15*time.Second, time.Second<<min(l.failures, 4))
			}
			var t *time.Timer
			t = time.AfterFunc(wait, func() {
				c.mu.Lock()
				defer c.mu.Unlock()
				if l.retry == t && l.wanted && !l.dropped && l.sock == nil {
					l.again(0)
				}
			})
			l.retry = t
		}
	}
	c.mu.Unlock()

	close(s.done)
	s.stop()
	if s.ws != nil {
		s.ws.Close(ws.CloseNormal)
	}
	for _, done := range pending {
		if done != nil {
			done(nil, errors.New(why))
		}
	}
	for _, run := range runs {
		c.tell("closed", run, "offline")
	}
	if wasUp {
		c.tell("remote", l.pin, "down", map[string]string{"reason": why})
	}
	for _, w := range waiters {
		w <- reason
	}
}

// drop lets go of a server: no more tries, and its connection closed.
func (l *link) drop() {
	l.c.mu.Lock()
	l.dropped, l.wanted = true, false
	if l.retry != nil {
		l.retry.Stop()
		l.retry = nil
	}
	s := l.sock
	l.c.mu.Unlock()
	if s != nil {
		l.lost(s, "Disconnected.")
	}
}

// signIn shows the server that this computer is one it knows.
func (l *link) signIn() {
	key, keyErr := l.c.deviceKey()
	l.c.mu.Lock()
	s := l.sock
	if s == nil || l.signing || l.up || !l.greeted || l.device == "" && l.through == nil || !(l.wanted || len(l.onUp) > 0) {
		l.c.mu.Unlock()
		return
	}
	l.signing = true
	device, nonce, pin := l.device, l.hello.Nonce, l.key
	l.c.mu.Unlock()

	// Through Still Cloud the server takes this computer's key on the account's word, and says which device it is.
	how, args := "auth", map[string]any{"device": device}
	if l.through != nil && keyErr == nil {
		how, args = "cloud", map[string]any{"device": computerName(), "key": key.Public()}
	}
	err := keyErr
	args["parts"] = true // long frames may come in pieces
	if err == nil {
		args["sig"], err = sign(key, map[bool]string{true: "signin", false: "auth"}[l.through != nil], nonce, pin)
	}
	if err == nil {
		l.c.mu.Lock()
		if l.sock == s {
			err = l.request(how, args, true, func(r json.RawMessage, err error) {
				l.c.mu.Lock()
				gone := l.sock != s
				l.c.mu.Unlock()
				switch {
				case gone: // lost on the way, which isn't a no
				case err != nil:
					l.refused(s, err.Error())
				default:
					var got client.SignedIn
					_ = json.Unmarshal(r, &got)
					l.signedIn(got.Device, got.Person)
				}
			})
		}
		l.c.mu.Unlock()
	}
	if err != nil {
		l.refused(s, err.Error())
	}
}

// refused gives up on a server that doesn't let this computer in.
func (l *link) refused(s *socket, why string) {
	l.c.mu.Lock()
	l.wanted, l.lastWord = false, why
	l.next = len(l.addrs)
	l.c.mu.Unlock()
	l.c.tell("remote", l.pin, "denied", map[string]string{"reason": why})
	l.lost(s, why)
}

func (l *link) signedIn(device, person string) {
	l.c.mu.Lock()
	if l.dropped {
		l.c.mu.Unlock()
		return
	}
	l.device, l.person = device, person
	l.wanted, l.up, l.signing, l.failures = true, true, false, 0
	waiters := l.onUp
	l.onUp = nil
	d := l.describe()
	l.c.mu.Unlock()
	l.c.tell("remote", l.pin, "up", d) // before the reply that was waiting for it
	for _, w := range waiters {
		w <- nil
	}
}

// request sends one request. done, when there is one, is called with the answer. The lock is held.
func (l *link) request(m string, args any, unsigned bool, done func(json.RawMessage, error)) error {
	if l.sock == nil || !l.greeted || (!l.up && !unsigned) {
		name := l.hello.Name
		if name == "" {
			name = "the server"
		}
		return fmt.Errorf("Not connected to %s.", name)
	}
	raw, err := json.Marshal(args)
	if err != nil {
		return err
	}
	l.ids++
	body, err := json.Marshal(wire.Req{ID: l.ids, Method: m, Args: raw})
	if err != nil {
		return err
	}
	if done != nil {
		l.pending[l.ids] = done
	}
	l.sock.push(wire.Append(nil, wire.Frame{Channel: wire.Control, Type: wire.Request, Payload: body}))
	return nil
}

// ask sends a request and waits for its answer. then, when there is one, runs on the goroutine that reads, so
// what it tells the page comes before anything the server sent after the answer.
func (l *link) ask(m string, args any, unsigned bool, then func(json.RawMessage)) (json.RawMessage, error) {
	type answer struct {
		r   json.RawMessage
		err error
	}
	got := make(chan answer, 1)
	l.c.mu.Lock()
	err := l.request(m, args, unsigned, func(r json.RawMessage, err error) {
		if err == nil && then != nil {
			then(r)
		}
		got <- answer{r, err}
	})
	l.c.mu.Unlock()
	if err != nil {
		return nil, err
	}
	a := <-got
	return a.r, a.err
}

// let gives up a run's channel. The lock is held.
func (l *link) let(run string) {
	ch, ok := l.runs[run]
	if !ok {
		return
	}
	delete(l.runs, run)
	delete(l.channels, ch)
	delete(l.c.byRun, run)
	_ = l.request("run.close", map[string]any{"channel": ch}, false, nil) // fails only when the channel is gone anyway
}

// ------------------------------------------------------------ what a server sends

func (l *link) frame(s *socket, f wire.Frame) {
	if f.Channel == wire.Control {
		l.control(s, f)
		return
	}
	c := l.c
	c.mu.Lock()
	run, ok := l.channels[f.Channel]
	ok = ok && l.sock == s && !c.closed
	if ok && f.Type == wire.Closed {
		delete(l.channels, f.Channel)
		delete(l.runs, run)
		delete(c.byRun, run)
	}
	c.mu.Unlock()
	if !ok {
		return
	}
	// The same calls a run on this computer makes (runs.go).
	switch p := f.Payload; f.Type {
	case wire.Output:
		c.out.data(run, p[:len(p):len(p)]) // no room behind it: the outbox appends, and p is a part of a larger message
	case wire.Info:
		c.tell("info", run, string(p))
	case wire.Replay, wire.ReplayTail, wire.ReplaySince:
		c.tell("replay", run, base64.StdEncoding.EncodeToString(p), f.Type == wire.ReplayTail, f.Type == wire.ReplaySince)
	case wire.Resize:
		if len(p) >= 4 {
			c.tell("size", run, binary.LittleEndian.Uint16(p), binary.LittleEndian.Uint16(p[2:]))
		}
	case wire.Hook:
		c.tell("ev", run, string(p))
	case wire.Exit:
		c.tell("exit", run, string(p))
	case wire.Closed:
		c.tell("closed", run, string(p))
	}
}

func (l *link) control(s *socket, f wire.Frame) {
	switch f.Type {
	case wire.Reply:
		var rep wire.Rep
		if json.Unmarshal(f.Payload, &rep) != nil {
			return
		}
		l.c.mu.Lock()
		done := l.pending[rep.ID]
		delete(l.pending, rep.ID)
		l.c.mu.Unlock()
		switch {
		case done == nil:
		case rep.Error == nil:
			done(rep.Result, nil)
		case rep.Error.Message == "":
			done(nil, errors.New("The server refused."))
		default:
			done(nil, errors.New(rep.Error.Message))
		}
	case wire.Event:
		var ev wire.Ev
		if json.Unmarshal(f.Payload, &ev) != nil {
			return
		}
		switch ev.Name {
		case "hello":
			l.greet(s, ev.Data)
		case "bye":
			var bye struct{ Reason string }
			_ = json.Unmarshal(ev.Data, &bye)
			l.c.mu.Lock()
			l.lastWord = bye.Reason
			l.c.mu.Unlock()
		default:
			l.c.tell("remote", l.pin, ev.Name, ev.Data)
		}
	}
}

func (l *link) greet(s *socket, data json.RawMessage) {
	var h client.Hello
	if json.Unmarshal(data, &h) != nil || h.Nonce == "" || l.through == nil && h.Pin != l.pin {
		return
	}
	l.c.mu.Lock()
	if l.sock != s {
		l.c.mu.Unlock()
		return
	}
	if l.through != nil {
		// Still Cloud passed the connection on to the computer's own server, which says so and shows its key.
		if h.Cloud == "" {
			l.lastWord = tooOld
			l.c.mu.Unlock()
			l.lost(s, tooOld)
			return
		}
		l.key = h.Pin
	}
	if h.Protocol > speaks {
		l.wanted, l.lastWord, l.next = false, tooNew, len(l.addrs)
		l.c.mu.Unlock()
		l.lost(s, tooNew)
		return
	}
	l.hello, l.greeted = h, true
	waiters := l.onGreeted
	l.onGreeted = nil
	l.c.mu.Unlock()
	for _, w := range waiters {
		w <- nil
	}
	l.signIn()
}

// ------------------------------------------------------------ writing

func (s *socket) push(msg []byte) {
	s.mu.Lock()
	s.queue = append(s.queue, msg)
	s.mu.Unlock()
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// write sends what is queued, and a ping now and then: its answer shows that the connection still works.
func (s *socket) write() {
	ping := time.NewTicker(pingEvery)
	defer ping.Stop()
	last := time.Now().Round(0) // by the clock on the wall, which goes on while the computer sleeps
	for {
		var queue [][]byte
		select {
		case <-s.done:
			return
		case <-ping.C:
			now := time.Now().Round(0)
			if now.Sub(last) > deadAfter+pingEvery { // it slept, and the server has given this connection up
				s.ws.Close(ws.CloseNormal)
				return
			}
			last = now
			queue = [][]byte{nil}
		case <-s.wake:
			s.mu.Lock()
			queue, s.queue = s.queue, nil
			s.mu.Unlock()
		}
		for _, msg := range queue {
			s.ws.SetWriteDeadline(time.Now().Add(writeWithin))
			var err error
			if msg == nil {
				err = s.ws.Ping()
			} else {
				err = s.ws.Write(msg)
			}
			s.ws.SetWriteDeadline(time.Time{})
			if err != nil {
				s.ws.Close(ws.CloseNormal) // the reader finds it closed, and says so
				return
			}
		}
	}
}

// ------------------------------------------------------------ this computer's key

// deviceKey is the key this computer is known by, made the first time it is needed and kept as the Mac keeps
// its own: the 32 bytes of it in device.key, for its user only.
func (c *connector) deviceKey() (*keys.Device, error) {
	c.keyMu.Lock()
	defer c.keyMu.Unlock()
	if c.key != nil {
		return c.key, nil
	}
	path := filepath.Join(c.data, "device.key")
	raw, err := os.ReadFile(path)
	if err == nil {
		if key, err := keys.DeviceFrom(raw); err == nil {
			c.key = key
			return key, nil
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	key, err := keys.NewDevice()
	if err != nil {
		return nil, err
	}
	if raw, err = key.Bytes(); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(c.data, 0o700); err != nil {
		return nil, err
	}
	if err := writeMine(path, raw); err != nil {
		return nil, err
	}
	c.key = key
	return key, nil
}

// writeMine writes a file that nobody but this user may read. It is closed to others while it is still empty,
// and takes its name once it is whole.
func writeMine(path string, raw []byte) error {
	tmp := path + ".new"
	os.Remove(tmp)
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if err = onlyMine(tmp); err == nil {
		_, err = f.Write(raw)
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp, path)
	}
	if err != nil {
		os.Remove(tmp)
	}
	return err
}

// sign answers the server's challenge.
func sign(key *keys.Device, purpose, nonce, pin string) (string, error) {
	n, err := base64.RawURLEncoding.DecodeString(nonce)
	if err != nil {
		return "", err
	}
	return key.Sign(keys.Challenge(purpose, n, pin)), nil
}
