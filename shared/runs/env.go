package runs

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

// Env is the environment sessions start in: the one the user's login shell would have, so that PATH and the
// rest are what they are used to in a terminal, however the server itself was started.
type Env struct {
	Shell string
	Home  string
	base  map[string]string // the little a login shell is started from

	mu    sync.Mutex
	full  map[string]string // what the login shell has, once it was asked
	guess bool              // the shell gave no answer, and full is the usual places
	asked time.Time
}

// NewEnv prepares the environment of the user the server runs as.
func NewEnv() *Env {
	home, _ := os.UserHomeDir()
	if runtime.GOOS == "windows" {
		return windowsEnv(home)
	}
	name := os.Getenv("USER")
	shell := os.Getenv("SHELL")
	if u, err := user.Current(); err == nil {
		name = u.Username
		if home == "" {
			home = u.HomeDir
		}
	}
	if s := loginShell(name); s != "" {
		shell = s
	}
	if shell == "" {
		shell = "/bin/sh"
	}
	base := map[string]string{"HOME": home, "USER": name, "LOGNAME": name, "SHELL": shell, "PATH": "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", "TMPDIR": os.TempDir()}
	for _, k := range []string{"LANG", "LC_ALL", "LC_CTYPE", "SSH_AUTH_SOCK", "XDG_RUNTIME_DIR"} {
		if v := os.Getenv(k); v != "" {
			base[k] = v
		}
	}
	if base["LANG"] == "" && base["LC_ALL"] == "" {
		base["LANG"] = "en_US.UTF-8"
	}
	return &Env{Shell: shell, Home: home, base: base}
}

// windowsEnv has no login shell to ask: what Still was started with is the user's own.
func windowsEnv(home string) *Env {
	shell := "powershell.exe"
	for _, n := range []string{"pwsh", "powershell"} {
		if p, err := exec.LookPath(n); err == nil {
			shell = p
			break
		}
	}
	base := map[string]string{}
	for _, kv := range os.Environ() {
		if k, v, ok := strings.Cut(kv, "="); ok && k != "" { // "=C:" and the like are cmd's own
			base[k] = v
		}
	}
	for _, k := range drop {
		unset(base, k)
	}
	return &Env{Shell: shell, Home: home, base: base}
}

// unset removes a variable. Windows takes names without regard to case.
func unset(env map[string]string, key string) {
	for k := range env {
		if k == key || runtime.GOOS == "windows" && strings.EqualFold(k, key) {
			delete(env, k)
		}
	}
}

// put sets a variable, over one of the same name however it is written.
func put(env map[string]string, k, v string) {
	unset(env, k)
	env[k] = v
}

// loginShell asks the system which shell the user logs in with.
func loginShell(name string) string {
	if name == "" {
		return ""
	}
	if runtime.GOOS == "darwin" {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second) // nothing starts before this answers
		defer cancel()
		out, err := exec.CommandContext(ctx, "dscl", ".", "-read", "/Users/"+name, "UserShell").Output()
		if f := strings.Fields(string(out)); err == nil && len(f) == 2 {
			return f[1]
		}
		return ""
	}
	raw, _ := os.ReadFile("/etc/passwd")
	for _, line := range strings.Split(string(raw), "\n") {
		if f := strings.Split(line, ":"); len(f) >= 7 && f[0] == name {
			return f[6]
		}
	}
	return ""
}

// marker separates what the shell's own start files print from the environment that follows.
const marker = "__STILL_ENV_7f3a__"

// drop are variables of the shell that was asked, not of the session to come.
var drop = []string{"_", "SHLVL", "PWD", "OLDPWD", "TERM", "TERM_PROGRAM", "TERM_PROGRAM_VERSION", "TERM_SESSION_ID", "CLAUDECODE",
	"CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "STILL_SOCK", "STILL_RUN_ID", "STILL_DATA_DIR", "STILL_HIDDEN", "STILL_DEBUG",
	"STILL_DEBUG_PORT"}

// shellEnv is the login shell's environment. The first to need it waits for the shell. A shell that gave no
// answer (too slow, as on a computer that has just started) leaves the usual places to look in, and is asked
// again now and then with nobody waiting: or a server would start sessions without the user's PATH for weeks.
func (e *Env) shellEnv() map[string]string {
	e.mu.Lock()
	defer e.mu.Unlock()
	switch {
	case e.full == nil:
		e.full, e.guess = e.resolve()
		e.asked = time.Now()
	case e.guess && time.Since(e.asked) > time.Minute:
		e.asked = time.Now() // one at a time: the shell is given up on long before the next
		go func() {
			if full, guess := e.resolve(); !guess {
				e.mu.Lock()
				e.full, e.guess = full, false
				e.mu.Unlock()
			}
		}()
	}
	return e.full
}

