package keys

import (
	"crypto/tls"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestKeyIsMadeOnceAndKept(t *testing.T) {
	dir := t.TempDir()
	a, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	b, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	if a.Pin != b.Pin || len(a.Pin) != 43 {
		t.Fatalf("pins %q and %q", a.Pin, b.Pin)
	}
	if st, _ := os.Stat(filepath.Join(dir, "server.key")); st.Mode().Perm() != 0o600 && runtime.GOOS != "windows" {
		t.Fatalf("key file is readable by others: %v", st.Mode())
	}
}

// handshake runs TLS between a server with one identity and a client that trusts a pin.
func handshake(t *testing.T, id *Identity, pin string) error {
	t.Helper()
	ln, err := tls.Listen("tcp", "127.0.0.1:0", id.TLS())
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		c, err := ln.Accept()
		if err == nil {
			c.(*tls.Conn).Handshake()
			c.Close()
		}
	}()
	raw, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	return tls.Client(raw, Trust(pin)).Handshake()
}

func TestOnlyThePinnedServerIsTrusted(t *testing.T) {
	a, _ := Load(t.TempDir())
	b, _ := Load(t.TempDir())
	if err := handshake(t, a, a.Pin); err != nil {
		t.Fatalf("the right server was refused: %v", err)
	}
	if err := handshake(t, b, a.Pin); err == nil {
		t.Fatal("another server was accepted under the first one's pin")
	}
}

func TestDeviceSignature(t *testing.T) {
	d, _ := NewDevice()
	other, _ := NewDevice()
	nonce := Nonce()
	msg := Challenge("auth", nonce, "pin-a")
	sig := d.Sign(msg)
	if !ValidPublic(d.Public()) || ValidPublic("AAAA") {
		t.Fatal("ValidPublic is wrong")
	}
	if !Verify(d.Public(), msg, sig) {
		t.Fatal("a good signature was refused")
	}
	for name, ok := range map[string]bool{
		"another key":    Verify(other.Public(), msg, sig),
		"another server": Verify(d.Public(), Challenge("auth", nonce, "pin-b"), sig),
		"another nonce":  Verify(d.Public(), Challenge("auth", Nonce(), "pin-a"), sig),
		"another use":    Verify(d.Public(), Challenge("join", nonce, "pin-a"), sig),
		"no signature":   Verify(d.Public(), msg, ""),
	} {
		if ok {
			t.Errorf("accepted a signature for %s", name)
		}
	}
}
