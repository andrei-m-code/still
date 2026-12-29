package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Logging in by itself is the login screen's own setting, in a file that is root's: LightDM's (Raspberry Pi OS,
// where raspi-config writes the same line) or GDM's (Ubuntu, Debian, Fedora). It can be changed there as well, so
// it is read each time, and Still saves nothing of it. root is "/", but in a test.

var (
	errAutoLogin      = errors.New("Automatic login couldn’t be changed.")
	errAutoLoginAdmin = errors.New("Automatic login needs an administrator, and nothing here could ask for the password.")
)

// loginScreen is the display manager whose settings Still can change: "lightdm" or "gdm", else "".
func loginScreen(root string) string {
	name, err := os.Readlink(filepath.Join(root, "etc/systemd/system/display-manager.service"))
	if err != nil { // where Debian names it without systemd
		raw, _ := os.ReadFile(filepath.Join(root, "etc/X11/default-display-manager"))
		name = strings.TrimSpace(string(raw))
	}
	switch strings.TrimSuffix(filepath.Base(name), ".service") {
	case "lightdm":
		return "lightdm"
	case "gdm", "gdm3":
		return "gdm"
	}
	return ""
}

// autoLoginOn says whether that login screen logs user in by itself.
func autoLoginOn(root, user string) bool {
	switch loginScreen(root) {
	case "lightdm":
		return user != "" && lightdmUser(root) == user
	case "gdm":
		raw, _ := os.ReadFile(gdmFile(root))
		on, _ := gdmDaemon.said(string(raw), "AutomaticLoginEnable")
		name, _ := gdmDaemon.said(string(raw), "AutomaticLogin")
		return user != "" && name == user && (strings.EqualFold(on, "true") || on == "1")
	}
	return false
}

// setAutoLogin switches it for user. With somebody else logged in that way, off has nothing to take away. What it
// wrote is read again: a file it doesn't write may say otherwise, and then it didn't work.
func setAutoLogin(root, user string, on bool) error {
	if user == "" || strings.ContainsAny(user, "\r\n") {
		return errAutoLogin
	}
	if autoLoginOn(root, user) == on {
		return nil
	}
	var file string
	var change func(string) string
	switch loginScreen(root) {
	case "lightdm": // the main file alone, as raspi-config does, so the two agree
		file = filepath.Join(root, "etc/lightdm/lightdm.conf")
		change = func(text string) string {
			if on {
				return lightdmSeat.set(text, "autologin-user", user)
			}
			return commentOut(text, "autologin-user")
		}
	case "gdm":
		file = gdmFile(root)
		change = func(text string) string {
			if !on { // whom it logged in stays written, as GDM's own settings leave it
				return gdmDaemon.set(text, "AutomaticLoginEnable", "False")
			}
			return gdmDaemon.set(gdmDaemon.set(text, "AutomaticLogin", user), "AutomaticLoginEnable", "True")
		}
	default:
		return errAutoLogin
	}
	was, _ := os.ReadFile(file)
	if text := change(string(was)); text != string(was) {
		if err := writeAsRoot(root, file, text); err != nil {
			return err
		}
	}
	if autoLoginOn(root, user) != on {
		return errAutoLogin
	}
	return nil
}

// lightdmUser is whom LightDM logs in by itself: what the last of its files says, the packages' first, then the
// administrator's, then the main one. A name left empty there is nobody.
func lightdmUser(root string) (user string) {
	files, _ := filepath.Glob(filepath.Join(root, "usr/share/lightdm/lightdm.conf.d/*.conf"))
	more, _ := filepath.Glob(filepath.Join(root, "etc/lightdm/lightdm.conf.d/*.conf"))
	for _, file := range append(append(files, more...), filepath.Join(root, "etc/lightdm/lightdm.conf")) {
		raw, _ := os.ReadFile(file)
		if name, ok := lightdmSeat.said(string(raw), "autologin-user"); ok {
			user = name
		}
	}
	return user
}

