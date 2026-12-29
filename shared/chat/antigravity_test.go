package chat

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const agyLines = `{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","created_at":"2026-12-28T04:31:37Z","content":"<USER_REQUEST>\nList it, then ask\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe time\n</ADDITIONAL_METADATA>"}
{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","model":"gemini-4-hydrogen-low","thinking":"hidden","content":"Looking.","tool_calls":[{"name":"run_command","args":{"CommandLine":"\"ls -la\"","WaitMsBeforeAsync":"5000"}},{"name":"edit_file","args":{"Path":"\"/w/a.txt\"","Target":"\"old\"","Replacement":"\"new\""}}]}
{"step_index":2,"source":"MODEL","type":"GENERIC","status":"DONE","exit_code":1,"content":"Created At: x\nCompleted At: y\nno such file"}
{"step_index":3,"source":"MODEL","type":"GENERIC","status":"DONE","content":"Created At: x\nedited"}
{"step_index":4,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"ask_question","args":{"questions":"[{\"is_multi_select\":true,\"options\":[\"red\",\"green\"],\"question\":\"Pick colours\"}]"}}]}
{"step_index":5,"source":"MODEL","type":"GENERIC","status":"DONE","content":"Created At: x\nDuration: 12s\nA1: red, green"}
{"step_index":6,"source":"SYSTEM","type":"SYSTEM_MESSAGE","status":"DONE","content":"not from the user"}
{"step_index":7,"source":"MODEL","type":"PLANNER_RESPONSE","status":"CANCELED","content":"Do"}
`

func TestReadAntigravity(t *testing.T) {
	file := filepath.Join(t.TempDir(), "transcript.jsonl")
	if err := os.WriteFile(file, []byte(agyLines+`{"step_index":8,"unfinished`), 0o600); err != nil {
		t.Fatal(err)
	}
	r := ReadAntigravity(file, 0, 0)
	raw, _ := json.Marshal(r["entries"])
	var got []struct {
		R, T, N, A, ID, Was, Is string
		Err                     bool
		Q                       []struct {
			Question    string
			MultiSelect bool
			Options     []struct{ Label string }
		}
		Answers map[string]string
	}
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	var roles []string
	for _, e := range got {
		roles = append(roles, e.R)
	}
	if s := strings.Join(roles, " "); s != "u a tool tool res res tool res a mark" {
		t.Fatalf("entries: %s", s)
	}
	if got[0].T != "List it, then ask" || strings.Contains(string(raw), "hidden") || strings.Contains(string(raw), "not from the user") {
		t.Fatalf("text: %s", raw)
	}
	if got[2].N != "Bash" || got[2].A != "ls -la" || got[2].ID != got[4].ID || !got[4].Err || got[4].T != "no such file" {
		t.Fatalf("command: %+v %+v", got[2], got[4])
	}
	if got[3].N != "Edit" || got[3].Was != "old" || got[3].Is != "new" || got[3].ID != got[5].ID || got[5].Err {
		t.Fatalf("edit: %+v %+v", got[3], got[5])
	}
	if q := got[6].Q; len(q) != 1 || q[0].Question != "Pick colours" || !q[0].MultiSelect || len(q[0].Options) != 2 || got[7].Answers["1"] != "red, green" {
		t.Fatalf("question: %+v %+v", got[6], got[7])
	}
	if r["next"] != len(agyLines) || r["model"] != "gemini-4-hydrogen-low" {
		t.Fatalf("next %v model %v", r["next"], r["model"])
	}
	// A result read apart from its call still names it.
	from := strings.Index(agyLines, `{"step_index":3`)
	if e := ReadAntigravity(file, from, 0)["entries"].([]map[string]any); e[0]["id"] != got[3].ID {
		t.Fatalf("apart: %v", e[0])
	}
}

func TestAntigravityNamesPictures(t *testing.T) {
	path := filepath.Join(t.TempDir(), "transcript.jsonl")
	line := `{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","content":"<USER_REQUEST>\nWhat is it?\n</USER_REQUEST>","media":[{"mime_type":"image/png","uri":"/a.png"}]}` + "\n"
	if err := os.WriteFile(path, []byte(line), 0o600); err != nil {
		t.Fatal(err)
	}
	got := ReadAntigravity(path, 0, 0)["entries"].([]map[string]any)
	if len(got) != 1 || got[0]["t"] != "[Image] What is it?" {
		t.Errorf("read as %v", got)
	}
}