// resolve asks the login shell, and says whether it had to guess.
func (e *Env) resolve() (full map[string]string, guess bool) {
	if runtime.GOOS == "windows" {
		return e.base, false
	}
	env := map[string]string{}
	for k, v := range e.base {
		env[k] = v
	}
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, e.Shell, "-ilc", "printf '%s' "+marker+"; command env -0")
	cmd.Dir = e.Home
	cmd.Env = list(e.base)
	cmd.WaitDelay = time.Second // a start file may leave something running that holds the output open
	out, _ := cmd.Output()
	if i := bytes.LastIndex(out, []byte(marker)); i >= 0 {
		for _, kv := range bytes.Split(out[i+len(marker):], []byte{0}) {
			if k, v, ok := strings.Cut(string(kv), "="); ok && k != "" {
				env[k] = v
			}
		}
	} else {
		guess = true
		env["PATH"] = strings.Join([]string{"/opt/homebrew/bin", "/usr/local/bin", filepath.Join(e.Home, ".local/bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"}, ":")
	}
	for _, k := range drop {
		delete(env, k)
	}
	return env, guess
}

// For makes the environment of a new session: the login shell's (or, with login set, only the little such a
// shell is started from, when the session is one itself), the terminal's own variables, and extra on top.
func (e *Env) For(login bool, extra map[string]string) []string {
	src := e.base
	if !login {
		src = e.shellEnv()
	}
	env := make(map[string]string, len(src)+len(extra)+4)
	for k, v := range src {
		env[k] = v
	}
	put(env, "TERM", "xterm-256color")
	put(env, "COLORTERM", "truecolor")
	put(env, "TERM_PROGRAM", "Still")
	for k, v := range extra {
		if k != "" && !strings.ContainsAny(k, "=\x00") && !strings.Contains(v, "\x00") {
			put(env, k, v)
		}
	}
	return list(env)
}

// Which finds a program the way a session would, with a few more places for the agents.
func (e *Env) Which(name string) string {
	if runtime.GOOS == "windows" {
		return e.windowsWhich(name)
	}
	if strings.HasPrefix(name, "/") {
		if Executable(name) {
			return name
		}
		return ""
	}
	if name == "" || strings.Contains(name, "/") {
		return ""
	}
	dirs := filepath.SplitList(e.shellEnv()["PATH"])
	if name == "claude" || name == "codex" || name == "agy" {
		dirs = append(dirs, filepath.Join(e.Home, ".local/bin"), filepath.Join(e.Home, ".claude/local"), "/opt/homebrew/bin", "/usr/local/bin")
	}
	for _, d := range dirs {
		if p := filepath.Join(d, name); d != "" && Executable(p) {
			return p
		}
	}
	return ""
}

// windowsWhich searches as Windows does, trying its endings (.exe and the rest).
func (e *Env) windowsWhich(name string) string {
	if strings.ContainsAny(name, `/\`) && !filepath.IsAbs(name) {
		return ""
	}
	if p, err := exec.LookPath(name); err == nil && filepath.IsAbs(p) {
		return p
	}
	// Where their installers put them, which the PATH that Still was started with doesn't have yet.
	if at := map[string]string{"agy": `agy\bin\agy.exe`, "codex": `Programs\OpenAI\Codex\bin\codex.exe`}[name]; at != "" && os.Getenv("LOCALAPPDATA") != "" {
		if p := filepath.Join(os.Getenv("LOCALAPPDATA"), at); Executable(p) {
			return p
		}
	}
	if name == "claude" || name == "codex" {
		for _, dir := range []string{".local/bin", ".claude/local"} {
			if p := filepath.Join(e.Home, dir, name+".exe"); Executable(p) {
				return p
			}
		}
	}
	return ""
}

// Executable reports whether path is a program that can be run. Windows has no mode bit that says so.
func Executable(path string) bool {
	st, err := os.Stat(path)
	return err == nil && !st.IsDir() && (runtime.GOOS == "windows" || st.Mode()&0o111 != 0)
}

func list(env map[string]string) []string {
	out := make([]string, 0, len(env))
	for k, v := range env {
		out = append(out, k+"="+v)
	}
	sort.Strings(out)
	return out
}
