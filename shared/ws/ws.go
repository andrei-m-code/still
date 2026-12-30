// Package ws is the part of WebSocket (RFC 6455) that Still Connect uses: binary messages, pings and a clean
// close, with no extensions. It serves the app's connections and dials them for tests and tools.
package ws

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha1"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	opContinue = 0x0
	opText     = 0x1
	opBinary   = 0x2
	opClose    = 0x8
	opPing     = 0x9
	opPong     = 0xA

	guid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
)

// MaxMessage is the largest message accepted: one full frame of the wire format, and room for a few small ones.
const MaxMessage = 17 << 20

// step is how much of a long body is read or written at a time.
const step = 64 << 10

// Close codes sent with a closing frame.
const (
	CloseNormal   = 1000
	CloseProtocol = 1002
	CloseTooBig   = 1009
)

// ErrClosed is returned once the other side has closed the connection in the proper way.
var ErrClosed = errors.New("ws: closed")

// Conn is one WebSocket connection. Read is for one goroutine at a time; the rest may be called from any.
type Conn struct {
	conn   net.Conn
	br     *bufio.Reader
	client bool // a client masks what it sends, and expects the server not to

	idle time.Duration
	pong func([]byte)
	max  uint64 // the largest message taken, when less than MaxMessage

	wmu    sync.Mutex
	closed bool

	dmu     sync.Mutex    // guards the write deadline, and what is known of it
	within  time.Duration // how long SetWriteDeadline last gave a write
	closing bool          // Close has set its own deadline, and no other replaces it
}

// SetIdle makes Read give up when nothing at all arrives for d, not even the answer to a ping: that is a
// connection that is dead but open. Call it before the first Read.
func (c *Conn) SetIdle(d time.Duration) { c.idle = d }

// SetLimit makes Read refuse a message longer than n: for a connection that has no use for long ones. Call it
// before the first Read.
func (c *Conn) SetLimit(n int) { c.max = uint64(n) }

// Accept answers a WebSocket request and takes over its connection.
func Accept(w http.ResponseWriter, r *http.Request) (*Conn, error) {
	key := r.Header.Get("Sec-WebSocket-Key")
	if r.Method != http.MethodGet || !hasToken(r.Header, "Connection", "upgrade") || !hasToken(r.Header, "Upgrade", "websocket") ||
		r.Header.Get("Sec-WebSocket-Version") != "13" || key == "" {
		http.Error(w, "This address speaks WebSocket only.", http.StatusUpgradeRequired)
		return nil, errors.New("ws: not a WebSocket request")
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "Cannot upgrade.", http.StatusInternalServerError)
		return nil, errors.New("ws: connection cannot be taken over")
	}
	conn, rw, err := hj.Hijack()
	if err != nil {
		return nil, err
	}
	conn.SetDeadline(time.Time{})
	_, err = fmt.Fprintf(rw, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", acceptKey(key))
	if err == nil {
		err = rw.Flush()
	}
	if err != nil {
		conn.Close()
		return nil, err
	}
	return &Conn{conn: conn, br: rw.Reader}, nil
}

// Dial connects to wss://addr/path. The TLS settings decide whom to trust.
func Dial(ctx context.Context, addr, path string, cfg *tls.Config) (*Conn, error) {
	d := tls.Dialer{Config: cfg}
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	return Client(ctx, conn, addr, path, nil)
}

// Refused is a server's answer to a WebSocket request it didn't take.
type Refused struct {
	Status int
	Text   string // what it said, cut short
}

func (e *Refused) Error() string {
	return fmt.Sprintf("ws: the server answered %d %s", e.Status, http.StatusText(e.Status))
}

