package main

import (
	"testing"
	"time"
)

func TestAntigravityFiles(t *testing.T) {
	const id = "24d15785-1119-4fe9-ad07-8971a56319d7"
	h := fixture(t, map[string]string{
		".gemini/antigravity-cli/settings.json":               `{"model":"Gemini Neon (High)","trustedWorkspaces":["/w"]}`,
		".gemini/antigravity-cli/conversations/" + id + ".db": "x",
	})
	same(t, "defaults", ask(t, h, "agent.defaults", `{"kind":"agy"}`), `{"model":"Gemini Neon (High)"}`)
	same(t, "session", ask(t, h, "agy.session", `{"id":"`+id+`"}`), `{"id":"`+id+`","path":"`+web(h.home)+`/.gemini/antigravity-cli/conversations/`+id+`.db"}`)
	same(t, "no session", ask(t, h, "agy.session", `{"id":"../../settings"}`), `null`)
	same(t, "nothing saved", ask(t, fixture(t, nil), "agent.defaults", `{"kind":"agy"}`), `{}`)
}

func TestAntigravityAnswers(t *testing.T) {
	list := agyModelList("Fetching available models...\ngemini-4-neon-high\tGemini Neon (High)\r\ngemini-pro-orchestrator\tOrchestrator\n\n")
	if len(list) != 2 || object(list[0])["id"] != "gemini-4-neon-high" || object(list[0])["name"] != "Gemini Neon (High)" {
		t.Errorf("models: %v", list)
	}
	got := object(agyQuota([]byte(`{"command":{"data":{"groups":[{"buckets":[{"id":"gemini-5h","remaining_fraction":0.75}]},{"buckets":[{"id":"3p-weekly","remaining_fraction":1}]}]}}}`), time.UnixMilli(7)))
	if q := object(got["quota"]); got["at"] != int64(7) || len(q) != 2 || object(q["gemini-5h"])["remaining_fraction"] != 0.75 {
		t.Errorf("usage: %v", got)
	}
	if agyQuota([]byte("sign in first"), time.Now()) != nil {
		t.Error("usage without an answer")
	}
}
