package main

import (
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/andrei-m-code/still/shared/runs"
)

// fixture is a home of its own with what the agents keep in it, so nothing of this computer's is read.
func fixture(t *testing.T, files map[string]string) *host {
	home := t.TempDir()
	for name, text := range files {
		p := filepath.Join(home, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("CODEX_HOME", filepath.Join(home, ".codex"))
	return &host{home: home, data: home, env: runs.NewEnv()}
}

func ask(t *testing.T, h *host, method, args string) string {
	t.Helper()
	r, ok, err := h.agentCall(method, json.RawMessage(args))
	if !ok || err != nil {
		t.Fatalf("%s: answered %v, %v", method, ok, err)
	}
	b, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func same(t *testing.T, what, got, want string) {
	t.Helper()
	if got != want {
		t.Errorf("%s:\n got %s\nwant %s", what, got, want)
	}
}

func TestClaudeFiles(t *testing.T) {
	h := fixture(t, map[string]string{
		".claude.json": `{"cachedUsageUtilization":{"fetchedAtMs":5,"utilization":{
			"five_hour":{"utilization":12,"resets_at":"1970-01-01T00:00:01.500000+00:00"},"seven_day":null,
			"limits":[{"kind":"weekly","group":"g","percent":40,"resets_at":"1970-01-01T00:00:02Z","scope":{"model":{"display_name":"M"}}},{"kind":"none"}],
			"weekly_scoped_shares":[{"limit_index":0,"allowance_percent_of_weekly":50}],
			"cedar_ember":{"next_grant_id":"b","grants":[
				{"id":"a","resets_left":1,"clears":["model"],"percent_used":{"model":80,"seven_day":99}},
				{"id":"b","label":"Next","resets_left":2,"usable_now":false,"ends_at":"1970-01-01T00:00:03Z"},
				{"id":"c","resets_left":0}]},
			"extra_usage":{"is_enabled":true,"used_credits":250,"monthly_limit":1000,"utilization":25}}}}`,
		".claude/settings.json": `{"model":"opus","modelSettings":{"x":{"effortLevel":"high"},"y":{}}}`,
	})
	same(t, "usage", ask(t, h, "claude.usage", `{}`), `{"at":5,"extra":{"currency":"USD","limit":10,"pct":25,"used":2.5},`+
		`"limits":[{"allowance":50,"group":"g","kind":"weekly","name":"M","pct":40,"resets":2000}],`+
		`"resets":[{"left":2,"name":"Next","until":3000,"usable":false,"whole":true},{"left":1,"name":"Limit reset","usable":true,"used":80,"whole":false}],`+
		`"session":{"pct":12,"resets":1500},"week":null}`)
	same(t, "defaults", ask(t, h, "agent.defaults", `{"kind":"claude"}`), `{"efforts":{"x":"high"},"model":"opus"}`)

	none := fixture(t, nil)
	same(t, "no usage", ask(t, none, "claude.usage", `{}`), `null`)
	same(t, "no defaults", ask(t, none, "agent.defaults", `{"kind":"claude"}`), `{}`)
}

func TestCodexFiles(t *testing.T) {
	const id = "0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
	line := func(at, limits string) string {
		return `{"timestamp":"` + at + `","payload":{"rate_limits":` + limits + "}}\r\n"
	}
	h := fixture(t, map[string]string{
		".codex/sessions/2026/01/02/rollout-2026-01-02T00-00-00-" + id + ".jsonl": line("1970-01-01T00:00:02.000Z", `{"primary":{"used_percent":1,"window_minutes":300,"resets_at":7},"secondary":{"used_percent":2,"window_minutes":10080,"resets_at":8}}`) +
			line("1970-01-01T00:00:01.000Z", `{"secondary":{"used_percent":3,"window_minutes":10080,"resets_at":9}}`) +
			line("1970-01-01T00:00:04.000Z", `{"secondary":{"used_percent":5,"window_minutes":10080,"resets_at":11}},"long":"`+strings.Repeat("x", 50_000)+`"`) + // too long to be a reading: passed over
			line("1970-01-01T00:00:03.000Z", `{"primary":{"used_percent":4,"window_minutes":300,"resets_at":10}}`) +
			line("1970-01-01T00:00:03.500Z", `{"limit_id":"premium","primary":null,"secondary":null}`) + // what follows a limit used up: no reading
			"{\"type\":\"other\"}\r\n",
		".codex/models_cache.json": `{"models":[{"slug":"m1","visibility":"list","display_name":"One","default_reasoning_level":"low","supported_reasoning_levels":[{"effort":"low"},{"effort":"high"}]},{"slug":"m2","visibility":"hide"}]}`,
		".codex/config.toml":       "model = \"m1\"\r\nmodel_reasoning_effort=\"high\"\r\n[profiles.x]\r\nmodel = \"other\"\r\n",
	})
	same(t, "models", ask(t, h, "codex.models", `{}`), `[{"effort":"low","efforts":["low","high"],"id":"m1","name":"One"}]`)
	same(t, "defaults", ask(t, h, "agent.defaults", `{"kind":"codex"}`), `{"effort":"high","model":"m1"}`)
	same(t, "usage", ask(t, h, "codex.usage", `{}`), `{"at":3000,"session":{"pct":4,"resets":10000},"week":null}`)
	same(t, "history", ask(t, h, "codex.usage.history", `{}`), `[[1000,3,9000],[2000,2,8000]]`)
	if got := ask(t, h, "codex.session", `{"id":"0199aaaa-bbbb-cccc-dddd-ee"}`); !strings.HasPrefix(got, `{"id":"`+id+`","path":"`) || strings.Contains(got, `\\`) {
		t.Error("a cut id:", got)
	}
	same(t, "short id", ask(t, h, "codex.session", `{"id":"0199"}`), `null`)

	none := fixture(t, nil)
	for method, want := range map[string]string{"codex.models": `[]`, "codex.usage": `null`, "codex.usage.history": `[]`} {
		same(t, method, ask(t, none, method, `{}`), want)
	}
}

func TestChat(t *testing.T) {
	long := strings.Repeat("é", 700)
	whole := `{"type":"user","message":{"content":"<system-reminder>\nx\n</system-reminder>\n hello "}}
{"type":"user","isMeta":true,"message":{"content":"meta"}}
{"type":"assistant","message":{"content":[{"type":"text","text":"hi"},{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls\r\nrm"}},{"type":"tool_use","id":"h","name":"SubagentHandback","input":{"message":"done"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"h","content":"gone"},{"type":"tool_result","tool_use_id":"t1","is_error":true,"content":[{"type":"text","text":"` + long + `"},{"type":"image"}]}]}}
`
	h := fixture(t, map[string]string{"t.jsonl": whole + `{"type":"user","mess`})
	path, _ := json.Marshal("/" + web(filepath.Join(h.home, "t.jsonl"))) // as the page sends it
	read := func(from int) string {
		b, _ := json.Marshal(from)
		return ask(t, h, "claude.chat", `{"path":`+string(path)+`,"from":`+string(b)+`}`)
	}
	n, _ := json.Marshal(len(whole))
	got := read(0)
	same(t, "all", got, `{"entries":[{"r":"u","t":"hello"},{"r":"a","t":"hi"},{"a":"ls","id":"t1","n":"Bash","r":"tool"},{"r":"a","t":"done"},`+
		`{"err":true,"id":"t1","r":"res","t":"`+long[:1200]+`…"}],"next":`+string(n)+`,"reset":false}`)
	same(t, "nothing new", read(len(whole)), `{"entries":[],"next":`+string(n)+`,"reset":false}`)
	if again := read(1 << 20); again != strings.Replace(got, `"reset":false`, `"reset":true`, 1) {
		t.Error("a file that shrank:", again)
	}
	same(t, "missing", ask(t, h, "claude.chat", `{"path":"/no/such","from":0}`), `{"error":"missing"}`)
}

func TestPorts(t *testing.T) {
	if runtime.GOOS == "darwin" {
		t.Skip("ports are read from /proc, which a Mac lacks: the Mac app has its own reader")
	}
	var want []int
	for _, at := range []string{"127.0.0.1:0", "[::1]:0"} {
		l, err := net.Listen("tcp", at)
		if err != nil {
			t.Fatal(err)
		}
		defer l.Close()
		want = append(want, l.Addr().(*net.TCPAddr).Port)
	}
	has := func(ports []int) bool { return slices.Contains(ports, want[0]) && slices.Contains(ports, want[1]) }
	me, parent := os.Getpid(), os.Getppid()
	got := scanPorts(map[string]int{"me": me, "tree": parent, "skipped": me}, []string{"tree", "skipped"})
	if !has(got["me"]) {
		t.Error("its own ports:", got["me"], want)
	}
	if !has(got["tree"]) {
		t.Error("a child's ports:", got["tree"], want)
	}
	if has(got["skipped"]) {
		t.Error("the root's ports were not left out:", got["skipped"])
	}
}
