// Package invite is the link that lets one person in.
//
//	still://join/<address>[,<address>…]/<pin>#<secret>
//
// It names where the server is, which key it must show, and a secret that works once. The secret sits after
// the #, so a web page the link passes through never receives it. The server keeps only the secret's hash.
package invite

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net"
	"strings"
)

const scheme = "still://join/"

// Link is a parsed invite.
type Link struct {
	Addrs  []string // host:port, the likeliest first
	Pin    string   // the server's key, see keys.Pin
	Secret string
}

// ErrLink is returned for text that is not an invite link.
var ErrLink = errors.New("this is not a Still invite link")

func (l Link) String() string {
	return scheme + strings.Join(l.Addrs, ",") + "/" + l.Pin + "#" + l.Secret
}

// Parse reads a link as someone pasted it.
func Parse(s string) (Link, error) {
	s = strings.TrimSpace(s)
	rest, ok := strings.CutPrefix(s, scheme)
	if !ok {
		return Link{}, ErrLink
	}
	rest, secret, ok := strings.Cut(rest, "#")
	if !ok || !token(secret, 16) {
		return Link{}, ErrLink
	}
	addrs, pin, ok := strings.Cut(rest, "/")
	if !ok || !token(pin, 43) || len(pin) != 43 {
		return Link{}, ErrLink
	}
	l := Link{Pin: pin, Secret: secret}
	for _, a := range strings.Split(addrs, ",") {
		if host, port, err := net.SplitHostPort(a); err != nil || host == "" || port == "" {
			return Link{}, ErrLink
		}
		l.Addrs = append(l.Addrs, a)
	}
	if len(l.Addrs) == 0 || len(l.Addrs) > 8 {
		return Link{}, ErrLink
	}
	return l, nil
}

// token reports whether s is at least min characters of the URL alphabet.
func token(s string, min int) bool {
	if len(s) < min || len(s) > 128 {
		return false
	}
	for _, c := range s {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

// NewSecret makes a secret for a link, and the hash to remember it by.
func NewSecret() (secret, hash string) {
	b := make([]byte, 18)
	rand.Read(b)
	secret = base64.RawURLEncoding.EncodeToString(b)
	return secret, Hash(secret)
}

// Hash is what a server stores of a secret.
func Hash(secret string) string {
	sum := sha256.Sum256([]byte("still-connect/1 invite " + secret))
	return hex.EncodeToString(sum[:])
}
