package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/andrei-m-code/still/shared/client"
	"github.com/andrei-m-code/still/shared/invite"
	"github.com/andrei-m-code/still/shared/keys"
	"github.com/andrei-m-code/still/shared/runs"
)

// noWindow is a Still with no window in folders of its own, with the worker that is built and stand-ins for the
// agents: each writes down what it was started with, and stays.
type noWindow struct {
	*host
	t    *testing.T
	bin  string // where the stand-ins are
	work string // a folder sessions work in
}

func newNoWindow(t *testing.T) *noWindow {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("a Still with no window is Linux's")
	}
	worker := os.Getenv("STILL_WORKER")
	if worker == "" {
		worker, _ = filepath.Abs("../build/still-session")
	}
	if !runs.Executable(worker) {
		t.Skip("still-session is not built: build it, or set STILL_WORKER")
	}
	h := fixture(t, map[string]string{".claude/projects/x/c-kept.jsonl": "{}\n"})
	dir, err := os.MkdirTemp(shortTemp(), "still-n-")
	if err != nil {
		t.Fatal(err)
	}
	n := &noWindow{host: h, t: t, bin: filepath.Join(dir, "bin"), work: filepath.Join(dir, "work")}
	h.data, h.shell = filepath.Join(dir, "data"), "/bin/sh"
	for _, d := range []string{n.bin, n.work, h.data} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	for _, agent := range []string{"claude", "codex", "agy"} {
		script := "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$0.args\"\nexec sleep 300\n"
		if err := os.WriteFile(filepath.Join(n.bin, agent), []byte(script), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	was := agentAt
	agentAt = func(_ *host, name string) string { return filepath.Join(n.bin, name) }
	if h.runs, err = runs.New(filepath.Join(h.data, "runs"), worker); err != nil {
		t.Fatal(err)
	}
	h.remote = newConnector(h.data, newOutbox())
	t.Cleanup(func() {
		agentAt = was
		h.remote.close()
		h.runs.KillAll()
		for i := 0; i < 50 && os.RemoveAll(dir) != nil; i++ {
			time.Sleep(100 * time.Millisecond)
		}
	})
	return n
}

// put saves a workspace as the page would have.
func (n *noWindow) put(ws string) {
	n.t.Helper()
	if err := os.WriteFile(n.workspace(), []byte(strings.ReplaceAll(ws, "WORK", n.work)), 0o600); err != nil {
		n.t.Fatal(err)
	}
}

func (n *noWindow) raw() string {
	raw, _ := os.ReadFile(n.workspace())
	return string(raw)
}

// session is one as it is saved now.
func (n *noWindow) session(id string) map[string]any {
	n.t.Helper()
	return object(object(parsed(n.t, n.raw())["sessions"])[id])
}

// status is how a session's last run stands with its worker.
func (n *noWindow) status(id string) string {
	rec := lastRun(n.session(id))
	if rec == nil {
		return "never"
	}
	return n.runs.Status(text(rec["id"])).S
}

// args is what an agent's stand-in was last started with, once it has said.
func (n *noWindow) args(agent string) []string {
	n.t.Helper()
	file := filepath.Join(n.bin, agent+".args")
	soon(n.t, 10*time.Second, agent+" starts", func() bool { _, err := os.Stat(file); return err == nil })
	time.Sleep(50 * time.Millisecond) // written whole
	raw, _ := os.ReadFile(file)
	os.Remove(file)
	return strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n")
}

func (n *noWindow) ask(a asking) error {
	return n.inWorkspace(func(k *absent) error { return k.asked(a) })
}

func (n *noWindow) runsOf(id string) int { return len(objects(n.session(id)["runs"])) }

// What was running when the computer went down comes back with nobody there, and nothing else does.
func TestSessionsComeBackWithNoWindow(t *testing.T) {
	n := newNoWindow(t)
	n.put(`{"v":1,"big":12345678901234567890,"keep":{"a":1.50,"b":"<&>"},"settings":{"theme":"system","hide":["usage.claude.session","usage.claude.week"],"claudeTheme":false,"claudeHooks":false},
	"sessions":{
		"shellcutoff1":{"kind":"shell","name":"sh","cwd":"WORK","runs":[{"id":"oldrun000001","started":1}]},
		"proccutoff01":{"kind":"process","name":"dev","cwd":"WORK","command":"sleep 300","runs":[{"id":"oldrun000002","started":1}],"tasks":[{"id":"t","state":"running"}]},
		"procdone0001":{"kind":"process","name":"ls","cwd":"WORK","command":"true","runs":[{"id":"oldrun000003","started":1}]},
		"stopped00001":{"kind":"shell","name":"stopped","cwd":"WORK","runs":[{"id":"oldrun000004","started":1,"userStop":true}]},
		"archived0001":{"kind":"shell","name":"old","cwd":"WORK","archived":5,"runs":[{"id":"oldrun000005","started":1}]},
		"elsewhere001":{"kind":"shell","name":"theirs","cwd":"WORK","host":"h1","runs":[{"id":"oldrun000006","started":1}]},
		"nofolder0001":{"kind":"shell","name":"lost","cwd":"WORK/gone","runs":[{"id":"oldrun000007","started":1}]},
		"nofolder0002":{"kind":"claude","name":"lost too","cwd":"WORK/gone","claudeId":"c-gone","runs":[{"id":"oldrun000009","started":1}]},
		"claudework01":{"kind":"claude","name":"Fix","cwd":"WORK","claudeId":"c-kept","runs":[{"id":"oldrun000008","started":1,"busy":"working","titled":true}]},
		"autorun00001":{"kind":"claude","name":"News","cwd":"WORK","claudeId":"c-kept","run":"r1","runs":[{"id":"oldrun000010","started":1,"busy":"working"}]}
	}}`)
	// Looking after the sessions marks nothing over that was cut off: the computer may be going down, and it is to
	// come back after.
	before := n.raw()
	if err := n.inWorkspace((*absent).tend); err != nil || n.raw() != before {
		t.Errorf("tending changed what was cut off: %v", err)
	}
	// One command had finished by itself, which its worker wrote down and nobody read.
	os.WriteFile(filepath.Join(n.data, "runs", "oldrun000003.exit"), []byte("0 0 5\n"), 0o600)
	if err := n.inWorkspace((*absent).bringBack); err != nil {
		t.Fatal(err)
	}
	// A run of an automation waits for the page, which knows what it may do. Without its limits it isn't started, here or by
	// another device.
	if s := n.session("autorun00001"); len(objects(s["runs"])) != 1 || lastRun(s)["ended"] != nil {
		t.Errorf("an automation's run was touched: %v", s)
	}
	if err := n.inWorkspace(func(k *absent) error { return k.start("autorun00001", "resume", "") }); err != errNoWindow {
		t.Errorf("an automation's run was started: %v", err)
	}
	for id, want := range map[string]string{"shellcutoff1": "live", "proccutoff01": "live", "claudework01": "live",
		"procdone0001": "exited", "stopped00001": "none", "archived0001": "none", "elsewhere001": "none", "nofolder0001": "none", "nofolder0002": "none"} {
		if got := n.status(id); got != want {
			t.Errorf("%s is %s, not %s", id, got, want)
		}
	}
	// The run that was cut off is on record as lost, and the new one after it.
	if s := n.session("proccutoff01"); len(objects(s["runs"])) != 2 || objects(s["runs"])[0]["lost"] != true || objects(s["runs"])[0]["ended"] == nil || s["tasks"] != nil || text(lastRun(s)["mode"]) != "new" {
		t.Errorf("the process that was cut off is saved as %v", s)
	}
	// A command that had finished is not run again, and one that was stopped, or put away, is only known to be over.
	// A server's session is the server's.
	if s := n.session("procdone0001"); len(objects(s["runs"])) != 1 || lastRun(s)["ended"] != 5.0 || lastRun(s)["code"] != 0.0 || lastRun(s)["lost"] != nil {
		t.Errorf("the command that had finished is saved as %v", s)
	}
	if s := n.session("stopped00001"); len(objects(s["runs"])) != 1 || lastRun(s)["ended"] == nil {
		t.Errorf("the one its person stopped is saved as %v", s)
	}
	if s := n.session("elsewhere001"); len(objects(s["runs"])) != 1 || lastRun(s)["ended"] != nil {
		t.Errorf("a server's session was touched: %v", s)
	}
	// With its folder gone a shell fails to start, which its row then says, as with a window. An agent isn't tried.
	if s := n.session("nofolder0001"); len(objects(s["runs"])) != 2 || text(lastRun(s)["error"]) == "" || lastRun(s)["ended"] == nil {
		t.Errorf("the shell whose folder is gone is saved as %v", s)
	}
	if s := n.session("nofolder0002"); len(objects(s["runs"])) != 1 || lastRun(s)["lost"] != true {
		t.Errorf("the agent whose folder is gone is saved as %v", s)
	}
	// The agent goes back into its conversation, and is told to go on with what it was doing.
	if got, want := n.args("claude"), []string{"--resume", "c-kept", "--name", "Fix", "--", "Continue where you left off."}; !slices.Equal(got, want) {
		t.Errorf("Claude came back with %q, not %q", got, want)
	}
	if rec := lastRun(n.session("claudework01")); rec["titled"] != true || rec["dark"] != nil || rec["busy"] != "working" || rec["child"] == nil {
		t.Errorf("its run is saved as %v", rec)
	}
	// What the page saved and this doesn't know of is as it was written, and everything in the order it was in:
	// the page lists some things in that order.
	if raw := n.raw(); !strings.HasPrefix(raw, `{"v":1,"big":12345678901234567890,"keep":{"a":1.50,"b":"<&>"},"settings":{"theme":"system","hide":[`) ||
		!strings.Contains(raw, `"sessions":{"shellcutoff1":{"kind":"shell","name":"sh","cwd":`) || !strings.Contains(raw, `"started":1,"busy":"working","titled":true,"ended":`) ||
		strings.Index(raw, `"stopped00001"`) > strings.Index(raw, `"archived0001"`) {
		t.Errorf("the rest of the workspace changed: %s", raw)
	}

	// Asked again, nothing that runs is started twice: it has only run on, and whether it still works isn't known.
	started := strings.Count(n.raw(), `"started"`)
	if err := n.inWorkspace((*absent).bringBack); err != nil || strings.Count(n.raw(), `"started"`) != started || lastRun(n.session("claudework01"))["busy"] != nil {
		t.Errorf("a second look left %s: %v", n.raw(), err)
	}

	// A run that ends by itself is noted, so nothing takes it for cut off later.
	if err := n.ask(asking{Session: "procdone0001", Do: "start"}); err != nil {
		t.Fatal(err)
	}
	soon(t, 10*time.Second, "the command is over", func() bool { return n.status("procdone0001") == "exited" })
	if err := n.inWorkspace((*absent).tend); err != nil {
		t.Fatal(err)
	}
	if rec := lastRun(n.session("procdone0001")); rec["ended"] == nil || rec["code"] != 0.0 || rec["lost"] != nil {
		t.Errorf("the command that ended is saved as %v", rec)
	}
	before = n.raw()
	if err := n.inWorkspace((*absent).bringBack); err != nil || n.raw() != before {
		t.Errorf("a command that had finished was run again: %v", err)
	}

	// While a Still with a window has the workspace, nothing is done with it.
	lock := hold(n.remote.server.window())
	if err := n.ask(asking{Session: "stopped00001", Do: "start"}); err != errOpening || n.runsOf("stopped00001") != 1 {
		t.Errorf("under a window's lock it answered %v", err)
	}
	lock.Close()
	if err := n.ask(asking{Session: "stopped00001", Do: "start"}); err != nil || n.status("stopped00001") != "live" {
		t.Errorf("with the lock free again it answered %v", err)
	}

	// A workspace it can't read is left alone.
	n.put(`{"v":2,"sessions":{}}`)
	if err := n.inWorkspace((*absent).bringBack); err != errUnread || n.raw() != `{"v":2,"sessions":{}}` {
		t.Errorf("a workspace of another kind: %v, %s", err, n.raw())
	}
}

// What a person asks of their sessions from another device is done as the page would do it.
func TestAsksAnsweredWithNoWindow(t *testing.T) {
	n := newNoWindow(t)
	n.put(`{"v":1,"settings":{"hide":["usage.claude.session","usage.claude.week"],"claudeTheme":false,"claudeHooks":false},
	"projects":[{"id":"p1","sessions":["claude000001","codex0000001","shell0000001"]}],"hiddenRecent":["shell0000001"],
	"canvases":{"c1":{"tree":{"t":"split","kids":[{"t":"group","tabs":[{"t":"s","sid":"shell0000001"},{"t":"s","sid":"claude000001"},{"t":"f","path":"a"}],"active":2},{"t":"group","tabs":[{"t":"s","sid":"shell0000001"}],"active":0}]}}},
	"sessions":{
		"claude000001":{"kind":"claude","name":"Fix","cwd":"WORK","claudeId":"c-kept","runs":[{"id":"oldrun000001","started":1,"ended":2,"titled":true}]},
		"claudenew001":{"kind":"claude","name":"Empty","cwd":"WORK","claudeId":"c-none","runs":[{"id":"oldrun000002","started":1,"ended":2}]},
		"codex0000001":{"kind":"codex","name":"Cx","cwd":"WORK","claudeId":"t-1","runs":[{"id":"oldrun000003","started":1,"ended":2}]},
		"shell0000001":{"kind":"shell","name":"sh","cwd":"WORK","runs":[{"id":"oldrun000004","started":1,"ended":2}]},
		"nofolder0001":{"kind":"shell","name":"lost","cwd":"WORK/gone"}
	}}`)
	said := func(err error) string {
		if err == nil {
			return ""
		}
		return err.Error()
	}
	name, model, none := "  Mend   it ", "opus", ""

	// Resume goes back into the conversation, and does nothing to one that runs.
	if err := n.ask(asking{Session: "claude000001", Do: "resume"}); err != nil {
		t.Fatal(err)
	}
	if got, want := n.args("claude"), []string{"--resume", "c-kept", "--name", "Fix"}; !slices.Equal(got, want) {
		t.Errorf("Claude resumed with %q, not %q", got, want)
	}
	if err := n.ask(asking{Session: "claude000001", Do: "resume"}); err != nil || n.runsOf("claude000001") != 2 {
		t.Errorf("asked for one that runs: %v, %d runs", err, n.runsOf("claude000001"))
	}
	// While it runs a new model waits for a window. A new name doesn't: the page tells the agent when there is one.
	if err := n.ask(asking{Session: "claude000001", Do: "set", Model: &model}); err != errNoWindow {
		t.Errorf("a new model for a running agent: %v", err)
	}
	if err := n.ask(asking{Session: "claude000001", Do: "set", Name: &name}); err != nil {
		t.Errorf("a new name for a running agent: %v", err)
	}
	if s := n.session("claude000001"); s["name"] != "Mend it" || s["named"] != true || s["untold"] != true || s["model"] != nil {
		t.Errorf("it is saved as %v", s)
	}

	// With no conversation saved there is nothing to resume, but it can start.
	if got := said(n.ask(asking{Session: "claudenew001", Do: "resume"})); got != "It has no saved conversation to resume. Start a new one." {
		t.Errorf("resuming nothing: %q", got)
	}
	if err := n.ask(asking{Session: "claudenew001", Do: "start"}); err != nil {
		t.Fatal(err)
	}
	if got, want := n.args("claude"), []string{"--session-id", "c-none", "--name", "Empty"}; !slices.Equal(got, want) {
		t.Errorf("Claude started with %q, not %q", got, want)
	}

	// A new conversation leaves the old one among those it had. Codex names its own.
	if err := n.ask(asking{Session: "codex0000001", Do: "new"}); err != nil {
		t.Fatal(err)
	}
	if got := n.args("codex"); got[0] != "-c" || slices.Contains(got, "resume") {
		t.Errorf("Codex began anew with %q", got)
	}
	if s := n.session("codex0000001"); s["claudeId"] != nil || !slices.Equal(array(s["claudeIds"]), []any{"t-1"}) || lastRun(s)["titled"] != true {
		t.Errorf("its session is saved as %v", s)
	}

	// One that isn't running takes a name, a model, and the agent's own again.
	if err := n.ask(asking{Session: "shell0000001", Do: "set", Name: &name}); err != nil || n.session("shell0000001")["name"] != "Mend it" || n.session("shell0000001")["named"] != true {
		t.Errorf("renaming: %v, %v", err, n.session("shell0000001"))
	}
	n.put(strings.ReplaceAll(n.raw(), `"claudeId":"c-none"`, `"claudeId":"c-none","effort":"high"`))
	n.runs.KillAll()
	soon(t, 10*time.Second, "they are over", func() bool { return n.status("claudenew001") != "live" })
	if err := n.ask(asking{Session: "claudenew001", Do: "set", Model: &model, Effort: &none}); err != nil {
		t.Fatal(err)
	}
	if s := n.session("claudenew001"); s["model"] != "opus" || s["effort"] != nil || lastRun(s)["ended"] == nil {
		t.Errorf("its model and effort are saved as %v", s)
	}

	// Removed, it is gone from the lists, with what it printed. Its tabs stay: the page says there that it was
	// removed, and lays its canvases out itself.
	journal := filepath.Join(n.data, "runs", text(lastRun(n.session("shell0000001"))["id"])+".log")
	os.WriteFile(journal, []byte("x"), 0o600)
	canvases := parsed(t, n.raw())["canvases"]
	if err := n.ask(asking{Session: "shell0000001", Do: "remove"}); err != nil {
		t.Fatal(err)
	}
	ws := parsed(t, n.raw())
	if object(ws["sessions"])["shell0000001"] != nil || len(array(object(array(ws["projects"])[0])["sessions"])) != 2 || len(array(ws["hiddenRecent"])) != 0 ||
		!reflect.DeepEqual(ws["canvases"], canvases) {
		t.Errorf("after removing it the workspace is %s", n.raw())
	}
	if _, err := os.Stat(journal); err == nil {
		t.Error("what it printed is still there")
	}

	// What can't be done says why, in the words the page knows.
	if got := said(n.ask(asking{Session: "nofolder0001", Do: "start"})); got != "Its workspace no longer exists on that computer." {
		t.Errorf("with its folder gone: %q", got)
	}
	if got := said(n.ask(asking{Session: "shell0000001", Do: "start"})); got != "This session is gone." {
		t.Errorf("one that was removed: %q", got)
	}
}

// It says it is the app to this computer's server, reached through Still Cloud as any device of the account.
func TestNoWindowIsTheApp(t *testing.T) {
	n := newNoWindow(t)
	pin := strings.Repeat("P", 43)
	fake := &fakeCloud{t: t, pin: pin, tokens: map[string]bool{}}
	web := httptest.NewServer(fake)
	defer web.Close()
	if _, err := asked(t, n.remote, "", "cloud.signin", map[string]any{"url": web.URL + "/", "email": "ann@example.com", "password": "right"}); err != nil {
		t.Fatal(err)
	}
	// The server there never asks whether anyone is left: the connection lives by what this one asks.
	stop, over := make(chan struct{}), make(chan struct{})
	go func() {
		n.hearAt(n.remote.signedIn(), fakeComputer, stop, 400*time.Millisecond, 100*time.Millisecond)
		close(over)
	}()
	soon(t, 10*time.Second, "it says it is the app", func() bool {
		fake.mu.Lock()
		defer fake.mu.Unlock()
		return len(fake.apps) == 2
	})
	fake.mu.Lock()
	if got, want := strings.Join(fake.apps, "; "), `presence.set {"on":"nobody"}; app.here {}`; got != want {
		t.Errorf("it said %s, not %s", got, want)
	}
	fake.mu.Unlock()
	select {
	case <-over:
		t.Fatal("it let the connection go, though the server answers")
	case <-time.After(1200 * time.Millisecond):
	}
	close(stop)
	select {
	case <-over:
	case <-time.After(10 * time.Second):
		t.Fatal("told to stop, it goes on listening")
	}
}

// With the real server: a person's other device asks, the server passes it on, and the session runs.
func TestServerAsksNoWindow(t *testing.T) {
	n := newNoWindow(t)
	serverApp = n.data
	defer func() { serverApp = "off" }()
	_, link, _, dir, _ := testServer(t)
	n.put(strings.ReplaceAll(`{"v":1,"settings":{"hide":["usage.claude.session","usage.claude.week"],"claudeTheme":false,"claudeHooks":false},
	"sessions":{"claude000001":{"kind":"claude","name":"Fix","cwd":"DIR","created":1,"claudeId":"c-kept","runs":[{"id":"oldrun000001","started":1,"ended":2}]}}}`, "DIR", filepath.ToSlash(dir)))

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	dial := func() *client.Client {
		t.Helper()
		c, err := client.Dial(ctx, link.Addrs[1], link.Pin)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(c.Close)
		return c
	}
	// The app's person joins, on the computer the app is on, and from another device of theirs.
	key, _ := keys.NewDevice()
	home := dial()
	if _, err := home.Join(link, key, "Me", "", "Pi"); err != nil {
		t.Fatal(err)
	}
	var second struct{ Link string }
	if err := home.Call("account.link", struct{}{}, &second); err != nil {
		t.Fatal(err)
	}
	again, err := invite.Parse(second.Link)
	if err != nil {
		t.Fatal(err)
	}
	away := dial()
	other, _ := keys.NewDevice()
	mac, err := away.Join(again, other, "Me", "", "Mac")
	if err != nil {
		t.Fatal(err)
	}
	resume := map[string]any{"id": "claude000001", "do": "resume"}
	shown := func() bool { // a connection is told everything once, so each look is a new one
		look, err := client.Dial(ctx, link.Addrs[1], link.Pin)
		if err != nil {
			return false
		}
		defer look.Close()
		var st struct {
			Asks bool
			Full struct{ Sessions []struct{ ID string } }
		}
		if _, err := look.Auth(other, mac.Device); err != nil || look.Call("state.sync", map[string]uint64{"rev": 0}, &st) != nil {
			return false
		}
		return st.Asks && slices.ContainsFunc(st.Full.Sessions, func(s struct{ ID string }) bool { return s.ID == "claude000001" })
	}
	soon(t, 15*time.Second, "the app's session shows on the other device", shown)

	// With no window and nobody saying it is the app, there is no one to ask.
	if err := away.Call("session.ask", resume, nil); err == nil {
		t.Fatal("with no app there, the server said it was done")
	}
	stop := make(chan struct{})
	defer close(stop)
	go n.answerAsks(home, stop)
	soon(t, 15*time.Second, "the session is resumed from the other device", func() bool {
		return away.Call("session.ask", resume, nil) == nil
	})
	if got, want := n.args("claude"), []string{"--resume", "c-kept", "--name", "Fix"}; !slices.Equal(got, want) {
		t.Errorf("Claude resumed with %q, not %q", got, want)
	}
	if n.status("claude000001") != "live" {
		t.Errorf("its run is %s", n.status("claude000001"))
	}
	// What can't be done comes back in words.
	err = away.Call("session.ask", map[string]any{"id": "claude000001", "do": "set", "model": "opus"}, nil)
	if err == nil || !strings.Contains(err.Error(), errNoWindow.Error()) {
		t.Errorf("a new model for a running agent: %v", err)
	}
}

// Started as the system starts it, it brings back what the computer's going down cut off, and leaves that running
// when it is told to go.
func TestNoWindowBringsSessionsBack(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("a Still with no window is Linux's")
	}
	n := newNowhere(t)
	last, back := cutOff(t, n)
	if last == nil {
		t.Skip("still-session is not built: build it, or set STILL_WORKER")
	}

	// A Still with a window is there: nothing is touched until it has gone.
	window := hold(filepath.Join(n.data, "window.lock"))
	still := exec.Command(filepath.Join(n.app, "still"), bootFlag)
	still.Env = append(os.Environ(), n.env...)
	if err := still.Start(); err != nil {
		t.Fatal(err)
	}
	over := make(chan error, 1)
	go func() { over <- still.Wait() }()
	t.Cleanup(func() { still.Process.Kill() })
	if time.Sleep(700 * time.Millisecond); last()["id"] != "oldrun000001" || last()["ended"] != nil {
		t.Errorf("beside a Still with a window it touched the session: %v", last())
	}
	window.Close()
	soon(t, 15*time.Second, "the session is back", back)

	still.Process.Signal(syscall.SIGTERM)
	select {
	case <-over:
	case <-time.After(10 * time.Second):
		t.Fatal("told to go, it stays")
	}
	if !back() {
		t.Errorf("it took the session with it: %v", last())
	}
}

