package files

import (
	"path/filepath"
	"testing"
)

// A junction needs no rights to make, and filepath.EvalSymlinks walks past it.
func TestAJunctionLeadsWhereItPoints(t *testing.T) {
	top, elsewhere := Real(t.TempDir()), Real(t.TempDir())
	write(t, filepath.Join(elsewhere, "sub", "secret"), "x")
	write(t, filepath.Join(top, "a.txt"), "x")
	link(t, elsewhere, filepath.Join(top, "way-out"))
	for path, want := range map[string]string{
		filepath.Join(top, "a.txt"):                    filepath.Join(top, "a.txt"),
		filepath.Join(top, "way-out"):                  elsewhere,
		filepath.Join(top, "way-out", "sub", "secret"): filepath.Join(elsewhere, "sub", "secret"),
		filepath.Join(top, "nothing"):                  filepath.Join(top, "nothing"),
	} {
		if got := Real(path); got != want {
			t.Errorf("Real(%q) = %q, want %q", path, got, want)
		}
	}
}