// Client asks for a WebSocket on a connection that is open already: one to host, plain or with TLS the caller
// has set up. header is sent along and may be nil. The connection is closed when this fails.
func Client(ctx context.Context, conn net.Conn, host, path string, header http.Header) (*Conn, error) {
	if dl, ok := ctx.Deadline(); ok {
		conn.SetDeadline(dl)
	}
	var nonce [16]byte
	rand.Read(nonce[:])
	key := base64.StdEncoding.EncodeToString(nonce[:])
	var req strings.Builder
	req.WriteString("GET " + path + " HTTP/1.1\r\nHost: " + host + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: " + key + "\r\n")
	for name, values := range header {
		for _, v := range values {
			if strings.ContainsAny(name+v, "\r\n") {
				conn.Close()
				return nil, errors.New("ws: a header can't hold a line break")
			}
			req.WriteString(name + ": " + v + "\r\n")
		}
	}
	req.WriteString("\r\n")
	if _, err := io.WriteString(conn, req.String()); err != nil {
		conn.Close()
		return nil, err
	}
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodGet})
	if err != nil {
		conn.Close()
		return nil, err
	}
	if resp.StatusCode != http.StatusSwitchingProtocols || resp.Header.Get("Sec-WebSocket-Accept") != acceptKey(key) {
		text, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		conn.Close()
		return nil, &Refused{Status: resp.StatusCode, Text: strings.TrimSpace(string(text))}
	}
	conn.SetDeadline(time.Time{})
	return &Conn{conn: conn, br: br, client: true}, nil
}

func acceptKey(key string) string {
	h := sha1.Sum([]byte(key + guid))
	return base64.StdEncoding.EncodeToString(h[:])
}

func hasToken(h http.Header, name, token string) bool {
	for _, v := range h.Values(name) {
		for _, t := range strings.Split(v, ",") {
			if strings.EqualFold(strings.TrimSpace(t), token) {
				return true
			}
		}
	}
	return false
}

// Read returns the next binary message. It answers pings itself. After a proper close it returns ErrClosed.
func (c *Conn) Read() ([]byte, error) {
	var msg []byte
	started := false
	for {
		if c.idle > 0 {
			c.conn.SetReadDeadline(time.Now().Add(c.idle))
		}
		var h [2]byte
		if _, err := io.ReadFull(c.br, h[:]); err != nil {
			return nil, err
		}
		fin, op, masked := h[0]&0x80 != 0, h[0]&0x0f, h[1]&0x80 != 0
		if h[0]&0x70 != 0 || masked == c.client {
			return nil, c.fail(CloseProtocol, "ws: a frame broke the protocol")
		}
		n := uint64(h[1] & 0x7f)
		switch n {
		case 126:
			var b [2]byte
			if _, err := io.ReadFull(c.br, b[:]); err != nil {
				return nil, err
			}
			n = uint64(binary.BigEndian.Uint16(b[:]))
		case 127:
			var b [8]byte
			if _, err := io.ReadFull(c.br, b[:]); err != nil {
				return nil, err
			}
			n = binary.BigEndian.Uint64(b[:])
		}
		control := op >= opClose
		if control && (!fin || n > 125) {
			return nil, c.fail(CloseProtocol, "ws: a control frame broke the protocol")
		}
		limit := uint64(MaxMessage)
		if c.max > 0 && c.max < limit {
			limit = c.max
		}
		if n > limit || uint64(len(msg))+n > limit {
			return nil, c.fail(CloseTooBig, "ws: message too large")
		}
		var mask [4]byte
		if masked {
			if _, err := io.ReadFull(c.br, mask[:]); err != nil {
				return nil, err
			}
		}
		at := len(msg)
		var body []byte
		var err error
		if control {
			body, err = c.take(nil, n)
		} else if msg, err = c.take(msg, n); err == nil {
			body = msg[at:]
		}
		if err != nil {
			return nil, err
		}
		if masked {
			for i := range body {
				body[i] ^= mask[i&3]
			}
		}
		switch op {
		case opPing:
			if err := c.write(opPong, body); err != nil {
				return nil, err
			}
		case opPong:
			if c.pong != nil {
				c.pong(body)
			}
		case opClose:
			c.write(opClose, body)
			c.shut()
			return nil, ErrClosed
		case opBinary:
			if started {
				return nil, c.fail(CloseProtocol, "ws: a message began inside another")
			}
			started = true
		case opContinue:
			if !started {
				return nil, c.fail(CloseProtocol, "ws: a continuation with nothing to continue")
			}
		default: // text, and the opcodes nobody has defined
			return nil, c.fail(CloseProtocol, "ws: only binary messages are spoken here")
		}
		if !control && fin {
			return msg, nil
		}
	}
}