// Cut short while it brings sessions back, by the computer going down again or a newer Still taking its place, it
// has left the rest as they were, and the next one brings those back.
func TestCutShortItBringsBackTheRest(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("a Still with no window is Linux's")
	}
	n := newNowhere(t)
	if last, _ := cutOff(t, n); last == nil {
		t.Skip("still-session is not built: build it, or set STILL_WORKER")
	}
	sessions := map[string]any{}
	for i := range 24 {
		sessions[fmt.Sprintf("proc%08d", i)] = map[string]any{"kind": "process", "name": "dev", "cwd": filepath.Join(n.data, "work"), "command": "sleep 300",
			"runs": []any{map[string]any{"id": fmt.Sprintf("oldrun%06d", i), "started": 1}}}
	}
	saved := filepath.Join(n.data, "workspace.json")
	raw, _ := json.Marshal(map[string]any{"v": 1, "sessions": sessions})
	os.WriteFile(saved, raw, 0o600)
	m, err := runs.New(filepath.Join(n.data, "runs"), filepath.Join(n.app, "still-session"))
	if err != nil {
		t.Fatal(err)
	}
	back := func() (live int) {
		raw, _ := os.ReadFile(saved)
		for _, s := range object(parsed(t, string(raw))["sessions"]) {
			if rec := lastRun(object(s)); !strings.HasPrefix(text(rec["id"]), "oldrun") && m.Status(text(rec["id"])).S == "live" {
				live++
			}
		}
		return live
	}
	start := func() *exec.Cmd {
		still := exec.Command(filepath.Join(n.app, "still"), bootFlag)
		still.Env = append(os.Environ(), n.env...)
		if err := still.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { still.Process.Kill(); still.Wait() })
		return still
	}
	first := start()
	soon(t, 15*time.Second, "the first of them is back", func() bool { return back() > 0 })
	first.Process.Kill()
	first.Wait()
	start()
	soon(t, 30*time.Second, "all of them are back", func() bool { return back() == len(sessions) })
}

