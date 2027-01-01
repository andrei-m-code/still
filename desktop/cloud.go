// Still Cloud: the account this computer is signed in to, whose computers come to the page as servers. The
// sign-in is kept here (cloud.json in the data folder, for its user only) and is never handed to the page, as
// native/Connect.swift keeps it. A computer is reached at wss://<cloud>/app/c/<computer>/, with Still Cloud's own
// certificate, and its server lets this computer in on the account's word.
package main

import (
	"bytes"
	"cmp"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/andrei-m-code/still/shared/ws"
)

// cloudAt is a sign-in to Still Cloud: where it is, and the token it gave this computer.
type cloudAt struct {
	URL   string `json:"url"`
	Token string `json:"token"`
}

var (
	errCloudAway  = errors.New("Still Cloud can’t be reached.")
	errNoComputer = errors.New("The computer can’t be reached through Still Cloud.")
	cloudWeb      = &http.Client{}
)

const tooOld = "The server on that computer is older than Still Cloud. Update it."

// cloudURL is Still Cloud's address: https, or plain http to this computer alone (a try-out).
func cloudURL(text string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimRight(text, "/"))
	if err != nil || u.Hostname() == "" || u.User != nil {
		return nil, errors.New("Still Cloud’s address starts with https://")
	}
	here := u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback()
	if u.Scheme != "https" && !(u.Scheme == "http" && here) {
		return nil, errors.New("Still Cloud’s address starts with https://")
	}
	return &url.URL{Scheme: u.Scheme, Host: u.Host}, nil
}

// signedIn is the sign-in that is kept, or nil.
func (c *connector) signedIn() *cloudAt {
	c.cloudMu.Lock()
	defer c.cloudMu.Unlock()
	if !c.cloudRead {
		c.cloudRead = true
		var at cloudAt
		if raw, err := os.ReadFile(filepath.Join(c.data, "cloud.json")); err == nil && json.Unmarshal(raw, &at) == nil && at.Token != "" {
			if _, err := cloudURL(at.URL); err == nil {
				c.cloud = &at
			}
		}
	}
	return c.cloud
}

// keep saves a sign-in, or with nil forgets the one there is.
func (c *connector) keep(at *cloudAt) error {
	c.cloudMu.Lock()
	defer c.cloudMu.Unlock()
	c.cloud, c.cloudRead = at, true
	path := filepath.Join(c.data, "cloud.json")
	if at == nil {
		os.Remove(path)
		return nil
	}
	raw, _ := json.Marshal(at)
	if err := os.MkdirAll(c.data, 0o700); err != nil {
		return err
	}
	return writeMine(path, raw)
}

// askCloud asks Still Cloud one thing and returns the status with the answer's fields.
func askCloud(base, token, path string, post any) (int, map[string]json.RawMessage, error) {
	return askCloudFor(15*time.Second, base, token, path, post)
}

func askCloudFor(within time.Duration, base, token, path string, post any) (int, map[string]json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(context.Background(), within)
	defer cancel()
	method, body := http.MethodGet, io.Reader(nil)
	if post != nil {
		raw, _ := json.Marshal(post)
		method, body = http.MethodPost, bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, base+path, body)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Accept", "application/json")
	if post != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := cloudWeb.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	var out map[string]json.RawMessage
	_ = json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&out)
	return res.StatusCode, out, nil
}

// cloudSignIn signs this computer in to an account. The password goes there once; the token is what stays.
func (c *connector) cloudSignIn(raw json.RawMessage) (any, error) {
	var a struct{ URL, Email, Password string }
	_ = json.Unmarshal(raw, &a)
	u, err := cloudURL(a.URL)
	if err != nil {
		return nil, err
	}
	return c.enter(u, "/app/signin", map[string]string{"email": a.Email, "password": a.Password, "device": computerName()})
}

// cloudOffer is how long Still Cloud is free and what it costs then, as it says to anyone: nobody has to be signed in.
func (c *connector) cloudOffer(raw json.RawMessage) (any, error) {
	u, err := cloudURL(arg[struct{ URL string }](raw).URL)
	if err != nil {
		return nil, err
	}
	code, out, err := askCloud(u.String(), "", "/app/offer", nil)
	if err != nil || code != http.StatusOK {
		return nil, errCloudAway
	}
	var trial, price string
	var free bool
	_ = json.Unmarshal(out["trial"], &trial)
	_ = json.Unmarshal(out["price"], &price)
	_ = json.Unmarshal(out["free"], &free)
	return map[string]any{"trial": trial, "price": price, "free": free}, nil
}

// cloudHere says that this copy of Still is in use, by the id it goes by and by the account when it is signed in. A
// hidden test copy says it to nobody but a Still Cloud on this computer.
func (c *connector) cloudHere(raw json.RawMessage, test bool) (any, error) {
	a := arg[struct{ URL, ID, OS, Version string }](raw)
	token := ""
	if at := c.signedIn(); at != nil {
		a.URL, token = at.URL, at.Token
	}
	u, err := cloudURL(a.URL)
	if err != nil || test && u.Scheme != "http" {
		return false, nil
	}
	code, _, err := askCloud(u.String(), token, "/app/here", map[string]string{"id": a.ID, "os": a.OS, "version": a.Version})
	return err == nil && code == http.StatusOK, nil
}

