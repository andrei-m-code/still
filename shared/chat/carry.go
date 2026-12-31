package chat

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// most is how much of a transcript's end is looked through for where its last summary begins.
const most = 64 << 20

var conversation = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

// Tail is the part of a Claude conversation it goes on from: the records since it was last summarized, with the
// messages the summary kept. All of it, when it never was. Claude's own bookkeeping, most of the file, stays out. The
// page takes what an export needs of it (carry.ts). It is "" where there is no such part.
func Tail(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return ""
	}
	from := max(0, st.Size()-most)
	data := make([]byte, st.Size()-from)
	if n, _ := f.ReadAt(data, from); n < len(data) {
		data = data[:n]
	}
	if from > 0 {
		data = data[bytes.IndexByte(data, '\n')+1:]
	}
	at, kept := -1, map[string]bool{}
	for end := len(data); at < 0; {
		i := bytes.LastIndex(data[:end], []byte(`"subtype":"compact_boundary"`))
		if i < 0 {
			break
		}
		end = bytes.LastIndexByte(data[:i], '\n') + 1
		line, _, _ := bytes.Cut(data[end:], []byte("\n"))
		var o struct {
			Type            string
			CompactMetadata struct {
				PreservedMessages struct{ UUIDs, AllUUIDs []string }
			}
		}
		if json.Unmarshal(line, &o) != nil || o.Type != "system" {
			continue
		}
		at = end
		for _, id := range append(o.CompactMetadata.PreservedMessages.UUIDs, o.CompactMetadata.PreservedMessages.AllUUIDs...) {
			kept[id] = true
		}
	}
	if at < 0 {
		if from > 0 {
			return ""
		}
		at = 0
	}
	var out bytes.Buffer
	for pos := 0; pos < len(data); {
		line, _, _ := bytes.Cut(data[pos:], []byte("\n"))
		if bytes.Contains(line, []byte(`"parentUuid":`)) && (pos >= at || len(kept) > 0 && kept[recordID(line)]) {
			out.Write(line)
			out.WriteByte('\n')
		}
		pos += len(line) + 1
	}
	return out.String()
}

func recordID(line []byte) string {
	for rest := line; ; {
		_, after, ok := bytes.Cut(rest, []byte(`"uuid":"`))
		if !ok {
			return ""
		}
		if id, _, ok := bytes.Cut(after, []byte(`"`)); ok && conversation.Match(id) {
			return string(id)
		}
		rest = after
	}
}

// Keep puts a conversation that came with an import where Claude looks for those of the folder cwd. One that is here
// already, in any folder, is never written over.
func Keep(home, id, cwd, text string) error {
	if !conversation.MatchString(id) || cwd == "" || text == "" {
		return errors.New("Bad request")
	}
	all := filepath.Join(home, ".claude", "projects")
	if have, _ := filepath.Glob(filepath.Join(globbed(all), "*", id+".jsonl")); len(have) > 0 {
		return errors.New("That conversation is here already.")
	}
	name := regexp.MustCompile(`[^A-Za-z0-9]`).ReplaceAllString(cwd, "-")
	dir := filepath.Join(all, name[:min(len(name), 200)])
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.Join(dir, id+".jsonl"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, err = f.WriteString(text)
	return errors.Join(err, f.Close())
}

// globbed is a path with nothing in it that Glob would take for a pattern.
func globbed(path string) string {
	if filepath.Separator == '\\' {
		return path // no way to escape there, and its names hold neither * nor ?
	}
	return strings.NewReplacer(`\`, `\\`, `*`, `\*`, `?`, `\?`, `[`, `\[`).Replace(path)
}
