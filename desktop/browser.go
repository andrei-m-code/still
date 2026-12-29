// Signing in to Still Cloud through the browser, where a password manager, Google and the way to a new account
// are. Still opens Still Cloud's page with a state and the hash of a secret of its own, and listens on a port only
// this computer reaches. Once the person agrees there, the browser brings back a code, good once and for a minute,
// which Still Cloud takes only together with the secret. native/BrowserSignIn.swift does the same.
package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

// browserPatience is how long the browser may take.
const browserPatience = 10 * time.Minute

// errCalledOff ends a wait the person called off, or began anew. The page says nothing of it.
var errCalledOff = errors.New("")

func random() string {
	b := make([]byte, 32)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// cloudBrowser opens Still Cloud's page in the browser, waits for its answer and signs this computer in with it.
func (c *connector) cloudBrowser(raw json.RawMessage) (any, error) {
	var a struct{ URL string }
	_ = json.Unmarshal(raw, &a)
	u, err := cloudURL(a.URL)
	if err != nil {
		return nil, err
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, errors.New("Still can’t listen for the browser’s answer.")
	}
	ctx, stop := context.WithTimeout(context.Background(), browserPatience)
	defer stop()
	c.waitFor(stop) // the one before is called off

	state, verifier := random(), random()
	type signedIn struct {
		v   any
		err error
	}
	came, done := make(chan string, 1), make(chan signedIn, 1)
	srv := &http.Server{ReadHeaderTimeout: 10 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		// Whatever isn't the answer to this very sign-in is turned away, and the wait goes on.
		if r.Method != http.MethodGet || r.URL.Path != "/signin" || q.Get("state") != state || q.Get("code") == "" {
			http.NotFound(w, r)
			return
		}
		select {
		case came <- q.Get("code"):
		default: // one answer
			http.NotFound(w, r)
			return
		}
		v, err := c.enter(u, "/app/token", map[string]string{"code": q.Get("code"), "verifier": verifier})
		w.Header().Set("Cache-Control", "no-store")
		if err != nil {
			fmt.Fprintln(w, "That didn’t work. Go back to Still and press Sign In again.")
		} else {
			http.Redirect(w, r, u.String()+"/done?what=signin", http.StatusSeeOther)
		}
		done <- signedIn{v, err}
	})}
	go srv.Serve(l)
	defer func() { // the browser gets its answer first
		end, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		srv.Shutdown(end)
	}()

	proof := sha256.Sum256([]byte(verifier))
	page := u.JoinPath("/signin/app")
	page.RawQuery = url.Values{"challenge": {base64.RawURLEncoding.EncodeToString(proof[:])}, "state": {state},
		"device": {computerName()}, "port": {strconv.Itoa(l.Addr().(*net.TCPAddr).Port)}}.Encode()
	if err := c.browse(page.String()); err != nil {
		return nil, errors.New("Still couldn’t open your browser.")
	}
	select {
	case in := <-done:
		return in.v, in.err
	case <-ctx.Done():
		if len(came) > 0 { // it was answered at the last moment
			in := <-done
			return in.v, in.err
		}
		if ctx.Err() == context.DeadlineExceeded {
			return nil, errors.New("The browser didn’t answer. Try again.")
		}
		return nil, errCalledOff
	}
}

// waitFor makes stop what calls off the wait for the browser, and calls off the one before.
func (c *connector) waitFor(stop context.CancelFunc) {
	c.cloudMu.Lock()
	before := c.callOff
	c.callOff = stop
	c.cloudMu.Unlock()
	if before != nil {
		before()
	}
}
