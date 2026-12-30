package runs

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"errors"
	"io"
)

// MaxFrame is the largest frame a worker sends or takes.
const MaxFrame = 16 << 20

// A worker speaks frames:  type:u8 len:u32le payload
// and keeps records:       type:u8 len:u32le ts_ms:u64le payload
// with record types 'o' output, 'r' resize (cols:u16le rows:u16le) and 'x' exit.
const recordHeader = 13

// ReadFrame reads the next frame a worker sent.
func ReadFrame(r *bufio.Reader) (typ byte, payload []byte, err error) {
	var h [5]byte
	if _, err = io.ReadFull(r, h[:]); err != nil {
		return 0, nil, err
	}
	n := binary.LittleEndian.Uint32(h[1:])
	if n > MaxFrame {
		return 0, nil, errors.New("runs: a worker sent a frame too large to be one")
	}
	payload = make([]byte, n)
	if _, err = io.ReadFull(r, payload); err != nil {
		return 0, nil, err
	}
	return h[0], payload, nil
}

// AppendFrame adds a frame for a worker to dst.
func AppendFrame(dst []byte, typ byte, payload []byte) []byte {
	var h [5]byte
	h[0] = typ
	binary.LittleEndian.PutUint32(h[1:], uint32(len(payload)))
	return append(append(dst, h[:]...), payload...)
}

// Size makes the payload of a resize frame.
func Size(cols, rows int) []byte {
	return []byte{byte(cols), byte(cols >> 8), byte(rows), byte(rows >> 8)}
}

// ParseSize reads a resize frame's payload, and says whether it is a size a terminal can have.
func ParseSize(p []byte) (cols, rows int, ok bool) {
	if len(p) < 4 {
		return 0, 0, false
	}
	cols, rows = int(p[0])|int(p[1])<<8, int(p[2])|int(p[3])<<8
	return cols, rows, cols >= 2 && rows >= 1 && cols <= 2000 && rows <= 1000
}

// Tail cuts a replay down to about its last keep bytes, for a program that holds the whole screen: what it
// printed long ago is painted over, megabytes of it in a long session, and it draws its screen again when
// asked. The cut is on a record boundary, behind a record for the size in effect there.
func Tail(replay []byte, keep int) (out []byte, cut bool) {
	if len(replay) <= keep {
		return replay, false
	}
	off := 0
	var size []byte
	for off+recordHeader <= len(replay) && len(replay)-off > keep {
		n := int(binary.LittleEndian.Uint32(replay[off+1:]))
		if n < 0 || off+recordHeader+n > len(replay) {
			break
		}
		if replay[off] == 'r' && n >= 4 {
			size = replay[off : off+recordHeader+n]
		}
		off += recordHeader + n
	}
	if off == 0 {
		return replay, false
	}
	out = make([]byte, 0, len(size)+len(replay)-off)
	return append(append(out, size...), replay[off:]...), true
}

// afterLeast is how much of what a client had it takes to find the place again. A run that printed less than that is
// replayed whole in no time.
const afterLeast = 64

// Since cuts a replay to what came after the bytes in after, the last that a client got before its connection went.
// It reports false when they aren't in it, or are there more than once: only the whole replay is sure to be right then.
func Since(replay, after []byte) (out []byte, ok bool) {
	if len(after) < afterLeast {
		return nil, false
	}
	// What was printed, without the records it is in: what the client got was cut elsewhere.
	flat := make([]byte, 0, len(replay))
	eachRecord(replay, func(rec []byte) {
		if rec[0] == 'o' {
			flat = append(flat, rec[recordHeader:]...)
		}
	})
	i := bytes.Index(flat, after)
	if i < 0 || bytes.Index(flat[i+1:], after) >= 0 {
		return nil, false
	}
	had := i + len(after)
	eachRecord(replay, func(rec []byte) {
		if had == 0 {
			out = append(out, rec...)
		} else if rec[0] == 'o' { // the client has this one, or the start of it
			n := min(had, len(rec)-recordHeader)
			had -= n
			if rest := rec[recordHeader+n:]; len(rest) > 0 {
				at := len(out)
				out = append(append(out, rec[:recordHeader]...), rest...)
				binary.LittleEndian.PutUint32(out[at+1:], uint32(len(rest)))
			}
		}
	})
	return out, true
}

// eachRecord calls fn with every whole record of a replay, its header included.
func eachRecord(replay []byte, fn func(rec []byte)) {
	for len(replay) >= recordHeader {
		n := int(binary.LittleEndian.Uint32(replay[1:]))
		if n < 0 || n > len(replay)-recordHeader {
			return
		}
		fn(replay[:recordHeader+n])
		replay = replay[recordHeader+n:]
	}
}
