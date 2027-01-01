package main

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/andrei-m-code/still/shared/runs"
)

// said calls a connector request as the page does.
func said(t *testing.T, h *host, m string, a map[string]any) (any, error) {
	t.Helper()
	raw, _ := json.Marshal(a)
	v, ok, err := h.connectorCall(m, raw)
	if !ok {
		t.Fatal(m, "isn't known")
	}
	return v, err
}

// program writes a connector's program: a script of the system's own.
func program(t *testing.T, h *host, id, unix, windows string) {
	t.Helper()
	name, text := id, "#!/bin/sh\n"+unix+"\n"
	if runtime.GOOS == "windows" {
		name, text = id+".cmd", "@echo off\r\n"+windows+"\r\n"
	}
	if err := os.WriteFile(filepath.Join(h.folder("connectors", id), name), []byte(text), 0o755); err != nil {
		t.Fatal(err)
	}
}

func TestConnector(t *testing.T) {
	h := &host{data: t.TempDir(), env: runs.NewEnv()}
	if _, err := said(t, h, "connector.make", map[string]any{"id": "mail", "note": "# Note"}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"", "../x", "a/b", "-x", "A", strings.Repeat("x", 41)} {
		for _, m := range []string{"make", "keep", "use", "remove"} {
			if _, err := said(t, h, "connector."+m, map[string]any{"id": id}); err == nil {
				t.Errorf("%s of %q was done", m, id)
			}
		}
	}
	keep := func(set map[string]string) error {
		_, err := said(t, h, "connector.keep", map[string]any{"id": "mail", "account": "me", "set": set})
		return err
	}
	for k, v := range map[string]string{"lower": "x", "A=B": "x", "EMPTY": "", "TWO": "a\nPATH=/x"} {
		if keep(map[string]string{k: v}) == nil {
			t.Errorf("%s=%q was kept", k, v)
		}
	}
	for _, set := range []map[string]string{{"TOKEN": "first-one"}, {"KEY": "abc=def=="}, {"TOKEN": "se cret-$HOME"}} {
		if err := keep(set); err != nil {
			t.Fatal(err)
		}
	}
	file := filepath.Join(h.folder("connectors", "mail"), "secrets.env")
	if raw, _ := os.ReadFile(file); string(raw) != "KEY=abc=def==\nTOKEN=se cret-$HOME\n" {
		t.Fatalf("kept %q", raw)
	}
	if st, _ := os.Stat(file); runtime.GOOS != "windows" && st.Mode().Perm() != 0o600 {
		t.Error("others may read it:", st.Mode())
	}

	use := func(args ...string) map[string]any {
		t.Helper()
		v, err := said(t, h, "connector.use", map[string]any{"id": "mail", "args": args})
		if err != nil {
			t.Fatal(err)
		}
		return v.(map[string]any)
	}
	if _, err := said(t, h, "connector.use", map[string]any{"id": "mail"}); err == nil {
		t.Error("ran with no program there")
	}
	program(t, h, "mail", `echo "$1|$KEY|$STILL_ACCOUNT"; [ -d "$STILL_AUTH" ] && echo auth; echo "token $TOKEN" >&2; exit 3`,
		"echo %~1^|%KEY%^|%STILL_ACCOUNT%\r\nif exist \"%STILL_AUTH%\" echo auth\r\necho token %TOKEN% 1>&2\r\nexit /b 3")
	r := use("two words")
	if out := strings.ReplaceAll(r["out"].(string), "\r", ""); out != "two words|•••|me\nauth\n" || r["code"] != 3 {
		t.Errorf("said %q, code %v", out, r["code"])
	}
	if e := r["err"].(string); strings.Contains(e, "cret") || !strings.Contains(e, "•••") {
		t.Errorf("a secret got out: %q", e)
	}

	was := connectorLimit
	defer func() { connectorLimit = was }()
	connectorLimit = time.Second
	program(t, h, "mail", "echo before; sleep 20", "echo before\r\nping -n 20 127.0.0.1 >nul")
	at := time.Now()
	if r = use(); r["code"] != 124 || !strings.Contains(r["out"].(string), "before") || time.Since(at) > 8*time.Second {
		t.Errorf("one that hangs: %v after %v", r, time.Since(at))
	}

	// What it started ends with it, also when its run is stopped: a message sent later would be sent all the same.
	if runtime.GOOS != "windows" {
		sent := filepath.Join(h.data, "sent")
		program(t, h, "mail", "(sleep 2; echo late >> "+sent+") & wait", "")
		use()
		ended := make(chan any, 1)
		go func() {
			v, _ := said(t, h, "connector.use", map[string]any{"id": "mail", "key": "run1"})
			ended <- v
		}()
		time.Sleep(300 * time.Millisecond)
		at := time.Now()
		said(t, h, "connector.stop", map[string]any{"key": "another"})
		said(t, h, "connector.stop", map[string]any{"key": "run1"})
		if v := (<-ended).(map[string]any); time.Since(at) > 600*time.Millisecond || v["code"] == 0 {
			t.Error("it wasn’t stopped:", v, time.Since(at))
		}
		time.Sleep(2200 * time.Millisecond)
		if _, err := os.Stat(sent); err == nil {
			t.Error("what it had started went on")
		}
	}

	list, _ := said(t, h, "connector.list", nil)
	if l := list.([]map[string]any); len(l) != 1 || l[0]["runs"] != true || strings.Join(l[0]["has"].(map[string][]string)["me"], " ") != "KEY TOKEN" {
		t.Errorf("the list is %v", l)
	}
	if _, err := said(t, h, "connector.remove", map[string]any{"id": "mail"}); err != nil {
		t.Error(err)
	}
	if _, err := os.Stat(file); err == nil {
		t.Error("its secrets are still there")
	}
}

