package invite

import (
	"strings"
	"testing"
)

const pin = "pX3aB9_dE-fGhIjKlMnOpQrStUvWxYz0123456789ab"

func TestLinkRoundTrip(t *testing.T) {
	secret, hash := NewSecret()
	in := Link{Addrs: []string{"203.0.113.7:7455", "[fd7a:115c:a1e0::1]:7455", "build.example.com:443"}, Pin: pin, Secret: secret}
	out, err := Parse("  " + in.String() + "\n")
	if err != nil {
		t.Fatal(err)
	}
	if out.String() != in.String() || len(out.Addrs) != 3 {
		t.Fatalf("got %v", out)
	}
	if Hash(out.Secret) != hash || strings.Contains(hash, secret) {
		t.Fatal("the hash doesn't match its secret")
	}
	if a, _ := NewSecret(); a == secret {
		t.Fatal("two secrets are the same")
	}
}

func TestWhatIsNotALink(t *testing.T) {
	secret, _ := NewSecret()
	for _, s := range []string{
		"",
		"https://example.com/join",
		"still://join/203.0.113.7:7455/" + pin, // no secret
		"still://join/203.0.113.7:7455/" + pin + "#short",  // a secret too short to be one
		"still://join/203.0.113.7:7455/tooshort#" + secret, // no pin
		"still://join/203.0.113.7/" + pin + "#" + secret,   // no port
		"still://join//" + pin + "#" + secret,              // no address
		"still://join/203.0.113.7:7455/" + pin + "#" + secret + "?x=<script>",
	} {
		if _, err := Parse(s); err != ErrLink {
			t.Errorf("%q was read as a link (%v)", s, err)
		}
	}
}
