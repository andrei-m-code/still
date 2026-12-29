package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Signing in through the browser: only the answer to this very sign-in counts, once, and one can be called off.
func TestBrowserSignIn(t *testing.T) {
	fake := &fakeCloud{t: t, tokens: map[string]bool{}}
	web := httptest.NewServer(fake)
	defer web.Close()
	data := t.TempDir()
	c := newConnector(data, newOutbox())
	defer c.close()
	kept := filepath.Join(data, "cloud.json")
	browser := &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	get := func(at string) (int, string) {
		t.Helper()
		res, err := browser.Get(at)
		if err != nil {
			t.Error(err)
			return 0, ""
		}
		res.Body.Close()
		return res.StatusCode, res.Header.Get("Location")
	}
	// What the page is opened with, and the address its answer goes to.
	opened := func(page string) (q url.Values, back string) {
		u, err := url.Parse(page)
		if err != nil || !strings.HasPrefix(page, web.URL+"/signin/app?") {
			t.Errorf("the browser was sent to %s", page)
		}
		q = u.Query()
		if q.Get("device") == "" || q.Get("state") == "" || q.Get("challenge") == "" {
			t.Errorf("the page lacks something: %s", page)
		}
		fake.mu.Lock()
		fake.challenge = q.Get("challenge")
		fake.mu.Unlock()
		return q, "http://127.0.0.1:" + q.Get("port")
	}
	args := map[string]any{"url": web.URL}

	// A code Still Cloud doesn't take signs nobody in.
	c.browse = func(page string) error {
		q, back := opened(page)
		go get(back + "/signin?code=wrong&state=" + q.Get("state"))
		return nil
	}
	if _, err := asked(t, c, "", "cloud.browser", args); err == nil || !strings.Contains(err.Error(), "expired") {
		t.Fatalf("a wrong code: %v", err)
	}
	if _, err := os.Stat(kept); err == nil {
		t.Fatal("a sign-in that failed was kept")
	}

	// Strangers are turned away while it waits, and then the right answer comes.
	landed := make(chan string, 1)
	c.browse = func(page string) error {
		q, back := opened(page)
		go func() {
			for _, no := range []string{"/", "/signin", "/signin?code=c0de&state=guess", "/signin?state=" + q.Get("state")} {
				if code, _ := get(back + no); code != http.StatusNotFound {
					t.Errorf("%s was answered with %d", no, code)
				}
			}
			_, to := get(back + "/signin?code=c0de&state=" + q.Get("state"))
			landed <- to
		}()
		return nil
	}
	got, err := asked(t, c, "", "cloud.browser", args)
	if err != nil || got["url"] != web.URL || got["account"].(map[string]any)["email"] != "ann@example.com" || got["token"] != nil {
		t.Fatalf("signed in: %v %v", got, err)
	}
	if to := <-landed; to != web.URL+"/done?what=signin" {
		t.Fatalf("the browser ended on %q", to)
	}
	if list, err := asked(t, c, "", "cloud.computers", nil); err != nil || len(list["computers"].([]any)) != 1 {
		t.Fatalf("computers: %v %v", list, err)
	}

	// Called off, it ends without a word, and nothing listens any more.
	port := make(chan string, 1)
	c.browse = func(page string) error {
		_, back := opened(page)
		port <- back
		go c.call("", "cloud.calloff", nil)
		return nil
	}
	if _, err := asked(t, c, "", "cloud.browser", args); err == nil || err.Error() != "" {
		t.Fatalf("called off: %v", err)
	}
	if _, err := browser.Get(<-port + "/signin"); err == nil {
		t.Fatal("it still listens after it was called off")
	}
}
