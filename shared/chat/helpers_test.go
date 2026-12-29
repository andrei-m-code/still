package chat

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// What is read of the subagents in a transcript, a line each: the call, its own id, its state, how long, its report.
func helpersIn(t *testing.T, lines string, read func(string, int, int) map[string]any) []string {
	t.Helper()
	file := filepath.Join(t.TempDir(), "transcript.jsonl")
	if err := os.WriteFile(file, []byte(lines), 0o600); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(read(file, 0, 0)["entries"])
	var got []struct {
		R, T, ID string
		Agent    *struct {
			ID, State string
			Ms        json.Number
		}
	}
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, e := range got {
		if e.Agent != nil {
			out = append(out, strings.Join([]string{e.R, e.ID, e.Agent.ID, e.Agent.State, e.Agent.Ms.String(), e.T}, "|"))
		}
	}
	return out
}

func agyFile(t *testing.T, lines string) string {
	t.Helper()
	file := filepath.Join(t.TempDir(), "transcript.jsonl")
	if err := os.WriteFile(file, []byte(lines), 0o600); err != nil {
		t.Fatal(err)
	}
	return file
}

func TestReadHelpers(t *testing.T) {
	user := func(o string) string { return `{"type":"user","timestamp":"2026-12-29T08:00:00Z",` + o + "}\n" }
	result := func(call, r string) string {
		return user(`"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"` + call + `","content":[{"type":"text","text":"Async agent launched successfully. (internal)"}]}]},"toolUseResult":` + r)
	}
	said := func(id, call, status, about, result string) string {
		return `<task-notification>\n<task-id>` + id + `</task-id>\n<tool-use-id>` + call + `</tool-use-id>\n<status>` + status + `</status>\n<summary>` + about + `</summary>\n<result>` + result + `</result>\n<usage><duration_ms>4200</duration_ms></usage>\n</task-notification>`
	}
	notice := func(text string) string {
		return user(`"origin":{"kind":"task-notification"},"message":{"role":"user","content":"` + text + `"}`)
	}
	lines := result("c1", `{"status":"async_launched","agentId":"a1"}`) +
		result("c2", `{"status":"completed","agentId":"a2","totalDurationMs":1500,"content":[{"type":"text","text":"In front."}]}`) +
		result("c3", `{"status":"completed","agentId":"a3","content":[],"handbackReport":{"text":"Handed back."}}`) +
		user(`"isMeta":true,"origin":{"kind":"peer","from":"a1","handback":true,"handbackReportText":"The report."},"message":{"role":"user","content":"Message from a1"}`) +
		notice(said("a1", "c1", "completed", `Agent \"Look\" is waiting on its own background tasks`, "Not yet")) +
		notice(said("a1", "c1", "completed", `Agent \"Look\" finished`, "This agent's report was delivered to you as a message")) +
		notice(said("a4", "c4", "failed", `Agent \"Try\" failed`, "It broke")) +
		`{"type":"attachment","attachment":{"type":"queued_command","commandMode":"task-notification","prompt":"` + said("a5", "c5", "killed", `Agent \"Wait\" was stopped`, "") + `"}}` + "\n" +
		notice(said("a1", "c1", "stopped", `Background agent \"Look\" didn't finish`, "")) +
		result("c7", `{"success":true,"resumedAgentId":"a1"}`) +
		notice(said("b1", "c6", "completed", `Background command \"npm test\" completed`, "ok"))
	want := []string{
		"res|c1|a1|running||", "res|c2|a2|done|1500|In front.", "res|c3|a3|done||Handed back.", "res||a1|||The report.",
		"res|c1|a1|running|4200|", "res|c1|a1|done|4200|", "res|c4|a4|failed|4200|It broke", "res|c5|a5|stopped|4200|", "res|c1|a1|stopped|4200|",
		"res|c7|a1|running||Async agent launched successfully. (internal)",
	}
	if got := helpersIn(t, lines, Read); strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestReadAntigravityHelpers(t *testing.T) {
	lines := `{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"invoke_subagent","args":{"Prompt":"\"Look\""}}]}
{"step_index":2,"source":"MODEL","type":"GENERIC","status":"DONE","content":"Created At: x\nCreated the following subagent: {\n  \"conversationId\":  \"aa-1\"\n}"}
{"step_index":3,"source":"SYSTEM","type":"SYSTEM_MESSAGE","status":"DONE","content":"<SYSTEM_MESSAGE> sender=aa-1 priority=x content=All good.</SYSTEM_MESSAGE>"}
{"step_index":4,"source":"SYSTEM","type":"SYSTEM_MESSAGE","status":"DONE","content":"<SYSTEM_MESSAGE> sender=aa-1/task-3 priority=x content=exit 0</SYSTEM_MESSAGE>"}
{"step_index":6,"source":"MODEL","type":"GENERIC","status":"DONE","content":"Created At: x\nMessage sent to \"aa-1\"."}
{"step_index":5,"source":"SYSTEM","type":"SYSTEM_MESSAGE","status":"DONE","content":"<SYSTEM_MESSAGE> sender=system priority=x content=a notice</SYSTEM_MESSAGE>"}
`
	if e := ReadAntigravity(agyFile(t, `{"step_index":0,"type":"SYSTEM_MESSAGE","content":"<SYSTEM_MESSAGE> sender=aa-0 priority=x content=Look.</SYSTEM_MESSAGE>"}`+"\n"), 0, 0)["entries"].([]map[string]any); len(e) != 1 || e[0]["r"] != "u" || e[0]["t"] != "Look." {
		t.Errorf("a subagent's task: %v", e)
	}
	want := []string{"res|2|aa-1|running||", "res||aa-1|done||All good.", `res|6|aa-1|running||Message sent to "aa-1".`}
	if got := helpersIn(t, lines, ReadAntigravity); strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestReadCodexHelpers(t *testing.T) {
	did := func(kind, name string) string {
		return `{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"SubAgentActivity","id":"x","kind":"` + kind + `","agent_thread_id":"th-` + name + `","agent_path":"/root/` + name + `"}}}` + "\n"
	}
	said := func(who, text string) string {
		return `{"type":"response_item","payload":{"type":"agent_message","author":"` + who + `","content":[{"type":"input_text","text":"Message Type: FINAL_ANSWER\nTask name: /root\nSender: x\nPayload:\n` + text + `"}]}}` + "\n"
	}
	lines := `{"type":"session_meta","payload":{"id":"b","thread_source":"subagent","forked_from_id":"a"}}` + "\n" +
		did("started", "its_callers") + `{"type":"event_msg","payload":{"type":"turn_aborted"}}` + "\n" +
		did("started", "read_docs") + did("completed", "read_docs") + said("/root/read_docs", "One.\\nTwo.") +
		did("interacted", "read_docs") + did("started", "wait") + did("interrupted", "wait") + said("/root/wait", "")
	want := []string{
		"res|/root/read_docs|th-read_docs|running||", "res|/root/read_docs|th-read_docs|done||", "res|/root/read_docs||||One.\nTwo.",
		"res|/root/read_docs|th-read_docs|running||", "res|/root/wait|th-wait|running||", "res|/root/wait|th-wait|stopped||",
	}
	if got := helpersIn(t, strings.ReplaceAll(lines, `\\n`, `\n`), ReadCodex); strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	file := filepath.Join(t.TempDir(), "rollout.jsonl")
	if err := os.WriteFile(file, []byte(lines), 0o600); err != nil {
		t.Fatal(err)
	}
	if e := ReadCodex(file, 0, 0)["entries"].([]map[string]any); e[0]["n"] != "Agent" || e[0]["a"] != "Read docs" || e[0]["id"] != "/root/read_docs" {
		t.Errorf("the call: %v", e[0])
	}
}
