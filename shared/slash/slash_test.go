package slash

import (
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

// put writes a file under dir, folders and all, and gives its path.
func put(t *testing.T, dir, name, text string, mode os.FileMode) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(text), mode); err != nil {
		t.Fatal(err)
	}
	return p
}

func only(name, path string) func(string) []string {
	return func(n string) []string {
		if n != name {
			return nil
		}
		return []string{path}
	}
}

func TestClaude(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("a shell script stands in for Claude")
	}
	dir := t.TempDir()
	exe := put(t, dir, "claude", `#!/bin/sh
read ask
case "$ask" in *'"subtype":"initialize"'*) ;; *) exit 1 ;; esac
case "$*" in *disableAllHooks*--strict-mcp-config*) ;; *) exit 1 ;; esac
echo '{"type":"system"}'
echo '{"type":"control_response","response":{"subtype":"success","response":{"commands":[
{"name":"compact","description":"Free up context","argumentHint":"<what to keep>","builtin":true},
{"name":"notes","description":"Write the\n notes (project)","argumentHint":"","descriptionEnding":" (project)"},
{"name":"verify","description":"A long text for the model","menuDescription":"Check a change"},
{"name":"agents","description":"(removed) Ask Claude"},{"name":"extra","description":"Renamed to /more"},{"name":"__own","description":"x"},{"name":"two words"}],"account":{"email":"a@b.c"}}}}' | tr -d '\n'
`, 0o700)
	got := Asker{Dir: dir, Env: os.Environ(), Which: only("claude", exe)}.List("claude")
	want := []Command{{"/compact", "Free up context", "<what to keep>"}, {"/notes", "Write the notes", ""}, {"/verify", "Check a change", ""}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestCodex(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("a shell script stands in for Codex")
	}
	dir := t.TempDir()
	exe := put(t, dir, "codex", `#!/bin/sh
read hello; echo '{"id":0,"result":{}}'; echo '{"method":"news"}'
read ready; read ask
case "$ask" in *'"cwds":["'"$PWD"'"]'*'"method":"skills/list"'* | *'"method":"skills/list"'*'"cwds":["'"$PWD"'"]'*) ;; *) exit 1 ;; esac
echo '{"id":1,"result":{"data":[{"skills":[{"name":"pdf:pdf","description":"long","interface":{"shortDescription":"Make PDFs"},"enabled":true},{"name":"off","description":"x","enabled":false},{"name":"own","description":"Mine","enabled":true}]}]}}'
read rest
`, 0o700)
	real, _ := filepath.EvalSymlinks(dir)
	got := Asker{Dir: real, Env: os.Environ(), Which: only("codex", exe)}.List("codex")
	if want := []Command{{"$pdf:pdf", "Make PDFs", ""}, {"$own", "Mine", ""}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestAntigravity(t *testing.T) {
	home, repo := t.TempDir(), t.TempDir()
	put(t, filepath.Dir(repo), ".agents/skills/outside/SKILL.md", "---\ndescription: Not of this repository\n---\n", 0o600)
	put(t, repo, ".git/HEAD", "ref", 0o600)
	put(t, repo, ".agents/skills/ship/SKILL.md", "---\nname: ship\ndescription: >-\n  Send it\n  out\nother: x\n---\nText", 0o600)
	put(t, repo, "web/.agents/skills/look/SKILL.md", "---\r\ndescription: \"Look at the page\"\r\n---\r\n", 0o600)
	put(t, repo, ".agents/skills/empty/README.md", "", 0o600)
	put(t, home, ".gemini/config/skills/ship/SKILL.md", "---\ndescription: The person's own\n---\n", 0o600)
	put(t, home, ".gemini/config/skills/mine/SKILL.md", "No front matter", 0o600)
	got := Asker{Dir: filepath.Join(repo, "web"), Home: home}.List("agy")
	if want := []Command{{"/look", "Look at the page", ""}, {"/ship", "Send it out", ""}, {"/mine", "", ""}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestNotThere(t *testing.T) {
	a := Asker{Dir: t.TempDir(), Which: func(string) []string { return nil }}
	for _, kind := range []string{"claude", "codex", "shell", ""} {
		if got := a.List(kind); got == nil || len(got) != 0 {
			t.Fatalf("%s: %v", kind, got)
		}
	}
	if s := line(strings.Repeat("я", 20), 5); s != "яяяяя…" {
		t.Fatal(s)
	}
}