// gdmFile is where GDM's settings are: Debian names the file otherwise than Ubuntu, in the same folder.
func gdmFile(root string) string {
	there := func(name string) bool {
		_, err := os.Stat(filepath.Join(root, name))
		return err == nil
	}
	switch {
	case there("etc/gdm3/daemon.conf") && !there("etc/gdm3/custom.conf"):
		return filepath.Join(root, "etc/gdm3/daemon.conf")
	case there("etc/gdm3"):
		return filepath.Join(root, "etc/gdm3/custom.conf")
	}
	return filepath.Join(root, "etc/gdm/custom.conf")
}

// A part of a settings file: the headings it goes by, and the one to write where the file has none.
type confSection struct{ begins, heading string }

var (
	lightdmSeat = confSection{"[Seat", "[Seat:*]"} // [SeatDefaults] in older files
	gdmDaemon   = confSection{"[daemon]", "[daemon]"}
)

// said is what the file gives key there, the last time it says it, and whether it does. A line commented out says
// nothing.
func (c confSection) said(text, key string) (value string, ok bool) {
	in := false
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "[") {
			in = strings.HasPrefix(line, c.begins)
		} else if k, v, found := strings.Cut(line, "="); in && found && strings.TrimSpace(k) == key {
			value, ok = strings.TrimSpace(v), true
		}
	}
	return value, ok
}

// set gives key a value there: in place of its first line, commented out or not, else under the heading, else under
// a heading of its own at the end. Every other byte stays, line endings too.
func (c confSection) set(text, key, value string) string {
	ending := func(line string) string { return line[len(strings.TrimRight(line, "\r\n")):] }
	lines, at := strings.SplitAfter(text, "\n"), -1
	for i, line := range lines {
		s := strings.TrimSpace(line)
		if strings.HasPrefix(s, "[") {
			if at >= 0 {
				break
			}
			if strings.HasPrefix(s, c.begins) {
				at = i
			}
		} else if k, _, found := strings.Cut(strings.TrimLeft(s, "# \t"), "="); at >= 0 && found && strings.TrimSpace(k) == key {
			lines[i] = key + "=" + value + ending(line)
			return strings.Join(lines, "")
		}
	}
	if at < 0 {
		if text != "" && !strings.HasSuffix(text, "\n") {
			text += "\n"
		}
		return text + c.heading + "\n" + key + "=" + value + "\n"
	}
	end := ending(lines[at])
	if end == "" {
		end = "\n"
	}
	lines[at] = strings.TrimRight(lines[at], "\r\n") + end + key + "=" + value + end
	return strings.Join(lines, "")
}

// commentOut takes key away wherever the file says it, leaving what it said behind a #.
func commentOut(text, key string) string {
	lines := strings.SplitAfter(text, "\n")
	for i, line := range lines {
		if k, _, found := strings.Cut(line, "="); found && strings.TrimSpace(k) == key {
			lines[i] = "#" + line
		}
	}
	return strings.Join(lines, "")
}

// asAdmin runs a command as an administrator would. Two minutes are for somebody typing a password. A test puts its
// own in its place.
var asAdmin = func(name string, args ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	return exec.CommandContext(ctx, name, args...).Run()
}

// writeAsRoot writes a login screen's settings. A plain write does it for root, and in a test. Else the text goes
// into a file of this user's own and `install` puts it there: by sudo where that asks nothing (Raspberry Pi OS),
// so nobody types a password that isn't needed, and then by the desktop's own question for one.
func writeAsRoot(root, file, text string) error {
	if root != "/" {
		os.MkdirAll(filepath.Dir(file), 0o755)
	}
	if os.WriteFile(file, []byte(text), 0o644) == nil {
		return nil
	}
	tmp, err := os.CreateTemp("", "still-login-*")
	if err != nil {
		return errAutoLogin
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.WriteString(text)
	if tmp.Close() != nil || err != nil {
		return errAutoLogin
	}
	install := []string{"install", "-m", "644", tmp.Name(), file}
	if asAdmin("sudo", append([]string{"-n"}, install...)...) != nil && asAdmin("pkexec", install...) != nil {
		return errAutoLoginAdmin
	}
	return nil
}