// What an agent's command asks reaches whoever is attached, also when it was asked before, and the answer reaches the
// command alone, whole, with its code.
func TestAskingFromASession(t *testing.T) {
	worker := os.Getenv("STILL_WORKER")
	if worker == "" {
		name := "../build/still-session"
		if runtime.GOOS == "windows" {
			name = "../build/windows/still-session.exe"
		}
		worker, _ = filepath.Abs(name)
	}
	if _, err := os.Stat(worker); err != nil {
		t.Skip("still-session is not built: build it, or set STILL_WORKER")
	}
	dir, err := os.MkdirTemp("", "ask") // a socket's path has to be short
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	m, err := runs.New(dir, worker)
	if err != nil {
		t.Fatal(err)
	}
	h := &host{data: dir, env: runs.NewEnv(), runs: m, worker: worker}
	sh := "/bin/sh"
	argv := []string{sh, "-c", `still-session use mail send "a \"b\" é" > out 2> err; echo $? > code; sleep 30`}
	if runtime.GOOS == "windows" {
		sh, _ = exec.LookPath("cmd.exe")
		os.WriteFile(filepath.Join(dir, "ask.cmd"), []byte("@echo off\r\nstill-session use mail send \"a b\" > out 2> err\r\necho %ERRORLEVEL% > code\r\nping -n 30 127.0.0.1 >nul\r\n"), 0o755)
		argv = []string{sh, "/c", filepath.Join(dir, "ask.cmd")}
	}
	if _, err = h.spawn(spawnArgs{ID: "ask1", Cwd: dir, Argv: argv, Asks: true}); err != nil {
		t.Fatal(err)
	}
	defer m.Signal("ask1", 9)
	time.Sleep(500 * time.Millisecond)
	c, err := m.Dial("ask1")
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.Write(runs.AppendFrame(nil, 'H', nil))
	c.SetReadDeadline(time.Now().Add(15 * time.Second))
	var ask struct {
		Event, Ask string
		Words      []string
	}
	for r := bufio.NewReader(c); ask.Event != "Ask"; {
		typ, p, err := runs.ReadFrame(r)
		if err != nil {
			t.Fatal("nothing was asked: ", err)
		}
		if typ == 'e' {
			json.Unmarshal(p, &ask)
		}
	}
	if w := strings.Join(ask.Words, "|"); !strings.HasPrefix(w, "use|mail|send|a ") {
		t.Error("asked", w)
	}
	long := strings.Repeat("0123456789", 30000)
	c.Write(runs.AppendFrame(nil, 'a', answered("another", 1, "no", "")))
	c.Write(runs.AppendFrame(nil, 'a', answered(ask.Ask, 7, long, "careful")))
	read := func(name string) string {
		raw, _ := os.ReadFile(filepath.Join(dir, name))
		return strings.TrimSpace(string(raw))
	}
	for i := 0; i < 100 && read("code") == ""; i++ {
		time.Sleep(50 * time.Millisecond)
	}
	if read("code") != "7" || read("out") != long || read("err") != "careful" {
		t.Errorf("code %q, %d of output, said %q", read("code"), len(read("out")), read("err"))
	}
	if b := answered("x", 7, "ab", "c"); string(b[:2]) != "x\n" || binary.LittleEndian.Uint32(b[2:]) != 7 || string(b[10:]) != "abc" {
		t.Errorf("%q", b)
	}
}

