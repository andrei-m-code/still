// Still Cloud from the app's side, against a stand-in for it: one account, one computer, and behind the computer
// what its own server says to whoever Still Cloud passes on.
package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/andrei-m-code/still/shared/keys"
	"github.com/andrei-m-code/still/shared/wire"
	"github.com/andrei-m-code/still/shared/ws"
)

// fakeCloud answers what an app asks Still Cloud, and stands in for the computer's server too.
type fakeCloud struct {
	t   *testing.T
	pin string // the key of the computer's server, as it shows it

	mu        sync.Mutex
	tokens    map[string]bool
	offline   bool   // the computer is off
	free      bool   // it costs nothing now
	mark      string // what it calls the list of computers, "" as before it had a name for it
	old       bool   // its server knows nothing of Still Cloud
	signouts  int
	challenge string   // of the browser sign-in under way
	devices   []string // who its server let in, by the name they gave
	heard     []string // the copies that said they are in use
	apps      []string // what it was told by a connection that then said it is the app
}

const (
	fakeComputer = "c0mputer1"
	fakeNonce    = "bm9uY2Utbm9uY2Utbm9uY2U" // "nonce-nonce-nonce"
)

func (f *fakeCloud) holds(r *http.Request) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.tokens[strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")]
}

func (f *fakeCloud) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	say := func(status int, v any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		json.NewEncoder(w).Encode(v)
	}
	account := map[string]any{"id": "a1", "name": "Ann", "email": "ann@example.com", "standing": "trial", "may": true, "left": 3}
	switch r.Method + " " + r.URL.Path {
	case "POST /app/here":
		var in map[string]string
		json.NewDecoder(r.Body).Decode(&in)
		f.mu.Lock()
		f.heard = append(f.heard, in["id"]+" "+in["os"]+" "+in["version"]+" "+r.Header.Get("Authorization"))
		f.mu.Unlock()
		say(http.StatusOK, map[string]any{})
	case "GET /app/offer":
		f.mu.Lock()
		free := f.free
		f.mu.Unlock()
		if free {
			say(http.StatusOK, map[string]any{"free": true, "trial": "", "price": ""})
			return
		}
		say(http.StatusOK, map[string]string{"trial": "7 days", "price": "$2 a month"}) // as one from before it said free
	case "POST /app/signin":
		var in struct{ Email, Password, Device string }
		json.NewDecoder(r.Body).Decode(&in)
		if in.Email != "ann@example.com" || in.Password != "right" || in.Device == "" {
			say(http.StatusUnauthorized, map[string]string{"error": "That email and password don’t match."})
			return
		}
		f.mu.Lock()
		token := fmt.Sprintf("token-%d", len(f.tokens)+1)
		f.tokens[token] = true
		f.mu.Unlock()
		say(http.StatusOK, map[string]any{"token": token, "account": account})
	case "POST /app/token": // what the browser brought back, with the secret behind the challenge its page was opened with
		var in struct{ Code, Verifier string }
		json.NewDecoder(r.Body).Decode(&in)
		sum := sha256.Sum256([]byte(in.Verifier))
		f.mu.Lock()
		ok := in.Code == "c0de" && f.challenge != "" && base64.RawURLEncoding.EncodeToString(sum[:]) == f.challenge
		token := fmt.Sprintf("token-%d", len(f.tokens)+1)
		if ok {
			f.tokens[token] = true
		}
		f.mu.Unlock()
		if !ok {
			say(http.StatusUnauthorized, map[string]string{"error": "That sign-in has expired. Try again."})
			return
		}
		say(http.StatusOK, map[string]any{"token": token, "account": account})
	case "POST /app/signout":
		f.mu.Lock()
		delete(f.tokens, strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
		f.signouts++
		f.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	case "GET /app/computers":
		if !f.holds(r) {
			say(http.StatusUnauthorized, map[string]string{"error": "Sign in first."})
			return
		}
		f.mu.Lock()
		on := !f.offline
		mark := f.mark
		f.mu.Unlock()
		list := map[string]any{"account": account,
			"computers": []map[string]any{{"id": fakeComputer, "name": "Studio", "os": "linux", "online": on, "summary": "Online"}}}
		if mark != "" {
			list["at"] = mark
		}
		say(http.StatusOK, list)
	case "GET /app/changes": // held until the list is another
		if !f.holds(r) {
			say(http.StatusUnauthorized, map[string]string{"error": "Sign in first."})
			return
		}
		for r.Context().Err() == nil {
			f.mu.Lock()
			mark := f.mark
			f.mu.Unlock()
			if mark != r.URL.Query().Get("since") {
				say(http.StatusOK, map[string]any{"at": mark})
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
	case "GET /app/c/" + fakeComputer + "/":
		f.mu.Lock()
		off := f.offline
		f.mu.Unlock()
		switch {
		case !f.holds(r):
			http.Error(w, "Sign in first.", http.StatusUnauthorized)
		case off:
			http.Error(w, "This computer is offline.", http.StatusServiceUnavailable)
		default:
			f.computer(w, r)
		}
	default:
		http.NotFound(w, r)
	}
}

// computer is the computer's own server on a connection Still Cloud passed on.
func (f *fakeCloud) computer(w http.ResponseWriter, r *http.Request) {
	conn, err := ws.Accept(w, r)
	if err != nil {
		return
	}
	defer conn.Close(ws.CloseNormal)
	send := func(typ byte, v any) {
		body, _ := json.Marshal(v)
		conn.Write(wire.Append(nil, wire.Frame{Channel: wire.Control, Type: typ, Payload: body}))
	}
	hello := map[string]any{"v": 1, "name": "studio", "pin": f.pin, "nonce": fakeNonce, "version": "test", "os": "linux", "cloud": "Ann"}
	f.mu.Lock()
	if f.old {
		delete(hello, "cloud")
	}
	f.mu.Unlock()
	data, _ := json.Marshal(hello)
	send(wire.Event, wire.Ev{Name: "hello", Data: data})
	in := false
	for {
		msg, err := conn.Read()
		if err != nil {
			return
		}
		wire.Each(msg, func(fr wire.Frame) error {
			var q wire.Req
			if fr.Channel != wire.Control || fr.Type != wire.Request || json.Unmarshal(fr.Payload, &q) != nil {
				return nil
			}
			no := func(code, words string) { send(wire.Reply, wire.Rep{ID: q.ID, Error: wire.Errorf(code, words)}) }
			yes := func(v any) {
				raw, _ := json.Marshal(v)
				send(wire.Reply, wire.Rep{ID: q.ID, Result: raw})
			}
			switch {
			case q.Method == "cloud":
				var a struct{ Device, Key, Sig string }
				json.Unmarshal(q.Args, &a)
				nonce, _ := base64.RawURLEncoding.DecodeString(fakeNonce)
				if a.Device == "" || !keys.Verify(a.Key, keys.Challenge("signin", nonce, f.pin), a.Sig) {
					no(wire.ErrSignIn, "That signature isn’t this device’s.")
					return nil
				}
				f.mu.Lock()
				f.devices = append(f.devices, a.Device)
				f.mu.Unlock()
				in = true
				yes(map[string]string{"person": "p-ann", "device": "d-1"})
			case !in:
				no(wire.ErrSignIn, "Sign in first.")
			case q.Method == "state.sync":
				yes(map[string]any{"full": true, "rev": 1})
			case q.Method == "presence.set" || q.Method == "app.here":
				f.mu.Lock()
				f.apps = append(f.apps, q.Method+" "+string(q.Args))
				f.mu.Unlock()
				yes(struct{}{})
			default:
				no(wire.ErrBadRequest, "No such request.")
			}
			return nil
		})
	}
}

func TestStillCloud(t *testing.T) {
	pin := strings.Repeat("P", 43)
	fake := &fakeCloud{t: t, pin: pin, tokens: map[string]bool{}}
	web := httptest.NewServer(fake)
	defer web.Close()

	data := t.TempDir()
	out := newOutbox()
	shown := newPage(out)
	c := newConnector(data, out)
	defer c.close()
	kept := filepath.Join(data, "cloud.json")
	must := func(c *connector, host, m string, args map[string]any) map[string]any {
		t.Helper()
		got, err := asked(t, c, host, m, args)
		if err != nil {
			t.Fatalf("%s: %v", m, err)
		}
		return got
	}
	refused := func(c *connector, host, m string, args map[string]any, words string) {
		t.Helper()
		if _, err := asked(t, c, host, m, args); err == nil || !strings.Contains(err.Error(), words) {
			t.Fatalf("%s: wanted %q, got %v", m, words, err)
		}
	}
	signIn := map[string]any{"url": web.URL + "/", "email": "ann@example.com", "password": "right"}

	// Signed out, there is nothing to list and no way to a computer.
	if got := must(c, "", "cloud.computers", nil); got != nil {
		t.Fatalf("signed out, computers are %v", got)
	}
	refused(c, fakeComputer, "connect.open", map[string]any{"cloud": true}, "Sign in to Still Cloud first")

	// What it offers is said to anyone.
	if got := must(c, "", "cloud.offer", map[string]any{"url": web.URL}); got["trial"] != "7 days" || got["price"] != "$2 a month" || got["free"] != false {
		t.Fatalf("the offer is %v", got)
	}
	fake.mu.Lock()
	fake.free = true
	fake.mu.Unlock()
	if got := must(c, "", "cloud.offer", map[string]any{"url": web.URL}); got["free"] != true || got["trial"] != "" || got["price"] != "" {
		t.Fatalf("the offer while it is free is %v", got)
	}
	refused(c, "", "cloud.offer", map[string]any{"url": "http://example.com"}, "starts with https://")

	// It says that it is in use, and a hidden copy says so to nobody else's Still Cloud.
	word := map[string]any{"url": web.URL, "id": "one", "os": "linux", "version": "1.2.3"}
	raw, _ := json.Marshal(word)
	if said, _ := c.call("", "cloud.here", raw); said != true {
		t.Fatalf("that it is in use came to %v", said)
	}
	if said, _ := c.cloudHere([]byte(`{"url": "https://127.0.0.1:1", "id": "one"}`), true); said != false {
		t.Fatal("a hidden copy is counted")
	}
	fake.mu.Lock()
	if len(fake.heard) != 1 || fake.heard[0] != "one linux 1.2.3 " {
		t.Fatalf("heard %q", fake.heard)
	}
	fake.mu.Unlock()

	// Signing in: the address has to be safe to send a password to, and what Still Cloud says is passed on.
	refused(c, "", "cloud.signin", map[string]any{"url": "http://example.com", "email": "a", "password": "b"}, "starts with https://")
	refused(c, "", "cloud.signin", map[string]any{"url": web.URL, "email": "ann@example.com", "password": "wrong"}, "don’t match")
	if _, err := os.Stat(kept); err == nil {
		t.Fatal("a sign-in that failed was kept")
	}
	got := must(c, "", "cloud.signin", signIn)
	if got["url"] != web.URL || got["account"].(map[string]any)["email"] != "ann@example.com" || got["token"] != nil {
		t.Fatalf("signed in: %v", got)
	}
	if st, err := os.Stat(kept); err != nil {
		t.Fatal(err)
	} else if runtime.GOOS != "windows" && st.Mode().Perm() != 0o600 {
		t.Fatalf("the sign-in is kept with mode %v", st.Mode().Perm())
	}
	list := must(c, "", "cloud.computers", nil)
	if list["url"] != web.URL || len(list["computers"].([]any)) != 1 || list["account"].(map[string]any)["may"] != true {
		t.Fatalf("computers: %v", list)
	}
	if _, has := list["at"]; has {
		t.Fatalf("a Still Cloud from before its list had a mark: %v", list)
	}

	// Still Cloud says when the list changes: the request waits until it does.
	fake.mu.Lock()
	fake.mark = "a1"
	fake.mu.Unlock()
	if list := must(c, "", "cloud.computers", nil); list["at"] != "a1" {
		t.Fatalf("the mark of the list: %v", list)
	}
	news := make(chan any, 1)
	go func() {
		got, err := c.call("", "cloud.changes", json.RawMessage(`{"since":"a1"}`))
		if err != nil {
			got = err
		}
		news <- got
	}()
	select {
	case got := <-news:
		t.Fatalf("answered with nothing new: %v", got)
	case <-time.After(60 * time.Millisecond):
	}
	fake.mu.Lock()
	fake.mark = "b2 & more" // whatever it calls it, it comes back as it was
	fake.mu.Unlock()
	select {
	case got := <-news:
		if raw, _ := json.Marshal(got); string(raw) != `{"at":"b2 \u0026 more"}` {
			t.Fatalf("the news: %s", raw)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the news never came")
	}
	if got := must(c, "", "cloud.changes", map[string]any{"since": "a1"}); got["at"] != "b2 & more" {
		t.Fatalf("behind already: %v", got)
	}

	// A computer of the account is reached through Still Cloud, and its server lets this computer in.
	up := fmt.Sprintf(`__still.remote("%s","up",`, fakeComputer)
	host := must(c, fakeComputer, "connect.open", map[string]any{"cloud": true})
	if host["id"] != fakeComputer || host["pin"] != pin || host["device"] != "d-1" || host["person"] != "p-ann" || host["name"] != "studio" {
		t.Fatalf("opened: %v", host)
	}
	await(t, "the page to hear the computer is up", func() bool { return shown.count(up) == 1 })
	fake.mu.Lock()
	if len(fake.devices) != 1 || fake.devices[0] != computerName() {
		t.Fatalf("the computer let in %v", fake.devices)
	}
	fake.mu.Unlock()
	if state := must(c, fakeComputer, "state.sync", map[string]any{"rev": 0}); state["full"] != true {
		t.Fatalf("state.sync: %v", state)
	}
	// Asked again by a page that started over, it says so again and connects no second time.
	must(c, fakeComputer, "connect.open", map[string]any{"cloud": true})
	await(t, "the page to hear it again", func() bool { return shown.count(up) == 2 })
	fake.mu.Lock()
	if len(fake.devices) != 1 {
		t.Fatalf("connected %d times", len(fake.devices))
	}
	fake.mu.Unlock()

	// The app, closed and opened again, is still signed in.
	out2 := newOutbox()
	newPage(out2)
	again := newConnector(data, out2)
	if list := must(again, "", "cloud.computers", nil); list["url"] != web.URL {
		t.Fatalf("after a restart: %v", list)
	}
	must(again, fakeComputer, "connect.open", map[string]any{"cloud": true})
	again.close()

	// A computer that is off answers with Still Cloud's words, and one whose server is too old says that.
	c.forget(fakeComputer)
	fake.mu.Lock()
	fake.offline = true
	fake.mu.Unlock()
	refused(c, fakeComputer, "connect.open", map[string]any{"cloud": true}, "This computer is offline.")
	c.forget(fakeComputer)
	fake.mu.Lock()
	fake.offline, fake.old = false, true
	fake.mu.Unlock()
	refused(c, fakeComputer, "connect.open", map[string]any{"cloud": true}, "older than Still Cloud")
	c.forget(fakeComputer)
	fake.mu.Lock()
	fake.old = false
	fake.mu.Unlock()

	// Signing out lets go of the account's computers and of the sign-in.
	must(c, fakeComputer, "connect.open", map[string]any{"cloud": true})
	down := fmt.Sprintf(`__still.remote("%s","down",`, fakeComputer)
	before := shown.count(down)
	if _, err := c.call("", "cloud.signout", nil); err != nil {
		t.Fatal(err)
	}
	await(t, "the page to hear the computer is gone", func() bool { return shown.count(down) == before+1 })
	await(t, "Still Cloud to hear of the sign-out", func() bool {
		fake.mu.Lock()
		defer fake.mu.Unlock()
		return fake.signouts == 1
	})
	if _, err := os.Stat(kept); err == nil {
		t.Fatal("signed out, the sign-in is still kept")
	}
	if got := must(c, "", "cloud.computers", nil); got != nil {
		t.Fatalf("signed out, computers are %v", got)
	}

	// A sign-in Still Cloud no longer takes is forgotten, with the computers it reached.
	must(c, "", "cloud.signin", signIn)
	must(c, fakeComputer, "connect.open", map[string]any{"cloud": true})
	before = shown.count(down)
	fake.mu.Lock()
	clear(fake.tokens)
	fake.mu.Unlock()
	if got := must(c, "", "cloud.computers", nil); got != nil {
		t.Fatalf("with a token that is no good, computers are %v", got)
	}
	await(t, "the page to hear the computer is gone", func() bool { return shown.count(down) == before+1 })
	if _, err := os.Stat(kept); err == nil {
		t.Fatal("a sign-in that is no good is still kept")
	}
}
