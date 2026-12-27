package runs

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

// npm installs a program as a batch file that starts it. Going through that would mean cmd.exe, whose quoting
// can't carry what a session passes (the hooks are JSON), so the file is read for what it starts, and that is
// started.

// Launch is the command that runs the program at path: the program itself, or, for a batch file npm made, what
// that file starts. Any other batch file is refused.
func Launch(path string) ([]string, error) {
	if ext := strings.ToLower(filepath.Ext(path)); ext != ".cmd" && ext != ".bat" {
		return []string{path}, nil
	}
	refused := fmt.Errorf("%s is a batch launcher, which Still can't start yet. Install the program's native build.", filepath.Base(path))
	words, ok := shimCommand(path)
	if !ok {
		return nil, refused
	}
	dir := filepath.Dir(path) + string(filepath.Separator)
	node := words[0] == "%_prog%" || strings.EqualFold(words[0], "node") || strings.HasSuffix(strings.ToLower(words[0]), `\node.exe`)
	cmd := make([]string, len(words))
	own := false // whether the last word is a file that came with the program
	for i, w := range words {
		if i == 0 && node {
			continue
		}
		file := strings.Contains(w, "%dp0%") || strings.Contains(w, "%~dp0")
		w = strings.NewReplacer("%~dp0", dir, "%dp0%", dir).Replace(w)
		if strings.Contains(w, "%") {
			return nil, refused
		}
		if file {
			if w = filepath.Clean(w); !Executable(w) {
				return nil, refused
			}
		}
		cmd[i], own = w, file
	}
	if !node {
		if !strings.Contains(words[0], "dp0") || !strings.EqualFold(filepath.Ext(cmd[0]), ".exe") {
			return nil, refused
		}
		return cmd, nil
	}
	if len(cmd) < 2 || !own {
		return nil, refused
	}
	// As the batch file does: the node.exe beside it, or else the one on the PATH.
	if cmd[0] = dir + "node.exe"; !Executable(cmd[0]) {
		p, err := exec.LookPath("node")
		if err != nil || !filepath.IsAbs(p) {
			return nil, fmt.Errorf("Node.js, which %s runs on, was not found on your PATH", filepath.Base(path))
		}
		cmd[0] = p
	}
	return cmd, nil
}

var shimSet = regexp.MustCompile(`(?i)^@?\s*SET\s+"?([^=\s"]+)=`)

// shimCommand reads an npm batch file and returns the words of the line that hands the arguments on.
func shimCommand(path string) (words []string, ok bool) {
	if st, err := os.Stat(path); err != nil || st.Size() > 8<<10 {
		return nil, false
	}
	raw, err := os.ReadFile(path)
	if err != nil || !strings.Contains(string(raw), "%~dp0") {
		return nil, false
	}
	last := ""
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(line)
		if m := shimSet.FindStringSubmatch(line); m != nil {
			// A variable of the program's own would be lost.
			if v := strings.ToLower(m[1]); v != "dp0" && v != "_prog" && v != "pathext" {
				return nil, false
			}
		}
		if strings.HasSuffix(line, "%*") {
			last = line
		}
	}
	words = batchWords(strings.TrimSuffix(last, "%*"))
	return words, last != "" && len(words) > 0
}

// batchWords splits the last command of a batch line: quotes hold a word together, & and | start a command.
func batchWords(line string) []string {
	var words []string
	var word strings.Builder
	quoted, begun := false, false
	end := func() {
		if begun {
			words = append(words, word.String())
		}
		word.Reset()
		begun = false
	}
	for _, c := range line {
		switch {
		case c == '"':
			quoted, begun = !quoted, true
		case quoted:
			word.WriteRune(c)
		case c == ' ' || c == '\t':
			end()
		case c == '&' || c == '|':
			words, begun = nil, false
			word.Reset()
		default:
			word.WriteRune(c)
			begun = true
		}
	}
	end()
	return words
}