// cutOff leaves a session in n's folders as it is saved when the computer goes down while it runs, and the worker
// that is built beside n's Still, to start it again with. last is its last run as it is saved now, and back says
// whether it has been started again and runs. With no worker built there is neither.
func cutOff(t *testing.T, n *nowhere) (last func() map[string]any, back func() bool) {
	t.Helper()
	worker := os.Getenv("STILL_WORKER")
	if worker == "" {
		worker, _ = filepath.Abs("../build/still-session")
	}
	built, err := os.ReadFile(worker)
	if err != nil {
		return nil, nil
	}
	if err := os.WriteFile(filepath.Join(n.app, "still-session"), built, 0o755); err != nil {
		t.Fatal(err)
	}
	work := filepath.Join(n.data, "work")
	os.MkdirAll(work, 0o700)
	saved := filepath.Join(n.data, "workspace.json")
	os.WriteFile(saved, []byte(`{"v":1,"sessions":{"proc00000001":{"kind":"process","name":"dev","cwd":"`+work+`","command":"sleep 300","runs":[{"id":"oldrun000001","started":1}]}}}`), 0o600)
	m, err := runs.New(filepath.Join(n.data, "runs"), filepath.Join(n.app, "still-session"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { m.KillAll() })
	last = func() map[string]any {
		raw, _ := os.ReadFile(saved)
		var ws map[string]any
		if json.Unmarshal(raw, &ws) != nil {
			return nil
		}
		return lastRun(object(object(ws["sessions"])["proc00000001"]))
	}
	return last, func() bool {
		rec := last()
		return rec != nil && rec["id"] != "oldrun000001" && m.Status(text(rec["id"])).S == "live"
	}
}
