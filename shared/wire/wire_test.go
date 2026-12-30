package wire

import (
	"bytes"
	"testing"
)

func TestRoundTrip(t *testing.T) {
	in := []Frame{
		{Channel: 0, Type: Request, Payload: []byte(`{"id":1,"m":"env"}`)},
		{Channel: 7, Type: Output, Payload: nil},
		{Channel: 1 << 31, Type: Input, Payload: bytes.Repeat([]byte{0xff}, 70000)},
	}
	var msg []byte
	for _, f := range in {
		msg = Append(msg, f)
	}
	var out []Frame
	if err := Each(msg, func(f Frame) error { out = append(out, f); return nil }); err != nil {
		t.Fatal(err)
	}
	if len(out) != len(in) {
		t.Fatalf("got %d frames, want %d", len(out), len(in))
	}
	for i := range in {
		if out[i].Channel != in[i].Channel || out[i].Type != in[i].Type || !bytes.Equal(out[i].Payload, in[i].Payload) {
			t.Errorf("frame %d differs", i)
		}
	}
}

func TestMalformed(t *testing.T) {
	whole := Append(nil, Frame{Channel: 3, Type: Output, Payload: []byte("hello")})
	huge := []byte{0, 0, 0, 0, 'o', 0xff, 0xff, 0xff, 0xff}
	for name, msg := range map[string][]byte{
		"short header": whole[:5],
		"cut payload":  whole[:len(whole)-1],
		"too long":     huge,
		"trailing":     append(append([]byte{}, whole...), 1, 2, 3),
	} {
		if err := Each(msg, func(Frame) error { return nil }); err != ErrFrame {
			t.Errorf("%s: got %v, want ErrFrame", name, err)
		}
	}
}

func TestPiecesAreJoined(t *testing.T) {
	var j Joiner
	take := func(ch uint32, typ byte, p string) (string, bool) {
		f, whole := j.Join(Frame{Channel: ch, Type: typ, Payload: []byte(p)})
		return string(f.Type) + string(f.Payload), whole
	}
	for _, c := range []struct {
		ch   uint32
		typ  byte
		p    string
		want string // "" for a piece
	}{
		{Control, Part, "one ", ""},
		{7, Part, "scr", ""},
		{Control, Event, "news", "vnews"}, // what everyone is told passes between
		{9, Output, "key", "okey"},
		{Control, Part, "two ", ""},
		{7, Replay, "een", "Rscreen"},
		{Control, Reply, "three", "pone two three"},
		{Control, Reply, "next", "pnext"},
		{7, Part, "half", ""},
		{7, Closed, "behind", "cbehind"}, // the rest never comes
		{7, Output, "x", "ox"},
	} {
		got, whole := take(c.ch, c.typ, c.p)
		if whole != (c.want != "") || whole && got != c.want {
			t.Errorf("%c %q on %d came to %q, %v", c.typ, c.p, c.ch, got, whole)
		}
	}
}
