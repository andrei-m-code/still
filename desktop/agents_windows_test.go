package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/andrei-m-code/still/server/internal/runs"
)

// Stand-ins for claude and codex, installed as npm installs them: a script behind a batch launcher.
func TestAgentPrograms(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node is not installed")
	}
	bin := t.TempDir()
	scripts := map[string]string{
		"claude": `const fs = require('fs'), a = process.argv.slice(2)
if (a[0] === 'agents') console.log(JSON.stringify([{ sessionId: 's', kind: 'background', args: a.join(' ') }]))
else fs.writeFileSync(process.env.FAKE_HOME + '/.claude.json', JSON.stringify({ cachedUsageUtilization: { fetchedAtMs: 1, utilization: { asked: a.join(' ') } } }))`,
		"codex": `const say = o => console.log(JSON.stringify(o))
require('readline').createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line)
  if (m.id === 0) say({ id: 0, result: {} })
  if (m.method === 'account/rateLimits/read') say({ id: m.id, result: {
    rateLimits: { primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: 2 }, secondary: { usedPercent: 6, windowDurationMins: 10080, resetsAt: 3 } },
    rateLimitResetCredits: { availableCount: 2, credits: [{ status: 'available', expiresAt: 4 }, { status: 'used' }] } } })
})`,
	}
	for name, js := range scripts {
		os.WriteFile(filepath.Join(bin, name+".js"), []byte(js), 0o700)
		os.WriteFile(filepath.Join(bin, name+".cmd"), []byte("@ECHO off\r\nSET dp0=%~dp0\r\n\"%_prog%\"  \"%dp0%\\"+name+".js\" %*\r\n"), 0o700)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	h := fixture(t, nil)
	t.Setenv("FAKE_HOME", h.home)
	h.env = runs.NewEnv()
	for name := range scripts {
		if p := h.env.Which(name); !strings.EqualFold(filepath.Dir(p), bin) {
			t.Fatalf("%s would be run from %s", name, p)
		}
	}
	same(t, "agents", ask(t, h, "claude.agents", `{}`), `[{"args":"agents --json","kind":"background","sessionId":"s"}]`)
	same(t, "refresh", ask(t, h, "claude.usage.refresh", `{}`), `{"at":1,"limits":[],"session":null,"week":null}`)
	start := time.Now()
	got := ask(t, h, "codex.account", `{}`)
	if took := time.Since(start); took > 10*time.Second {
		t.Error("it waited for the timeout:", took)
	}
	if at, rest, ok := strings.Cut(got, ","); !ok || !strings.HasPrefix(at, `{"at":`) {
		t.Error("account:", got)
	} else {
		same(t, "account", rest, `"resets":[{"left":1,"name":"Limit reset","until":4000,"usable":true}],"session":{"pct":5,"resets":2000},"week":{"pct":6,"resets":3000}}`)
	}
}
