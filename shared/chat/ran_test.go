package chat

import "testing"

// A command that names an agent goes along whole, whatever was said of it: the page tells by it whose logo it gets.
func TestCommandsThatNameAnAgent(t *testing.T) {
	const cmd = "cd run\ncodex exec - < brief.md"
	var got []map[string]any
	codexItem(map[string]any{"type": "CommandExecution", "id": "1", "command": []any{"/bin/zsh", "-lc", cmd}}, func(e map[string]any) { got = append(got, e) })
	if got[0]["a"] != "cd run" || got[0]["run"] != cmd {
		t.Errorf("Codex's reads %v", got[0])
	}
	if e := agyCall(map[string]any{"name": "run_command", "args": map[string]any{"CommandLine": cmd}}, "1"); e["run"] != cmd {
		t.Errorf("Antigravity's reads %v", e)
	}
	e := map[string]any{}
	if ran(e, "go test ./..."); len(e) > 0 {
		t.Errorf("any other command goes along: %v", e)
	}
}
