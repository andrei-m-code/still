package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/andrei-m-code/still/shared/files"
)

func TestAutomation(t *testing.T) {
	h := &host{data: t.TempDir()}
	call := func(m string, args map[string]any) any {
		t.Helper()
		raw, _ := json.Marshal(args)
		v, ok, err := h.autoCall(m, raw)
		if !ok || err != nil {
			t.Fatal(m, ok, err)
		}
		return v
	}
	dir := filepath.Join(h.data, "automations", "news")
	put := func(name, text string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	has := func(name string) bool { _, err := os.Stat(filepath.Join(dir, name)); return err == nil }
	print := func() string {
		return call("auto.print", map[string]any{"id": "news", "use": []string{"telegram"}}).(string)
	}

	call("auto.make", map[string]any{"id": "news", "note": "read me"})
	call("auto.write", map[string]any{"id": "news", "name": "automation.json", "text": `{"name":"News"}`})
	os.MkdirAll(filepath.Join(h.data, "connectors", "telegram"), 0o700)
	if l := h.automations(); len(l) != 1 || l[0]["id"] != "news" || l[0]["about"] != `{"name":"News"}` || l[0]["instructions"] != nil {
		t.Fatal(l)
	}

	// What runs write themselves changes nothing; what decides what they do does.
	was := print()
	put("state/seen", "1")
	put("out/a.md", "a")
	put("runs/r1/result.json", "{}")
	put("scripts/__pycache__/x.pyc", "x")
	if print() != was {
		t.Fatal("a run changed the fingerprint")
	}
	for _, f := range []string{"scripts/get.py", "check", "instructions.md", "state-of-things/x"} {
		put(f, "new")
		if now := print(); now == was {
			t.Fatal(f, "didn’t change the fingerprint")
		} else {
			was = now
		}
	}
	put("../../connectors/telegram/telegram", "echo")
	if print() == was {
		t.Fatal("its connector didn’t change the fingerprint")
	}

	// A run that fails leaves behind what was remembered before it.
	seen := func() string { raw, _ := os.ReadFile(filepath.Join(dir, "state", "seen")); return string(raw) }
	if runtime.GOOS != "windows" {
		os.Symlink("seen", filepath.Join(dir, "state", "link"))
	}
	call("auto.state", map[string]any{"id": "news", "run": "r1"})
	put("state/seen", "2")
	put("state/more", "2")
	// Another one, which set nothing aside, puts nothing back: what a good run remembers stays.
	call("auto.state", map[string]any{"id": "news", "run": "r2", "back": true})
	if seen() != "2" || !has("state/more") {
		t.Fatal("a run put back what another one had set aside")
	}
	call("auto.state", map[string]any{"id": "news", "run": "r1", "back": true})
	if seen() != "1" || has("state/more") || has("state.before/r1") || runtime.GOOS != "windows" && !has("state/link") {
		t.Fatal("not as it was", seen())
	}
	// One that Still didn't finish setting aside isn't taken for whole.
	put("state.before/.part/seen", "0")
	call("auto.state", map[string]any{"id": "news", "run": "r3", "back": true})
	if seen() != "1" {
		t.Fatal("put back a part")
	}

	// Without the two texts its page writes, a change to those alone doesn't show, and any other does.
	rest := func() string {
		return call("auto.print", map[string]any{"id": "news", "use": []string{"telegram"}, "rest": true}).(string)
	}
	bare := rest()
	call("auto.write", map[string]any{"id": "news", "name": "automation.json", "text": `{"name":"Old news"}`})
	if rest() != bare {
		t.Fatal("its page’s own texts count")
	}
	if put("scripts/get.py", "other"); rest() == bare {
		t.Fatal("a script doesn’t count")
	}

	// Folders are what they are, however they are written.
	real := call("auto.real", map[string]any{"paths": []string{web(dir) + "/state/..", web(dir) + "/nothing", web(dir) + "/check"}}).([]any)
	if real[0] != web(files.Real(dir)) || real[1] != nil || real[2] != nil {
		t.Fatal(real)
	}

	call("auto.begin", map[string]any{"id": "news", "run": "r2", "input": "go"})
	call("auto.clear", map[string]any{"id": "news", "keep": []string{"r2"}})
	if has("runs/r1") || !has("runs/r2/input.txt") {
		t.Fatal("the wrong runs went")
	}

	for _, id := range []string{"..", "", "a/b", "../connectors"} {
		raw, _ := json.Marshal(map[string]any{"id": id})
		if _, _, err := h.autoCall("auto.remove", raw); err == nil {
			t.Fatal("removed", id)
		}
	}
	// One may be called as the folders beside it are, and a connector too.
	call("auto.make", map[string]any{"id": "connectors", "note": "read me"})
	if l := h.automations(); len(l) != 2 || l[0]["id"] != "connectors" {
		t.Fatal(l)
	}
	call("auto.remove", map[string]any{"id": "connectors"})
	if _, err := os.Stat(filepath.Join(h.data, "connectors", "telegram", "telegram")); err != nil {
		t.Fatal("it took the connectors with it")
	}
	call("auto.remove", map[string]any{"id": "news"})
	if has("") || len(h.automations()) != 0 {
		t.Fatal("still there")
	}
}
