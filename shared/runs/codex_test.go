package runs

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCodexOpen(t *testing.T) {
	if !CodexOpen(t.TempDir()) {
		t.Error("with no config it isn't open")
	}
	for text, want := range map[string]bool{
		"model = \"m\"\n[projects.\"/a/profile\"]\ntrust_level = \"trusted\"\n[profiles.x]\nmodel = \"n\"\n": true,
		"# approval_policy = \"never\"\n":                     true,
		"note = \"approval_policy = never\"\n":                true,
		"model = \"m\"\r\napproval_policy = \"never\"\r\n":    false,
		"approval_policy = { granular = { rules = true } }\n": false,
		"[approval_policy.granular]\nrules = true\n":          false,
		"sandbox_mode=\"danger-full-access\"\n":               false,
		"approvals_reviewer = \"auto_review\"\n":              false,
		"profile = \"x\"\n":                                   false,
		"[profiles.x]\n  approval_policy = \"never\"\n":       false,
	} {
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, "config.toml"), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		if got := CodexOpen(dir); got != want {
			t.Errorf("%q is open: %v", text, got)
		}
	}
}