// take reads the n bytes of a frame's body onto the end of dst, a step at a time. Room is made as the bytes
// arrive, so what a frame says of its length costs nothing before they do; and each step has the idle time to
// itself, so a long body on a slow line isn't taken for a dead connection.
func (c *Conn) take(dst []byte, n uint64) ([]byte, error) {
	for first := true; n > 0; first = false {
		k := int(min(n, step))
		if c.idle > 0 && !first { // the first step is within the frame's own deadline
			c.conn.SetReadDeadline(time.Now().Add(c.idle))
		}
		at := len(dst)
		if at+k > cap(dst) {
			dst = slices.Grow(dst, int(min(n, uint64(max(k, at))))) // twice what has come, at most what is to come
		}
		dst = dst[:at+k]
		if _, err := io.ReadFull(c.br, dst[at:]); err != nil {
			return nil, err
		}
		n -= uint64(k)
	}
	return dst, nil
}

// Write sends one binary message.
func (c *Conn) Write(msg []byte) error { return c.write(opBinary, msg) }

// Ping asks the other side to answer, which shows that the connection still works.
func (c *Conn) Ping() error { return c.write(opPing, nil) }

// Mark is a ping with up to 125 bytes, which come back to what OnPong was given: everything written before it has
// arrived by then.
func (c *Conn) Mark(p []byte) error { return c.write(opPing, p) }

// OnPong has fn called, by Read, with what each answer to a ping carries. Call it before the first Read.
func (c *Conn) OnPong(fn func([]byte)) { c.pong = fn }

func (c *Conn) write(op byte, body []byte) error {
	var h [14]byte
	h[0] = 0x80 | op
	n := 2
	switch {
	case len(body) < 126:
		h[1] = byte(len(body))
	case len(body) < 1<<16:
		h[1] = 126
		binary.BigEndian.PutUint16(h[2:], uint16(len(body)))
		n = 4
	default:
		h[1] = 127
		binary.BigEndian.PutUint64(h[2:], uint64(len(body)))
		n = 10
	}
	if c.client {
		h[1] |= 0x80
		mask := h[n : n+4]
		rand.Read(mask)
		n += 4
		masked := make([]byte, len(body))
		for i, b := range body {
			masked[i] = b ^ mask[i&3]
		}
		body = masked
	}
	c.wmu.Lock()
	defer c.wmu.Unlock()
	if c.closed {
		return ErrClosed
	}
	if len(body) <= 4096 { // one write, so a keystroke's echo is one TLS record
		_, err := c.conn.Write(append(h[:n:n], body...))
		return err
	}
	if _, err := c.conn.Write(h[:n]); err != nil {
		return err
	}
	// A long body goes a step at a time, and each step has as long as the caller gave the write: the limit is
	// on standing still, which a slow line doesn't.
	for len(body) > 0 {
		k := min(len(body), step)
		if _, err := c.conn.Write(body[:k]); err != nil {
			return err
		}
		if body = body[k:]; len(body) > 0 {
			c.dmu.Lock()
			if c.within > 0 && !c.closing {
				c.conn.SetWriteDeadline(time.Now().Add(c.within))
			}
			c.dmu.Unlock()
		}
	}
	return nil
}

// fail tells the other side why the connection ends, and ends it.
func (c *Conn) fail(code uint16, text string) error {
	c.Close(code)
	return errors.New(text)
}

// Close says goodbye with a code and closes the connection.
func (c *Conn) Close(code uint16) {
	var b [2]byte
	binary.BigEndian.PutUint16(b[:], code)
	c.dmu.Lock()
	c.closing = true // a long write under way gets no more time than this
	c.conn.SetWriteDeadline(time.Now().Add(2 * time.Second))
	c.dmu.Unlock()
	c.write(opClose, b[:])
	c.shut()
}

func (c *Conn) shut() {
	c.wmu.Lock()
	c.closed = true
	c.wmu.Unlock()
	c.conn.Close()
}

// SetWriteDeadline bounds a write, so one stuck client can't hold a writer forever. A long message is written
// in steps, and each further step has as long again from when it begins.
func (c *Conn) SetWriteDeadline(t time.Time) error {
	c.dmu.Lock()
	defer c.dmu.Unlock()
	if c.closing {
		return nil
	}
	c.within = 0
	if !t.IsZero() {
		c.within = time.Until(t)
	}
	return c.conn.SetWriteDeadline(t)
}

// RemoteAddr is the other side's address.
func (c *Conn) RemoteAddr() net.Addr { return c.conn.RemoteAddr() }
