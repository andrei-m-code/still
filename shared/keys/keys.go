// Package keys holds what a server and a device prove themselves with.
//
// A server has one key. Its pin, a hash of the public half, travels in every invite link, so a client knows
// whom it talks to from the first byte, with no domain and no certificate authority. A device (a computer, a
// phone or a browser of one person) has a key too, and signs the server's challenge with it instead of sending
// a password.
//
// Both are P-256: it is what every client has without extra code (CryptoKit on a Mac and an iPhone, Java on
// Android, a browser's own), and what TLS takes.
package keys

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"time"
)

var b64 = base64.RawURLEncoding

// Identity is what makes a server itself.
type Identity struct {
	key  *ecdsa.PrivateKey
	cert tls.Certificate
	// Pin names the server's key in links and settings.
	Pin string
}

// Load reads the server's key from dir, or makes one on the first run. The key never leaves that folder.
func Load(dir string) (*Identity, error) {
	path := filepath.Join(dir, "server.key")
	var key *ecdsa.PrivateKey
	if raw, err := os.ReadFile(path); err == nil {
		block, _ := pem.Decode(raw)
		if block == nil {
			return nil, fmt.Errorf("%s is not a key file", path)
		}
		if key, err = x509.ParseECPrivateKey(block.Bytes); err != nil {
			return nil, fmt.Errorf("%s: %w", path, err)
		}
	} else if errors.Is(err, os.ErrNotExist) {
		if key, err = ecdsa.GenerateKey(elliptic.P256(), rand.Reader); err != nil {
			return nil, err
		}
		der, err := x509.MarshalECPrivateKey(key)
		if err != nil {
			return nil, err
		}
		// Under another name until it is whole: half a key under its own would stop every start from then on.
		tmp := path + ".new"
		if err := os.WriteFile(tmp, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: der}), 0o600); err != nil {
			return nil, err
		}
		if err := os.Rename(tmp, path); err != nil {
			os.Remove(tmp)
			return nil, err
		}
	} else {
		return nil, err
	}
	return identity(key)
}

// identity makes the certificate a TLS server needs. Nobody checks its names or dates: clients check the key.
func identity(key *ecdsa.PrivateKey) (*Identity, error) {
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 120))
	if err != nil {
		return nil, err
	}
	tpl := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: "Still Connect"},
		NotBefore:    time.Now().Add(-24 * time.Hour),
		NotAfter:     time.Now().AddDate(10, 0, 0),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		return nil, err
	}
	pin, err := Pin(&key.PublicKey)
	if err != nil {
		return nil, err
	}
	return &Identity{key: key, cert: tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, Pin: pin}, nil
}

// TLS is how the server listens: TLS 1.3 only, and HTTP/1.1, which is what a WebSocket starts from.
func (id *Identity) TLS() *tls.Config {
	return &tls.Config{Certificates: []tls.Certificate{id.cert}, MinVersion: tls.VersionTLS13, NextProtos: []string{"http/1.1"}}
}

// Pin is the name of a public key: the hash of its uncompressed point, in the URL alphabet.
func Pin(pub *ecdsa.PublicKey) (string, error) {
	p, err := pub.ECDH()
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(p.Bytes())
	return b64.EncodeToString(sum[:]), nil
}

// Trust makes the TLS settings of a client that accepts one server only: the one whose key has this pin.
func Trust(pin string) *tls.Config {
	return &tls.Config{
		MinVersion:         tls.VersionTLS13,
		InsecureSkipVerify: true, // the chain proves nothing here. The pin below is the check
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 {
				return errors.New("the server showed no certificate")
			}
			pub, ok := cs.PeerCertificates[0].PublicKey.(*ecdsa.PublicKey)
			if !ok {
				return errors.New("the server's key is of an unknown kind")
			}
			if got, err := Pin(pub); err != nil || got != pin {
				return errors.New("this is not the server the link was made for")
			}
			return nil
		},
	}
}

// Challenge is what a device signs to sign in: the purpose, the server's fresh nonce, and the server's pin, so a
// signature made for one server is of no use at another.
func Challenge(purpose string, nonce []byte, pin string) []byte {
	return []byte("still-connect/1 " + purpose + " " + b64.EncodeToString(nonce) + " " + pin)
}

// Verify reports whether sig is the signature of msg by the device key pub, as a device sends them.
func Verify(pub string, msg []byte, sig string) bool {
	key, err := parsePublic(pub)
	if err != nil {
		return false
	}
	raw, err := b64.DecodeString(sig)
	if err != nil {
		return false
	}
	sum := sha256.Sum256(msg)
	return ecdsa.VerifyASN1(key, sum[:], raw)
}

// ValidPublic reports whether pub is a device key in the form a device sends it.
func ValidPublic(pub string) bool {
	_, err := parsePublic(pub)
	return err == nil
}

func parsePublic(pub string) (*ecdsa.PublicKey, error) {
	raw, err := b64.DecodeString(pub)
	if err != nil {
		return nil, err
	}
	if len(raw) != 65 || raw[0] != 4 {
		return nil, errors.New("not an uncompressed P-256 point")
	}
	return ecdsa.ParseUncompressedPublicKey(elliptic.P256(), raw)
}

// Nonce is fresh random bytes for a challenge.
func Nonce() []byte {
	b := make([]byte, 24)
	rand.Read(b)
	return b
}

// Device is one device's key, as a client holds it. An app keeps its 32 bytes in device.key in its data
// folder, the Mac app by its own code.
type Device struct{ key *ecdsa.PrivateKey }

// DeviceFrom is the key those 32 bytes are.
func DeviceFrom(raw []byte) (*Device, error) {
	key, err := ecdsa.ParseRawPrivateKey(elliptic.P256(), raw)
	if err != nil {
		return nil, err
	}
	return &Device{key}, nil
}

// Bytes are the 32 bytes to keep.
func (d *Device) Bytes() ([]byte, error) { return d.key.Bytes() }

// NewDevice makes a key.
func NewDevice() (*Device, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	return &Device{key}, nil
}

// Public is the half a server stores.
func (d *Device) Public() string {
	p, _ := d.key.PublicKey.ECDH()
	return b64.EncodeToString(p.Bytes())
}

// Sign signs msg the way Verify checks it.
func (d *Device) Sign(msg []byte) string {
	sum := sha256.Sum256(msg)
	sig, _ := ecdsa.SignASN1(rand.Reader, d.key, sum[:])
	return b64.EncodeToString(sig)
}
