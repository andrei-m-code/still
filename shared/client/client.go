// Package client speaks Still Connect from a client's side, plainly: it signs in, asks and waits for the
// answer, and reads what a session prints. The server's tests are written with it, and the Windows and Linux
// app signs in with a password through it. The apps' own connections are made for their page
// (native/Connect.swift, desktop/connect.go, web/src/link.ts).
package client

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/andrei-m-code/still/shared/invite"
	"github.com/andrei-m-code/still/shared/keys"
	"github.com/andrei-m-code/still/shared/wire"
	"github.com/andrei-m-code/still/shared/ws"
)

// Hello is what the server says first.
type Hello struct {
	Protocol int    `json:"v"`
	Name     string `json:"name"`
	Pin      string `json:"pin"`
	Nonce    string `json:"nonce"`
	Version  string `json:"version"`
	OS       string `json:"os"`
	// Cloud names the Still Cloud a connection came through, when it did.
	Cloud string `json:"cloud,omitempty"`
}

// SignedIn is the answer to joining and to signing in.
type SignedIn struct {
	Person string `json:"person"`
	Device string `json:"device"`
}

// Client is one connection to a server.
type Client struct {
	Hello Hello
	// Events are what the server tells without being asked, in order.
	Events chan wire.Ev

	ws      *ws.Conn
	pin     string
	mu      sync.Mutex
	next    uint64
	waiting map[uint64]chan wire.Rep
	streams map[uint32]chan wire.Frame
	done    chan struct{}
	err     error
}

// Dial connects to the server at addr whose key has the given pin, and waits for its hello.
func Dial(ctx context.Context, addr, pin string) (*Client, error) {
	w, err := ws.Dial(ctx, addr, "/", keys.Trust(pin))
	if err != nil {
		return nil, err
	}
	return Over(ctx, w, pin)
}

// Over speaks to a server on a connection that is open already, as one Still Cloud passes through, and waits
// for its hello. With no pin the server's own word for its key is taken: whoever opened the connection knows
// where it leads.
func Over(ctx context.Context, w *ws.Conn, pin string) (*Client, error) {
	c := &Client{Events: make(chan wire.Ev, 1024), ws: w, pin: pin, waiting: map[uint64]chan wire.Rep{}, streams: map[uint32]chan wire.Frame{}, done: make(chan struct{})}
	go c.read()
	select {
	case ev := <-c.Events:
		if ev.Name != "hello" || json.Unmarshal(ev.Data, &c.Hello) != nil {
			c.Close()
			return nil, errors.New("the server didn't say hello")
		}
	case <-c.done:
		return nil, c.failure()
	case <-ctx.Done():
		c.Close()
		return nil, ctx.Err()
	}
	if c.pin == "" {
		c.pin = c.Hello.Pin
	}
	return c, nil
}

func (c *Client) read() {
	defer close(c.done)
	var parts wire.Joiner
	for {
		msg, err := c.ws.Read()
		if err != nil {
			c.mu.Lock()
			c.err = err
			for id, ch := range c.waiting {
				close(ch)
				delete(c.waiting, id)
			}
			for _, s := range c.streams {
				close(s)
			}
			c.streams = map[uint32]chan wire.Frame{}
			c.mu.Unlock()
			return
		}
		wire.Each(msg, func(f wire.Frame) error {
			f, whole := parts.Join(f)
			if !whole {
				return nil
			}
			f.Payload = append([]byte(nil), f.Payload...)
			switch {
			case f.Channel != wire.Control:
				c.mu.Lock()
				s := c.streams[f.Channel]
				c.mu.Unlock()
				if s != nil {
					s <- f
				}
			case f.Type == wire.Reply:
				var rep wire.Rep
				if json.Unmarshal(f.Payload, &rep) == nil {
					c.mu.Lock()
					ch := c.waiting[rep.ID]
					delete(c.waiting, rep.ID)
					c.mu.Unlock()
					if ch != nil {
						ch <- rep
					}
				}
			case f.Type == wire.Event:
				var ev wire.Ev
				if json.Unmarshal(f.Payload, &ev) == nil {
					select {
					case c.Events <- ev:
					default: // nobody reads them: the newest are dropped, and replies still come
					}
				}
			}
			return nil
		})
	}
}

