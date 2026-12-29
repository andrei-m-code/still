# Still for Windows and Linux

The Mac app's web UI (`ui/`) in a [Wails](https://wails.io) window, with this Go program doing what the Swift
code does on the Mac. Sessions run in the same `native/worker.c`, over ConPTY on Windows.

## Build and run

Needs Windows 11, Node, Go 1.26 or later and [Zig](https://ziglang.org) as the worker's C compiler
(`ZIG` names it if it isn't on the PATH).

```
node desktop/build.mjs
build\windows\Still.exe
```

The app's icon is `still.ico`, a copy of `docs/icon.png` without its margin: remake it if the logo changes.

Data lives in `%LOCALAPPDATA%\Still`. Closing the window ends the sessions that run on this computer, and opening Still
brings them back. It asks first while an agent is in the middle of a turn.

## Test

- `go test ./...` here. The worker's tests are in `shared/`: with `STILL_WORKER` naming the built worker,
  `go test ./runs` there.
- The tests of Still Connect (`connect_test.go`) talk to a real server, which is a program of its own: they run
  where `STILL_SERVER` names a `still-server`, and are skipped elsewhere. Signing in to Still Cloud and reaching
  a computer through it (`cloud.go`) is tested against a stand-in in `cloud_test.go`, which runs everywhere.
- A test copy: set `STILL_HIDDEN=1`, `STILL_DEBUG=1` and `STILL_DATA_DIR=<scratch dir>`, start `Still.exe`, then
  `node desktop/debug.mjs eval '<js>'` or `node desktop/debug.mjs snap <file.png>`.

## How it fits together

- `web/shim.js` stands where the Mac's WebKit bridge stands, and draws the menus and dialogs.
- `web/platform.css` holds what the window needs that the Mac's doesn't.
- `rpc.go` answers the page's requests, `runs.go` attaches to workers, `host.go` knows paths and environment.
- The page tells the system apart by `boot.os` (`windows` in `ui/src/bridge.ts`).

## Shortcuts

Windows has defaults of its own (`win` in `ui/src/keymap.ts`), mostly Ctrl+Shift, because a terminal's program needs
Ctrl and a letter. The two defaults of that shape, Ctrl+P (quick open) and Ctrl+E (edit file), stay with the program
while a terminal has the keyboard. All can be changed in Settings.

## Where Windows differs

- The menu bar shows on a tap of Alt and goes again, so it costs no row. It takes no keys of its own.
- Choosing Light or Dark turns the title bar and the page; the Mac turns its whole window.
- External editor takes a program's name or the path of its `.exe`, never a batch file.
- Claude and Codex installed through npm are started as the program or script their `.cmd` launcher names,
  without `cmd.exe`. Other batch files are refused.
- `still://` links aren't registered. Join a shared project with File › Join Shared Project…, where the link is pasted.

## Not ported yet

- Keep Awake with the lid closed: Windows allows it only through the power plan, which Still leaves alone.
- Code signing. `scripts/install.ps1` installs a release for one user; there is no setup program.

## Linux

`node desktop/build.mjs` there builds `build/linux/still` for the machine it runs on. It needs Node, Go, a C compiler
and the headers of GTK 4.14 or later and WebKitGTK 6.0 (Debian and Ubuntu: `libgtk-4-dev libwebkitgtk-6.0-dev`). Data lives in
`~/.config/Still`. To try it without a screen: `xvfb-run dbus-run-session -- build/linux/still`.

The page treats it as it does Windows: Ctrl for ⌘, and none of the Mac's own wording. What differs:

- Ctrl+C and Ctrl+V belong to the program in the terminal. Ctrl+Shift+C copies and Ctrl+Shift+V pastes.
- Keep Awake asks the desktop's own service (`awake_linux.go`): the session manager of GNOME, Cinnamon and MATE, the
  power manager and screen saver of KDE and Xfce, and systemd's login service where there is neither. The portal in
  front of them isn't used: it says yes before it has asked. What a closed lid does is left to the system.
- No badge or menu bar, and closing doesn't ask first.
- Dropping files on a terminal relies on a call only WebView2 has.

## Packages

The `apps` workflow builds, tests, installs and starts both apps on GitHub, and keeps a picture of each as it came up.
`scripts/package.sh` on the Mac fetches what it built for a release.
