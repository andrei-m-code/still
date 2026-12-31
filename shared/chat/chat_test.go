package chat

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCut(t *testing.T) {
	for _, c := range []struct {
		s    string
		n    int
		want string
	}{{"", 3, ""}, {"abc", 3, "abc"}, {"abcd", 3, "abc…"}, {"ééé", 3, "ééé"}, {"éééé", 3, "ééé…"}, {"aé", 0, "…"}} {
		if got := cut(c.s, c.n); got != c.want {
			t.Errorf("cut(%q, %d) = %q, want %q", c.s, c.n, got, c.want)
		}
	}
}

// A line longer than one read takes is passed over, and what follows it is read.
func TestALineTooLongToRead(t *testing.T) {
	path := filepath.Join(t.TempDir(), "t.jsonl")
	said := `{"type":"user","message":{"content":"after it"}}` + "\n"
	long := `{"type":"user","message":{"content":"` + strings.Repeat("x", window) + `"}}` + "\n"
	if err := os.WriteFile(path, []byte(long+said), 0o600); err != nil {
		t.Fatal(err)
	}
	first := Read(path, 0, 0)
	if next, _ := first["next"].(int); next != window || len(first["entries"].([]map[string]any)) != 0 {
		t.Fatalf("the first read: next %v, %d entries", first["next"], len(first["entries"].([]map[string]any)))
	}
	then := Read(path, window, 0)
	entries := then["entries"].([]map[string]any)
	if next, _ := then["next"].(int); next != len(long)+len(said) || len(entries) != 1 || entries[0]["t"] != "after it" {
		t.Fatalf("the read after it: next %v, %v", then["next"], entries)
	}
}

// Claude Code marks a longer paste, which nobody has written and by which a message sent wouldn't be known again.
func TestAPasteReadsAsItWasSent(t *testing.T) {
	for in, want := range map[string]string{
		"<pasted_content id=\"244c\">\none\ntwo\n</pasted_content id=\"244c\">":           "one\ntwo",
		"look:\n\n<pasted_content id=\"1a\">\none\n</pasted_content id=\"1a\">\nand this": "look:\n\none\nand this",
		"what is <pasted_content id=\"x\"> for?":                                          "what is <pasted_content id=\"x\"> for?",
	} {
		if got := typed(in); got != want {
			t.Errorf("%q reads %q", in, got)
		}
	}
}
