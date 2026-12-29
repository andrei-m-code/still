package main

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

// A computer as a test has it: a folder for its root, with these files in it.
func computer(t *testing.T, files map[string]string) string {
	t.Helper()
	root := t.TempDir()
	for name, text := range files {
		file := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

const (
	screenFile = "etc/X11/default-display-manager" // names the login screen
	lightdm    = "etc/lightdm/lightdm.conf"
	// LightDM's file as it is installed, the parts that matter.
	lightdmStock = "# autologin-user = User to log in with by default\n[LightDM]\n#start-default-seat=true\n\n" +
		"[Seat:*]\n#type=local\n#autologin-guest=false\n#autologin-user=\n#autologin-user-timeout=0\n\n[XDMCPServer]\n#enabled=false\n"
	// GDM's, as Ubuntu installs it.
	gdmStock = "# GDM configuration storage\n\n[daemon]\n# Uncomment the line below to force the login screen to use Xorg\n" +
		"#WaylandEnable=false\n\n# Enabling automatic login\n#  AutomaticLoginEnable = true\n#  AutomaticLogin = user1\n\n" +
		"# Enabling timed login\n#  TimedLoginEnable = true\n\n[security]\n\n[debug]\n#Enable=true\n"
)

// Still changes the login screens it knows, LightDM and GDM, and says so of no other.
func TestLoginScreen(t *testing.T) {
	for said, want := range map[string]string{
		"/usr/sbin/lightdm\n": "lightdm", "/usr/sbin/gdm3\n": "gdm", "/usr/bin/gdm": "gdm", "/usr/bin/sddm\n": "", "": "",
	} {
		if got := loginScreen(computer(t, map[string]string{screenFile: said})); got != want {
			t.Errorf("%q is %q, not %q", said, got, want)
		}
	}
	if got := loginScreen(t.TempDir()); got != "" {
		t.Errorf("a computer with no login screen has %q", got)
	}
	// The service systemd starts for it says so first.
	for target, want := range map[string]string{
		"/lib/systemd/system/lightdm.service": "lightdm", "/usr/lib/systemd/system/gdm.service": "gdm",
		"/lib/systemd/system/gdm3.service": "gdm", "/usr/lib/systemd/system/sddm.service": "", "/usr/lib/systemd/system/greetd.service": "",
	} {
		root := computer(t, map[string]string{screenFile: "/usr/sbin/lightdm\n", "etc/systemd/system/x": ""})
		if err := os.Symlink(target, filepath.Join(root, "etc/systemd/system/display-manager.service")); err != nil {
			t.Skip("no links here:", err)
		}
		if got := loginScreen(root); got != want {
			t.Errorf("%s is %q, not %q", target, got, want)
		}
	}
}

// Logging in by itself is one line of LightDM's main file, the one raspi-config writes, and two of GDM's. Switching
// it changes those lines and not a byte else.
func TestAutoLogin(t *testing.T) {
	read := func(root, name string) string {
		raw, _ := os.ReadFile(filepath.Join(root, name))
		return string(raw)
	}
	set := func(root, user string, on bool) {
		t.Helper()
		if err := setAutoLogin(root, user, on); err != nil || autoLoginOn(root, user) != on {
			t.Fatalf("switched %v for %s: %v, on %v", on, user, err, autoLoginOn(root, user))
		}
	}

	root := computer(t, map[string]string{screenFile: "/usr/sbin/lightdm\n", lightdm: lightdmStock})
	if autoLoginOn(root, "me") {
		t.Fatal("it is on before anybody asked")
	}
	set(root, "me", true)
	on := strings.Replace(lightdmStock, "#autologin-user=\n", "autologin-user=me\n", 1)
	if got := read(root, lightdm); got != on {
		t.Errorf("switched on, the file is\n%s", got)
	}
	if autoLoginOn(root, "you") || autoLoginOn(root, "") {
		t.Error("it is on for somebody else")
	}
	// What a package or an administrator put beside the main file counts until the main file says otherwise.
	os.MkdirAll(filepath.Join(root, "etc/lightdm/lightdm.conf.d"), 0o755)
	os.MkdirAll(filepath.Join(root, "usr/share/lightdm/lightdm.conf.d"), 0o755)
	os.WriteFile(filepath.Join(root, "usr/share/lightdm/lightdm.conf.d/60-kiosk.conf"), []byte("[Seat:*]\nautologin-user=kiosk\n"), 0o644)
	os.WriteFile(filepath.Join(root, "etc/lightdm/lightdm.conf.d/50-you.conf"), []byte("[Seat:*]\nautologin-user=you\n"), 0o644)
	if !autoLoginOn(root, "me") || autoLoginOn(root, "you") {
		t.Error("a file beside the main one won over it")
	}
	for range 2 { // off, and off again
		set(root, "me", false)
	}
	if got, want := read(root, lightdm), strings.Replace(on, "autologin-user=me\n", "#autologin-user=me\n", 1); got != want {
		t.Errorf("switched off, the file is\n%s", got)
	}
	// Now the file beside it holds, the administrator's over the package's. That one isn't Still's to change, so
	// off for whom it names is an error, never a switch that says off while the computer logs in.
	if !autoLoginOn(root, "you") || autoLoginOn(root, "kiosk") {
		t.Error("with the main file silent, the files beside it don't count in their order")
	}
	if err := setAutoLogin(root, "you", false); err != errAutoLogin {
		t.Errorf("off for the one another file logs in: %v", err)
	}
	if err := setAutoLogin(root, "", true); err != errAutoLogin {
		t.Errorf("on for nobody: %v", err)
	}

	// Files that aren't as installed: no part for seats, no file, an older heading, another line ending.
	for was, want := range map[string]string{
		"[LightDM]\n#x=1": "[LightDM]\n#x=1\n[Seat:*]\nautologin-user=me\n",
		"":                "[Seat:*]\nautologin-user=me\n",
		"[SeatDefaults]\r\ngreeter-session=g\r\n": "[SeatDefaults]\r\nautologin-user=me\r\ngreeter-session=g\r\n",
		"[Seat:*]\nautologin-user=you":            "[Seat:*]\nautologin-user=me",
	} {
		root := computer(t, map[string]string{screenFile: "/usr/sbin/lightdm\n", lightdm: was})
		if was == "" {
			os.RemoveAll(filepath.Join(root, "etc/lightdm"))
		}
		set(root, "me", true)
		if got := read(root, lightdm); got != want {
			t.Errorf("%q became %q, not %q", was, got, want)
		}
	}

	// GDM: Ubuntu's file, whose two lines are there commented out, with spaces.
	root = computer(t, map[string]string{screenFile: "/usr/sbin/gdm3\n", "etc/gdm3/custom.conf": gdmStock})
	if autoLoginOn(root, "me") {
		t.Fatal("GDM has it on before anybody asked")
	}
	set(root, "me", true)
	on = strings.NewReplacer("#  AutomaticLoginEnable = true", "AutomaticLoginEnable=True", "#  AutomaticLogin = user1", "AutomaticLogin=me").Replace(gdmStock)
	if got := read(root, "etc/gdm3/custom.conf"); got != on {
		t.Errorf("GDM switched on, the file is\n%s", got)
	}
	if autoLoginOn(root, "user1") {
		t.Error("GDM has it on for somebody else")
	}
	set(root, "me", false)
	if got, want := read(root, "etc/gdm3/custom.conf"), strings.Replace(on, "Enable=True", "Enable=False", 1); got != want {
		t.Errorf("GDM switched off, the file is\n%s", got)
	}
	// As a person may have written it.
	os.WriteFile(filepath.Join(root, "etc/gdm3/custom.conf"), []byte("[daemon]\n AutomaticLoginEnable = TRUE \nAutomaticLogin = me\n"), 0o644)
	if !autoLoginOn(root, "me") {
		t.Error("GDM's own spelling isn't read")
	}

	// Elsewhere the folder is /etc/gdm, and on Debian the file has another name.
	root = computer(t, map[string]string{screenFile: "/usr/bin/gdm\n", "etc/gdm/custom.conf": "[daemon]\n\n[security]\n"})
	set(root, "me", true)
	if got, want := read(root, "etc/gdm/custom.conf"), "[daemon]\nAutomaticLoginEnable=True\nAutomaticLogin=me\n\n[security]\n"; got != want {
		t.Errorf("in /etc/gdm the file is %q, not %q", got, want)
	}
	root = computer(t, map[string]string{screenFile: "/usr/sbin/gdm3\n", "etc/gdm3/daemon.conf": "[daemon]\n"})
	set(root, "me", true)
	if _, err := os.Stat(filepath.Join(root, "etc/gdm3/custom.conf")); err == nil || !strings.Contains(read(root, "etc/gdm3/daemon.conf"), "AutomaticLogin=me\n") {
		t.Errorf("Debian's file wasn't the one written: %q", read(root, "etc/gdm3/daemon.conf"))
	}

	// A login screen Still doesn't know is left alone.
	if err := setAutoLogin(computer(t, map[string]string{screenFile: "/usr/bin/sddm\n"}), "me", true); err != errAutoLogin {
		t.Errorf("an unknown login screen: %v", err)
	}
}

// The files are root's. What Still can't write itself an administrator's `install` puts there: sudo first, which
// asks nothing where it works, then the desktop's own question. With neither, it says so and nothing has changed.
func TestAutoLoginAsAdmin(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("nothing here is out of this user's reach")
	}
	root := computer(t, map[string]string{screenFile: "/usr/sbin/lightdm\n", lightdm: lightdmStock})
	file := filepath.Join(root, lightdm)
	lock := func(locked bool) {
		mode := map[bool]os.FileMode{true: 0o444, false: 0o644}[locked]
		os.Chmod(file, mode)
		os.Chmod(filepath.Dir(file), mode|0o111)
	}
	lock(true)
	t.Cleanup(func() { lock(false) })
	real := asAdmin
	t.Cleanup(func() { asAdmin = real })

	var asked [][]string
	asAdmin = func(name string, args ...string) error {
		asked = append(asked, append([]string{name}, args...))
		return errors.New("no")
	}
	if err := setAutoLogin(root, "me", true); err != errAutoLoginAdmin {
		t.Errorf("with no administrator: %v", err)
	}
	if raw, _ := os.ReadFile(file); string(raw) != lightdmStock || autoLoginOn(root, "me") {
		t.Errorf("refused, the file is\n%s", raw)
	}
	tmp := ""
	if len(asked) == 2 {
		tmp = asked[0][len(asked[0])-2]
	}
	if want := [][]string{{"sudo", "-n", "install", "-m", "644", tmp, file}, {"pkexec", "install", "-m", "644", tmp, file}}; !slices.EqualFunc(asked, want, slices.Equal) {
		t.Errorf("asked %q, not %q", asked, want)
	}
	if _, err := os.Stat(tmp); err == nil {
		t.Error("the file handed over is still there")
	}

	// sudo that works is all that is asked, and what it installs is the new text.
	asked = nil
	asAdmin = func(name string, args ...string) error {
		asked = append(asked, append([]string{name}, args...))
		raw, err := os.ReadFile(args[len(args)-2])
		if info, _ := os.Stat(args[len(args)-2]); err != nil || info.Mode().Perm() != 0o600 {
			t.Errorf("the file handed over: %v, %v", err, info)
		}
		lock(false)
		defer lock(true)
		return os.WriteFile(args[len(args)-1], raw, 0o644)
	}
	if err := setAutoLogin(root, "me", true); err != nil || !autoLoginOn(root, "me") {
		t.Errorf("with sudo: %v, on %v", err, autoLoginOn(root, "me"))
	}
	if raw, _ := os.ReadFile(file); len(asked) != 1 || asked[0][0] != "sudo" || string(raw) != strings.Replace(lightdmStock, "#autologin-user=\n", "autologin-user=me\n", 1) {
		t.Errorf("asked %q, and the file is\n%s", asked, raw)
	}
	// Nothing to change, nobody to ask.
	asked = nil
	if err := setAutoLogin(root, "me", true); err != nil || asked != nil {
		t.Errorf("on again: %v, asked %q", err, asked)
	}
}
