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
