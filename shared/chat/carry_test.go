package chat

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func record(n int) string { return fmt.Sprintf("00000000-0000-4000-8000-%012d", n) }

func TestTail(t *testing.T) {
	msg := func(n, up int, text string) string {
		return fmt.Sprintf(`{"parentUuid":"%s","type":"user","message":{"role":"user","content":"%s"},"uuid":"%s"}`, record(up), text, record(n))
	}
	own := `{"type":"api-request-blob","message":"tools","sessionId":"x"}`
	boundary := func(n int, kept string) string {
		return fmt.Sprintf(`{"parentUuid":null,"type":"system","subtype":"compact_boundary","compactMetadata":{"preservedMessages":{"uuids":[%s]}},"uuid":"%s"}`, kept, record(n))
	}
	path := filepath.Join(t.TempDir(), "a.jsonl")
	write := func(lines ...string) string {
		t.Helper()
		if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		return Tail(path)
	}
	if got := write(own, msg(1, 0, "one"), own, msg(2, 1, "two")); got != msg(1, 0, "one")+"\n"+msg(2, 1, "two")+"\n" {
		t.Errorf("never summarized: %s", got)
	}
	// What stands in a message's text isn't a boundary, and only the last one counts.
	said := msg(8, 7, `\"subtype\":\"compact_boundary\"`)
	got := write(msg(1, 0, "old"), boundary(2, ""), msg(3, 2, "gone"), msg(4, 3, "kept"), own, boundary(5, `"`+record(4)+`"`), msg(6, 5, "summary"), own, said)
	if want := strings.Join([]string{msg(4, 3, "kept"), boundary(5, `"`+record(4)+`"`), msg(6, 5, "summary"), said}, "\n") + "\n"; got != want {
		t.Errorf("since the last summary:\n%s\nwant\n%s", got, want)
	}
	if Tail(path+"x") != "" {
		t.Error("a file that isn't there")
	}
}

func TestKeep(t *testing.T) {
	home := filepath.Join(t.TempDir(), "a[b]")
	id := record(1)
	if err := Keep(home, id, "/Users/me/my.app", "{}\n"); err != nil {
		t.Fatal(err)
	}
	at := filepath.Join(home, ".claude", "projects", "-Users-me-my-app", id+".jsonl")
	if b, err := os.ReadFile(at); err != nil || string(b) != "{}\n" {
		t.Fatalf("%q %v", b, err)
	}
	if Keep(home, id, "/elsewhere", "other") == nil {
		t.Error("a conversation that is here was written again")
	}
	for _, bad := range []string{"", "../x", "abc", id + "/../y"} {
		if Keep(home, bad, "/x", "{}") == nil {
			t.Errorf("took the id %q", bad)
		}
	}
}
