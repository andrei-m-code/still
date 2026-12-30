// Package wire is the framing every Still Connect connection speaks, on both sides.
//
// A connection carries WebSocket binary messages, each holding one or more frames:
//
//	channel:u32le  type:u8  len:u32le  payload[len]
//
// Channel 0 is JSON: requests, replies and events. Every other channel belongs to one open
// session and carries the worker's own frames, so its type byte is the worker's.
package wire

import (
	"encoding/binary"
	"encoding/json"
	"errors"
)

const (
	// HeaderLen is the size of a frame's header.
	HeaderLen = 9
	// MaxPayload is the largest payload either side accepts. It matches the worker's own limit.
	MaxPayload = 16 << 20
	// Control is the channel for requests, replies and events.
	Control = 0
)

// Frame types on the control channel.
const (
	Request = 'q' // client to server: Req
	Reply   = 'p' // server to client: Rep
	Event   = 'v' // server to client: Ev
)

// Frame types on a session's channel. Those of the worker pass as they are.
const (
	Attach = 'H' // client: start the stream, with a replay
	Input  = 'i' // client: typed bytes
	Answer = 'a' // client: what its terminal replied to a query of the program. Never counts as typing
	Resize = 'r' // cols:u16le rows:u16le. From a client: its window's size. From the worker: the terminal's new size
	Signal = 'k' // client: i32le
	Nudge  = 'n' // client: ask a full-screen program to draw again
	Info   = 'I' // worker: json
	Replay = 'R' // worker: records
	// ReplayTail is a replay the server cut short for a program that holds the whole screen: the client asks
	// the program to draw again, with a Nudge, and shows the terminal once it has.
	ReplayTail = 'T'
	// ReplaySince is a replay without what the client had before its connection went (run.open's after): records
	// that go on where it stopped.
	ReplaySince = 'S'
	Output      = 'o' // worker: bytes
	Hook        = 'e' // worker: an agent's event, json. Clients may not send it
	Exit        = 'x' // worker: "code sig"
	Closed      = 'c' // server: the channel is gone. The payload says why: ended, behind or denied
)

// Part is a piece of a long frame, for a client that takes them (it says so as it signs in, with parts): the pieces and
// the first frame of another type after them on that channel are one, of that type, with their payloads in a row. On
// the control channel only answers come in pieces, and events pass between them. So on a slow line a long answer
// holds up neither a key's echo nor the signs that the connection stands.
const Part = '+'

// Frame is one unit on a connection.
type Frame struct {
	Channel uint32
	Type    byte
	Payload []byte
}

// ErrFrame reports bytes that are not frames.
var ErrFrame = errors.New("wire: malformed frame")

// Append adds a frame to dst.
func Append(dst []byte, f Frame) []byte {
	var h [HeaderLen]byte
	binary.LittleEndian.PutUint32(h[0:], f.Channel)
	h[4] = f.Type
	binary.LittleEndian.PutUint32(h[5:], uint32(len(f.Payload)))
	return append(append(dst, h[:]...), f.Payload...)
}

// Each calls fn for every frame in a message. The payload passed is a view into msg.
func Each(msg []byte, fn func(Frame) error) error {
	for len(msg) > 0 {
		if len(msg) < HeaderLen {
			return ErrFrame
		}
		n := binary.LittleEndian.Uint32(msg[5:])
		if n > MaxPayload || uint64(len(msg)-HeaderLen) < uint64(n) {
			return ErrFrame
		}
		f := Frame{Channel: binary.LittleEndian.Uint32(msg), Type: msg[4], Payload: msg[HeaderLen : HeaderLen+int(n)]}
		if err := fn(f); err != nil {
			return err
		}
		msg = msg[HeaderLen+int(n):]
	}
	return nil
}

// Joiner puts frames that came in pieces together again. The zero value is ready to use.
type Joiner struct{ held map[uint32][]byte }

// Join takes the next frame of a connection. It reports false for a piece, which it keeps, and otherwise returns the
// whole frame. A channel that is closed in the middle of one never gets the rest.
func (j *Joiner) Join(f Frame) (Frame, bool) {
	held, some := j.held[f.Channel]
	if f.Type == Part {
		if j.held == nil {
			j.held = map[uint32][]byte{}
		}
		j.held[f.Channel] = append(held, f.Payload...)
		return f, false
	}
	if some && (f.Channel != Control || f.Type == Reply) {
		delete(j.held, f.Channel)
		if f.Type != Closed {
			f.Payload = append(held, f.Payload...)
		}
	}
	return f, true
}

// Req is a request. Method names are the ones Still's page already uses for its own Mac.
type Req struct {
	ID     uint64          `json:"id"`
	Method string          `json:"m"`
	Args   json.RawMessage `json:"a,omitempty"`
}

// Rep answers the request with the same id, with a result or an error.
type Rep struct {
	ID     uint64          `json:"id"`
	Result json.RawMessage `json:"r,omitempty"`
	Error  *Error          `json:"e,omitempty"`
}

// Ev is something the server tells a client without being asked.
type Ev struct {
	Name string          `json:"e"`
	Data json.RawMessage `json:"d,omitempty"`
}

// Error is a failure a client can act on: Code is for the program, Message for the person.
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return e.Message }

// Error codes.
const (
	ErrBadRequest = "bad_request"
	ErrDenied     = "denied"    // not allowed: an administrator's to do, say
	ErrNotFound   = "not_found" // no such thing
	ErrSignIn     = "sign_in"   // not signed in, or the sign-in failed
	ErrConflict   = "conflict"  // it changed since the client last saw it
	ErrFailed     = "failed"    // it was tried and didn't work
)

// Errorf makes an Error.
func Errorf(code, message string) *Error { return &Error{Code: code, Message: message} }
