package chat

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestReadCodex(t *testing.T) {
	item := func(s string) string {
		return `{"timestamp":"2026-12-29T01:02:03.004Z","type":"event_msg","payload":{"type":"item_completed","item":` + s + `}}`
	}
	file := filepath.Join(t.TempDir(), "rollout-x.jsonl")
	lines := []string{
		`{"type":"session_meta","payload":{"id":"x","cwd":"/p"}}`,
		`{"type":"turn_context","payload":{"model":"gpt-x"}}`,
		`{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"what Codex adds by itself"}]}}`,
		item(`{"type":"UserMessage","id":"1","content":[{"type":"text","text":"Fix it"}]}`),
		item(`{"type":"Reasoning","id":"2","summary_text":[]}`),
		item(`{"type":"CommandExecution","id":"3","command":["/bin/zsh","-lc","go test ./...\necho"],"status":"failed","aggregated_output":"no\n","exit_code":1}`),
		item(`{"type":"FileChange","id":"4","status":"completed","changes":{"/p/b":{"type":"add","content":"new"},"/p/a":{"type":"update","unified_diff":"--- a\n+++ a\n@@ -1 +1 @@\n same\n-old\n+new\n"}}}`),
		item(`{"type":"AgentMessage","id":"5","content":[{"type":"Text","text":"Done."}]}`),
		`{"type":"event_msg","payload":{"type":"turn_aborted"}}`,
	}
	if err := os.WriteFile(file, []byte(strings.Join(lines, "\n")+"\nhalf a li"), 0o600); err != nil {
		t.Fatal(err)
	}
	got := Of("codex", file, 0, 0)
	raw, _ := json.Marshal(got["entries"])
	const at = `"at":1798506123004,`
	want := `[{` + at + `"r":"u","t":"Fix it"},` +
		`{"a":"go test ./...",` + at + `"id":"3","n":"Bash","r":"tool"},{` + at + `"err":true,"id":"3","r":"res","t":"no"},` +
		`{"a":"/p/a",` + at + `"id":"4 0","is":"new","n":"Edit","r":"tool","was":"old"},{` + at + `"err":false,"id":"4 0","r":"res","t":""},` +
		`{"a":"/p/b",` + at + `"id":"4 1","is":"new","n":"Write","r":"tool"},{` + at + `"err":false,"id":"4 1","r":"res","t":""},` +
		`{` + at + `"r":"a","t":"Done."},{"r":"mark","t":"Interrupted"}]`
	if string(raw) != want {
		t.Errorf("read\n%s\nnot\n%s", raw, want)
	}
	if size := len(strings.Join(lines, "\n")) + 1; got["next"] != size || got["model"] != "gpt-x" {
		t.Errorf("next is %v, not %d, and the model %v", got["next"], size, got["model"])
	}
}
