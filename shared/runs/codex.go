package runs

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
)

var codexSays = regexp.MustCompile(`(?m)^[ \t]*\[?[ \t]*"?(approval_policy|approvals_reviewer|sandbox_mode|default_permissions|profile)"?[ \t]*[.=\]]`)

// CodexOpen reports whether the config in Codex's folder leaves open when it asks before it leaves its sandbox: then
// Still has it ask. One that says anything of that, in a profile too, is left alone. native/System.swift has a copy.
func CodexOpen(home string) bool {
	raw, err := os.ReadFile(filepath.Join(home, "config.toml"))
	if err != nil {
		return errors.Is(err, fs.ErrNotExist)
	}
	return !codexSays.Match(raw)
}
