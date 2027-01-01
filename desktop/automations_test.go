package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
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
	os.MkdirAll(filepath.Join(h.data, "automations", "connectors", "telegram"), 0o700)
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
	put("../connectors/telegram/telegram", "echo")
	if print() == was {
		t.Fatal("its connector didn’t change the fingerprint")
	}

	// A run that fails leaves behind what was remembered before it.
	call("auto.state", map[string]any{"id": "news"})
	put("state/seen", "2")
	put("state/more", "2")
	call("auto.state", map[string]any{"id": "news", "back": true})
	if raw, _ := os.ReadFile(filepath.Join(dir, "state", "seen")); string(raw) != "1" || has("state/more") || has("state.before") {
		t.Fatal("not as it was", string(raw))
	}

	call("auto.begin", map[string]any{"id": "news", "run": "r2", "input": "go"})
	call("auto.clear", map[string]any{"id": "news", "keep": []string{"r2"}})
	if has("runs/r1") || !has("runs/r2/input.txt") {
		t.Fatal("the wrong runs went")
	}

	for _, id := range []string{"connectors", "sessions", "..", "", "a/b"} {
		raw, _ := json.Marshal(map[string]any{"id": id})
		if _, _, err := h.autoCall("auto.remove", raw); err == nil {
			t.Fatal("removed", id)
		}
	}
	call("auto.remove", map[string]any{"id": "news"})
	if has("") || len(h.automations()) != 0 {
		t.Fatal("still there")
	}
}