// A password, a sign-in and the instructions say nothing of what a connector does: they pause no automation.
func TestSecretsAndInstructions(t *testing.T) {
	h := &host{data: t.TempDir(), env: runs.NewEnv()}
	for _, id := range []string{"mail", "chat"} {
		if _, err := said(t, h, "connector.make", map[string]any{"id": id, "note": "# Note"}); err != nil {
			t.Fatal(err)
		}
	}
	print := func() string {
		s, err := h.autoPrint("x", []string{"mail", "chat"}, false)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	put := func(text string, at ...string) {
		t.Helper()
		p := h.folder(at...)
		if err := errors.Join(os.MkdirAll(filepath.Dir(p), 0o700), os.WriteFile(p, []byte(text), 0o600)); err != nil {
			t.Fatal(err)
		}
	}
	before := print()
	put("KEY=mine\n", "connectors", "mail", "secrets.env")
	put("7", "connectors", "mail", "auth", "chat-id")
	put("KEY=work\n", "connectors", "mail", "accounts", "work", "secrets.env")
	list, _ := said(t, h, "connector.list", nil)
	if got, _ := json.Marshal(list.([]map[string]any)[1]["has"]); string(got) != `{"me":["KEY"],"work":["KEY"]}` {
		t.Errorf("has %s", got)
	}
	put("Reads my mail, never sends any.\n", "connectors", "mail", "instructions.md")
	if _, err := said(t, h, "connector.make", map[string]any{"id": "mail", "note": "# Another note"}); err != nil {
		t.Fatal(err)
	}
	instructions := func() any {
		list, _ := said(t, h, "connector.list", nil)
		return list.([]map[string]any)[1]["instructions"]
	}
	if got := instructions(); got != "Reads my mail, never sends any.\n" {
		t.Errorf("a new note wrote over the instructions: %v", got)
	}
	said(t, h, "connector.make", map[string]any{"id": "mail", "note": "# Note", "instructions": "Reads all.\n"})
	if got := instructions(); got != "Reads all.\n" {
		t.Errorf("instructions %v", got)
	}
	if print() != before {
		t.Error("a secret or the instructions count as a change to the connector")
	}
}

// Its folder and its program get another name, with what they keep, and whoever runs it by the old one finds it by the new.
func TestRenameConnector(t *testing.T) {
	h := &host{data: t.TempDir(), env: runs.NewEnv()}
	call := func(m string, a map[string]any) any {
		v, err := said(t, h, m, a)
		if err != nil {
			t.Fatal(m, err)
		}
		return v
	}
	for _, id := range []string{"i-got-mail", "other"} {
		call("connector.make", map[string]any{"id": id, "note": "# Note"})
	}
	call("connector.keep", map[string]any{"id": "i-got-mail", "set": map[string]string{"KEY": "connectors/i-got-mail"}})
	program(t, h, "i-got-mail", `echo "$KEY"`, "echo %KEY%")
	at := func(parts ...string) string { return h.folder(parts...) }
	put := func(text string, parts ...string) {
		os.MkdirAll(filepath.Dir(at(parts...)), 0o700)
		if err := os.WriteFile(at(parts...), []byte(text), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	put("Run `still-session use i-got-mail new`, `i-got-mail` or `… use i-got-mail send`. I got mail; i-got-mail is what it was.", "connectors", "i-got-mail", "README.md")
	put("#!"+at("connectors", "i-got-mail", "env", "bin", "python")+"\n", "connectors", "i-got-mail", "env", "bin", "tool")
	put("\x00connectors/i-got-mail", "connectors", "i-got-mail", "blob")
	put(`{"name":"i-got-mail","may":{"web":["i-got-mail.example.com"],"use":["i-got-mail.new","i-got-mail-2.new"],"run":["i-got-mail.sh"]}}`, "automations", "brief", "automation.json")
	put("\"/A b/still-session\" use i-got-mail new\nstill-session use i-got-mail-2 new\n", "automations", "brief", "check")
	put("still-session use i-got-mail new", "automations", "brief", "state", "seen")

	for _, to := range []string{"other", "auth", "i-got-mail", "blob", "../x", ""} {
		if _, err := said(t, h, "connector.rename", map[string]any{"id": "i-got-mail", "to": to}); err == nil {
			t.Fatalf("it is called %q now", to)
		}
	}
	call("connector.rename", map[string]any{"id": "i-got-mail", "to": "mailbox"})
	for want, parts := range map[string][]string{
		"Run `still-session use mailbox new`, `mailbox` or `… use mailbox send`. I got mail; i-got-mail is what it was.": {"connectors", "mailbox", "README.md"},
		"#!" + at("connectors", "mailbox", "env", "bin", "python") + "\n":                                                {"connectors", "mailbox", "env", "bin", "tool"},
		"\x00connectors/i-got-mail": {"connectors", "mailbox", "blob"},
		`{"name":"i-got-mail","may":{"web":["i-got-mail.example.com"],"use":["mailbox.new","i-got-mail-2.new"],"run":["i-got-mail.sh"]}}`: {"automations", "brief", "automation.json"},
		"\"/A b/still-session\" use mailbox new\nstill-session use i-got-mail-2 new\n":                                                    {"automations", "brief", "check"},
		"still-session use i-got-mail new": {"automations", "brief", "state", "seen"},
		"KEY=connectors/i-got-mail\n":      {"connectors", "mailbox", "secrets.env"},
	} {
		if raw, _ := os.ReadFile(at(parts...)); string(raw) != want {
			t.Errorf("%v says %q", parts, raw)
		}
	}
	if st, err := os.Stat(at("automations", "brief", "check")); err != nil || runtime.GOOS != "windows" && st.Mode().Perm() != 0o755 {
		t.Error("the check can’t be run any more")
	}
	if _, err := os.Stat(at("connectors", "i-got-mail")); err == nil {
		t.Error("the old folder is still there")
	}
	if r := call("connector.use", map[string]any{"id": "mailbox", "args": []string{"new"}}).(map[string]any); r["code"] != 0 || strings.TrimSpace(r["out"].(string)) != "•••" {
		t.Errorf("it doesn’t run any more: %v", r)
	}

	// Cut off after the folder had its new name, the rest is done when it is asked again.
	if err := os.Rename(at("connectors", "mailbox"), at("connectors", "post")); err != nil {
		t.Fatal(err)
	}
	call("connector.rename", map[string]any{"id": "mailbox", "to": "post"})
	if r := call("connector.use", map[string]any{"id": "post", "args": []string{"new"}}).(map[string]any); r["code"] != 0 {
		t.Errorf("half renamed: %v", r)
	}
	if raw, _ := os.ReadFile(at("automations", "brief", "check")); !strings.Contains(string(raw), "use post new") {
		t.Errorf("the check says %q", raw)
	}
	if _, err := said(t, h, "connector.rename", map[string]any{"id": "nobody", "to": "nothing"}); err == nil {
		t.Error("one that isn’t there got a name")
	}
}

// The sessions that use connectors have a folder with what they are told, and the connectors' own are closed to them.
func TestSessionsWithConnectors(t *testing.T) {
	h := &host{data: t.TempDir()}
	note := func(readmes map[string]string) string {
		t.Helper()
		v, err := h.connectorChats("what there is", readmes)
		if err != nil {
			t.Fatal(err)
		}
		return v.(map[string]string)["path"]
	}
	note(map[string]string{"mail": "run it", "chat": "say it"})
	at := note(map[string]string{"mail": "run it so"})
	for name, want := range map[string]string{"CLAUDE.md": "what there is", "AGENTS.md": "what there is", "guides/mail.md": "run it so", "guides/chat.md": ""} {
		if raw, _ := os.ReadFile(filepath.Join(at, name)); string(raw) != want {
			t.Errorf("%s says %q", name, raw)
		}
	}
	if _, err := h.connectorChats("", map[string]string{"../out": "x"}); err == nil {
		t.Error("a file was written outside the folder")
	}
	if l := h.automations(); len(l) != 0 {
		t.Error("their folder was taken for an automation's", l)
	}
	s := map[string]any{"project": "c"}
	if ws := map[string]any{"projects": []any{map[string]any{"id": "c", "chats": true}}}; !usesConnectors(ws, s) || !asksStill(ws, s) {
		t.Error("one that uses connectors isn't known as such")
	}
	if ws := map[string]any{"projects": []any{map[string]any{"id": "c"}}}; usesConnectors(ws, s) || asksStill(ws, s) {
		t.Error("any session may use connectors")
	}
}
