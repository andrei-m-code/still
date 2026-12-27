package ws

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// echo answers every message with the same bytes.
func echo(t *testing.T) (addr string, cfg *tls.Config) {
	t.Helper()
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := Accept(w, r)
		if err != nil {
			return
		}
		defer c.Close(CloseNormal)
		for {
			msg, err := c.Read()
			if err != nil {
				return
			}
			if err := c.Write(msg); err != nil {
				return
			}
		}
	}))
	t.Cleanup(srv.Close)
	return strings.TrimPrefix(srv.URL, "https://"), &tls.Config{InsecureSkipVerify: true}
}

func dial(t *testing.T, addr string, cfg *tls.Config) *Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, err := Dial(ctx, addr, "/", cfg)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestEchoAtEveryLengthForm(t *testing.T) {
	addr, cfg := echo(t)
	c := dial(t, addr, cfg)
	defer c.Close(CloseNormal)
	for _, n := range []int{0, 1, 125, 126, 4096, 4097, 65535, 65536, 3 << 20} {
		msg := make([]byte, n)
		rand.Read(msg)
		if err := c.Write(msg); err != nil {
			t.Fatalf("write %d: %v", n, err)
		}
		got, err := c.Read()
		if err != nil {
			t.Fatalf("read %d: %v", n, err)
		}
		if !bytes.Equal(got, msg) {
			t.Fatalf("%d bytes came back changed", n)
		}
	}
}

func TestPingIsAnsweredAndCloseIsClean(t *testing.T) {
	addr, cfg := echo(t)
	c := dial(t, addr, cfg)
	if err := c.Ping(); err != nil {
		t.Fatal(err)
	}
	c.Write([]byte("after ping"))
	if got, err := c.Read(); err != nil || string(got) != "after ping" { // the pong is taken in on the way
		t.Fatalf("got %q, %v", got, err)
	}
	c.write(opClose, []byte{0x03, 0xe8})
	if _, err := c.Read(); err != ErrClosed {
		t.Fatalf("after close: %v, want ErrClosed", err)
	}
}

// raw sends frames as written, to say what a proper client never would.
func raw(t *testing.T, addr string, cfg *tls.Config, frames ...[]byte) *Conn {
	t.Helper()
	c := dial(t, addr, cfg)
	for _, f := range frames {
		if _, err := c.conn.Write(f); err != nil {
			t.Fatal(err)
		}
	}
	return c
}

func masked(first byte, body string) []byte {
	out := []byte{first, 0x80 | byte(len(body)), 1, 2, 3, 4}
	for i := 0; i < len(body); i++ {
		out = append(out, body[i]^byte(i&3+1))
	}
	return out
}

func TestFragmentsAreJoined(t *testing.T) {
	addr, cfg := echo(t)
	c := raw(t, addr, cfg, masked(opBinary, "one "), masked(opContinue, "two "), masked(0x80|opPing, ""), masked(0x80|opContinue, "three"))
	defer c.Close(CloseNormal)
	if got, err := c.Read(); err != nil || string(got) != "one two three" {
		t.Fatalf("got %q, %v", got, err)
	}
}

func TestWhatIsRefused(t *testing.T) {
	addr, cfg := echo(t)
	huge := []byte{0x80 | opBinary, 0x80 | 127, 0, 0, 0, 0, 0x7f, 0xff, 0xff, 0xff, 1, 2, 3, 4}
	for name, frame := range map[string][]byte{
		"text":               masked(0x80|opText, "hello"),
		"not masked":         {0x80 | opBinary, 2, 'h', 'i'},
		"reserved bit":       masked(0xc0|opBinary, "hi"),
		"stray continuation": masked(0x80|opContinue, "hi"),
		"too large":          huge,
	} {
		c := raw(t, addr, cfg, frame)
		c.conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		if _, err := c.Read(); err != ErrClosed && err != io.EOF && err != io.ErrUnexpectedEOF {
			t.Errorf("%s: the server answered %v, want a close", name, err)
		}
		c.shut()
	}
}

func TestPlainRequestIsTurnedAway(t *testing.T) {
	addr, _ := echo(t)
	client := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}
	resp, err := client.Get("https://" + addr + "/")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUpgradeRequired {
		t.Fatalf("status %d, want 426", resp.StatusCode)
	}
}