func (c *Client) failure() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.err != nil {
		return c.err
	}
	return ws.ErrClosed
}

// Done closes when the connection has ended.
func (c *Client) Done() <-chan struct{} { return c.done }

// Close ends the connection.
func (c *Client) Close() { c.ws.Close(ws.CloseNormal) }

// Call makes a request and waits for its answer, which is decoded into result unless that is nil. An error
// of the server comes back as a *wire.Error.
func (c *Client) Call(method string, args, result any) error {
	raw, err := json.Marshal(args)
	if err != nil {
		return err
	}
	ch := make(chan wire.Rep, 1)
	c.mu.Lock()
	if c.err != nil { // the connection has ended, and nobody is left to answer or to say so
		c.mu.Unlock()
		return c.err
	}
	c.next++
	id := c.next
	c.waiting[id] = ch
	c.mu.Unlock()
	req, _ := json.Marshal(wire.Req{ID: id, Method: method, Args: raw})
	if err := c.ws.Write(wire.Append(nil, wire.Frame{Channel: wire.Control, Type: wire.Request, Payload: req})); err != nil {
		return err
	}
	select {
	case rep, ok := <-ch:
		switch {
		case !ok:
			return c.failure()
		case rep.Error != nil:
			return rep.Error
		case result != nil:
			return json.Unmarshal(rep.Result, result)
		}
		return nil
	case <-time.After(60 * time.Second):
		return errors.New("the server didn't answer " + method)
	}
}

func (c *Client) nonce() []byte {
	n, _ := base64.RawURLEncoding.DecodeString(c.Hello.Nonce)
	return n
}

// Join signs in with an invite link and a new device key.
func (c *Client) Join(link invite.Link, dev *keys.Device, name, email, device string) (SignedIn, error) {
	var in SignedIn
	err := c.Call("join", map[string]any{"parts": true, "secret": link.Secret, "name": name, "email": email, "device": device, "key": dev.Public(),
		"sig": dev.Sign(keys.Challenge("join", c.nonce(), c.pin))}, &in)
	return in, err
}

// Auth signs in a device that joined before.
func (c *Client) Auth(dev *keys.Device, device string) (SignedIn, error) {
	var in SignedIn
	err := c.Call("auth", map[string]any{"parts": true, "device": device, "sig": dev.Sign(keys.Challenge("auth", c.nonce(), c.pin))}, &in)
	return in, err
}

// Cloud signs in a device on a connection Still Cloud passed through, on its word for who this is.
func (c *Client) Cloud(dev *keys.Device, device string) (SignedIn, error) {
	var in SignedIn
	err := c.Call("cloud", map[string]any{"parts": true, "device": device, "key": dev.Public(), "sig": dev.Sign(keys.Challenge("signin", c.nonce(), c.pin))}, &in)
	return in, err
}

// Open opens a run's terminal on a channel of the caller's choosing and attaches to it. The frames the server
// sends on it arrive on the returned channel, which closes with the connection.
func (c *Client) Open(run string, channel uint32, tail int) (<-chan wire.Frame, error) {
	return c.OpenAfter(run, channel, tail, nil)
}

// OpenAfter is Open for a client that comes back: after is the last of what it had of the run.
func (c *Client) OpenAfter(run string, channel uint32, tail int, after []byte) (<-chan wire.Frame, error) {
	s := make(chan wire.Frame, 4096)
	c.mu.Lock()
	c.streams[channel] = s
	c.mu.Unlock()
	if err := c.Call("run.open", map[string]any{"run": run, "channel": channel, "tail": tail, "after": after}, nil); err != nil {
		c.mu.Lock()
		delete(c.streams, channel)
		c.mu.Unlock()
		return nil, err
	}
	return s, c.Send(channel, wire.Attach, nil)
}

// Send sends one frame on a session's channel.
func (c *Client) Send(channel uint32, typ byte, payload []byte) error {
	return c.ws.Write(wire.Append(nil, wire.Frame{Channel: channel, Type: typ, Payload: payload}))
}
