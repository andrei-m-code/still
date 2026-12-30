package proc

import (
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"
	"time"
)

// TestMain also stands in for a program that starts another.
func TestMain(m *testing.M) {
	switch {
	case len(os.Args) > 2 && os.Args[1] == "parent":
		c := exec.Command(os.Args[0], "child", os.Args[2])
		c.Start()
		c.Wait()
	case len(os.Args) > 2 && os.Args[1] == "child":
		time.Sleep(20 * time.Second)
	default:
		os.Exit(m.Run())
	}
}

func TestWhatRunsBelow(t *testing.T) {
	const said = `fix the "tests" — now`
	c := exec.Command(os.Args[0], "parent", said)
	if err := c.Start(); err != nil {
		t.Fatal(err)
	}
	defer c.Process.Kill()
	var got []Process
	for range 100 {
		if got = Look().Below(c.Process.Pid); len(got) == 2 && slices.Contains(got[1].Argv, "child") {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if len(got) != 2 {
		t.Fatalf("not both of them: %+v", got)
	}
	defer func() {
		if p, err := os.FindProcess(got[1].PID); err == nil {
			p.Kill()
		}
	}()
	if got[0].PID != c.Process.Pid || got[0].Up != os.Getpid() || got[1].Up != c.Process.Pid {
		t.Errorf("who started whom: %+v", got)
	}
	if !slices.Equal(got[1].Argv[1:], []string{"child", said}) {
		t.Errorf("its words: %q", got[1].Argv)
	}
	if got[1].Own {
		t.Error("it has no terminal of its own")
	}
	if l := Look(); !l.RunBy(got[1].PID, "parent") || l.RunBy(got[1].PID, "other") || l.RunBy(got[1].PID, "") {
		t.Error("whose it is")
	}
	if got := Look().Below(1 << 30); len(got) != 0 {
		t.Errorf("one that isn't there: %+v", got)
	}
}

func TestALongCommandIsCut(t *testing.T) {
	got := short(append([]string{strings.Repeat("я", 400)}, make([]string, 50)...))
	if len(got) != 24 || !strings.HasSuffix(got[0], "я…") || len(got[0]) > 250 {
		t.Errorf("%d words, the first of %d bytes: %q", len(got), len(got[0]), got[0])
	}
}