// enter takes what proves who someone is to Still Cloud, and keeps the token it gives.
func (c *connector) enter(u *url.URL, path string, proof map[string]string) (any, error) {
	code, out, err := askCloud(u.String(), "", path, proof)
	if err != nil {
		return nil, errors.New("Still Cloud can’t be reached at " + u.Hostname() + ".")
	}
	var token, said string
	_ = json.Unmarshal(out["token"], &token)
	_ = json.Unmarshal(out["error"], &said)
	if code != http.StatusOK || token == "" {
		if said == "" {
			said = "Still Cloud didn’t take the sign-in."
		}
		return nil, errors.New(said)
	}
	c.leaveCloud() // the computers of whoever was signed in before
	if err := c.keep(&cloudAt{URL: u.String(), Token: token}); err != nil {
		return nil, err
	}
	return map[string]any{"url": u.String(), "account": out["account"]}, nil
}

// serveEarly starts this computer's server as Still opens, without waiting for the page to ask Still Cloud for
// the computers.
func (c *connector) serveEarly() {
	if at := c.signedIn(); at != nil {
		go c.server.early(at.URL, mark(at.Token))
	}
}

// cloudComputers lists the account's computers as Still Cloud has them now: nothing (null) when nobody is
// signed in, or when Still Cloud no longer takes the sign-in.
func (c *connector) cloudComputers() (any, error) {
	at := c.signedIn()
	if at == nil {
		return nil, nil
	}
	id := c.server.computer() // read first: one linked while Still Cloud answers isn't in that answer
	code, out, err := askCloud(at.URL, at.Token, "/app/computers", nil)
	switch {
	case err != nil:
		return nil, errCloudAway
	case c.signedIn() != at: // signed out meanwhile
		return nil, nil
	case code == http.StatusUnauthorized:
		c.leaveCloud()
		return nil, c.keep(nil)
	case code != http.StatusOK:
		return nil, errCloudAway
	}
	// Linked to this account, this computer's server runs while Still does. Taken off it, or another's, it doesn't.
	if id != "" {
		var list []struct{ ID string }
		_ = json.Unmarshal(out["computers"], &list)
		if slices.ContainsFunc(list, func(x struct{ ID string }) bool { return x.ID == id }) {
			c.server.note(mark(at.Token))
			go c.server.start(at.URL)
		} else {
			c.server.note("")
			go c.server.leave(true)
		}
	}
	list := map[string]any{"url": at.URL, "account": out["account"], "computers": out["computers"], "here": c.server.here()}
	if mark := out["at"]; mark != nil { // Still Cloud from before cloudChanges has none
		list["at"] = mark
	}
	return list, nil
}

// cloudChanges waits for Still Cloud to say that the list of computers is no longer the one marked since. It holds the
// request for up to 25 seconds, and then answers with the mark the list still has.
func (c *connector) cloudChanges(since string) (any, error) {
	at := c.signedIn()
	if at == nil {
		return nil, nil
	}
	code, out, err := askCloudFor(35*time.Second, at.URL, at.Token, "/app/changes?since="+url.QueryEscape(since), nil)
	if err != nil || code != http.StatusOK {
		return nil, errCloudAway
	}
	return map[string]any{"at": out["at"]}, nil
}

// cloudLink links this computer to the account that is signed in, and brings it online.
func (c *connector) cloudLink() (any, error) {
	at := c.signedIn()
	if at == nil {
		return nil, errors.New("Sign in to Still Cloud first.")
	}
	code, out, err := askCloud(at.URL, at.Token, "/app/computers", struct{}{})
	if err != nil {
		return nil, errCloudAway
	}
	var link, said string
	_ = json.Unmarshal(out["link"], &link)
	_ = json.Unmarshal(out["error"], &said)
	if code != http.StatusOK || !strings.HasPrefix(link, at.URL+"/link/") {
		return nil, errors.New(cmp.Or(said, "Still Cloud didn’t link this computer."))
	}
	if err := c.server.link(link, computerName(), at.URL); err != nil {
		return nil, err
	}
	return c.server.here(), nil
}

// cloudUnlink takes any owned computer off the account. A blank id means this computer.
func (c *connector) cloudUnlink(id string) (any, error) {
	at := c.signedIn()
	if id == "" {
		id = c.server.computer()
	}
	if at == nil || id == "" {
		return nil, errors.New("Sign in to Still Cloud first.")
	}
	if code, _, err := askCloud(at.URL, at.Token, "/app/computers/"+url.PathEscape(id)+"/remove", struct{}{}); err != nil || code != http.StatusOK {
		return nil, errCloudAway
	}
	if id == c.server.computer() {
		c.server.forget()
	}
	return true, nil
}

// cloudContacts lists previous invitation addresses, or removes one suggestion without changing access.
func (c *connector) cloudContacts(email string) (any, error) {
	at := c.signedIn()
	if at == nil {
		return nil, errors.New("Sign in to Still Cloud first.")
	}
	path := "/app/contacts"
	var body any
	if email != "" {
		path, body = path+"/remove", map[string]string{"email": email}
	}
	code, out, err := askCloud(at.URL, at.Token, path, body)
	if err != nil || code != http.StatusOK {
		return nil, errCloudAway
	}
	return out, nil
}

// cloudShare switches sharing this computer off, or on again.
func (c *connector) cloudShare(on bool) (any, error) {
	at := c.signedIn()
	if at == nil || c.server.computer() == "" {
		return nil, errors.New("Sign in to Still Cloud first.")
	}
	if err := c.server.share(on, at.URL); err != nil {
		return nil, err
	}
	return c.server.here(), nil
}

// cloudPeople changes who may open a computer of the account: invite someone by email to the computer id, or pause
// (on) or remove the person id. And what that computer is called (rename).
func (c *connector) cloudPeople(act, id, email, name string, on bool) (any, error) {
	at := c.signedIn()
	if at == nil {
		return nil, errors.New("Sign in to Still Cloud first.")
	}
	var path string
	var body any = map[string]bool{"on": on}
	switch act {
	case "invite":
		path, body = "/app/computers/"+url.PathEscape(id)+"/invite", map[string]string{"email": email}
	case "rename":
		path, body = "/app/computers/"+url.PathEscape(id)+"/rename", map[string]string{"name": name}
	case "pause", "remove":
		path = "/app/people/" + url.PathEscape(id) + "/" + act
	default:
		return nil, errors.New("Bad request")
	}
	code, out, err := askCloud(at.URL, at.Token, path, body)
	if err != nil {
		return nil, errCloudAway
	}
	if code != http.StatusOK {
		var said string
		_ = json.Unmarshal(out["error"], &said)
		return nil, errors.New(cmp.Or(said, errCloudAway.Error()))
	}
	return out, nil
}

func (c *connector) cloudSignOut() (any, error) {
	if at := c.signedIn(); at != nil {
		go askCloud(at.URL, at.Token, "/app/signout", struct{}{})
	}
	c.leaveCloud()
	return true, c.keep(nil)
}

// leaveCloud lets go of every computer that is reached through Still Cloud, and takes this one offline.
func (c *connector) leaveCloud() {
	c.server.note("")
	go c.server.leave(true)
	c.mu.Lock()
	var ids []string
	for id, l := range c.links {
		if l.through != nil {
			ids = append(ids, id)
		}
	}
	c.mu.Unlock()
	for _, id := range ids {
		c.forget(id)
	}
}

// openComputer connects to a computer of the account, through Still Cloud, and stays connected.
func (c *connector) openComputer(id string) (any, error) {
	at := c.signedIn()
	if at == nil {
		return nil, errors.New("Sign in to Still Cloud first.")
	}
	plain := func(r rune) bool {
		return r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_'
	}
	if id == "" || len(id) > 64 || strings.IndexFunc(id, func(r rune) bool { return !plain(r) }) >= 0 {
		return nil, errors.New("Bad request")
	}
	c.mu.Lock()
	if old := c.links[id]; old != nil && old.through != at { // another sign-in since
		c.mu.Unlock()
		c.forget(id)
		c.mu.Lock()
	}
	l := c.links[id]
	if l == nil {
		l = c.link(id, []string{})
		l.through, l.key = at, ""
	}
	l.wanted = true
	was, d := l.up, l.describe()
	c.mu.Unlock()
	if was { // a page that started over hasn't heard it
		c.tell("remote", id, "up", d)
		return d, nil
	}
	if err := l.wait(true); err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return l.describe(), nil
}

// dial asks Still Cloud for a connection to one of the account's computers.
func (at *cloudAt) dial(ctx context.Context, computer string) (*ws.Conn, error) {
	u, err := cloudURL(at.URL)
	if err != nil {
		return nil, err
	}
	addr := u.Host
	if u.Port() == "" {
		addr = net.JoinHostPort(u.Hostname(), map[bool]string{true: "443", false: "80"}[u.Scheme == "https"])
	}
	conn, err := (&net.Dialer{}).DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, errNoComputer
	}
	if u.Scheme == "https" {
		// Still Cloud shows a certificate like any website's, which the system's roots vouch for.
		secure := tls.Client(conn, &tls.Config{ServerName: u.Hostname(), MinVersion: tls.VersionTLS12})
		if err := secure.HandshakeContext(ctx); err != nil {
			conn.Close()
			return nil, errNoComputer
		}
		conn = secure
	}
	w, err := ws.Client(ctx, conn, u.Host, "/app/c/"+computer+"/", http.Header{"Authorization": {"Bearer " + at.Token}})
	var no *ws.Refused
	if errors.As(err, &no) && strings.TrimSpace(no.Text) != "" {
		return nil, errors.New(strings.TrimSpace(no.Text)) // "This computer is offline.", say
	}
	if err != nil {
		return nil, errNoComputer
	}
	return w, nil
}
