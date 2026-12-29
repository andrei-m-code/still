<p align="center">
  <img src="docs/icon.png" width="128" height="128" alt="Still app icon">
</p>

<h1 align="center">Still</h1>

<p align="center">
  <b>A desktop app for Claude Code, Codex and Antigravity.</b><br>
  One window for your agent sessions, shells and dev servers, sorted by project, and all back when you open it again.
</p>

<p align="center">
  <a href="#install"><b>Get Still</b></a>
  &nbsp;·&nbsp; macOS, Windows and Linux &nbsp;·&nbsp; free, MIT licensed
</p>

<br>

<p align="center">
  <img src="docs/screenshots/midnight.png" alt="Still in the Midnight theme: three Claude and three Codex sessions and a file as windows in a custom layout, two in color themes of their own. One glows amber because it is waiting for an answer, one glows blue because it has finished.">
</p>

## Why Still

Agents live in terminals, and terminals are fragile: close the tab and the session is gone, and with five of them
running it's hard to tell which one is waiting for you. Still keeps them sorted by project in one native window,
with their files, Git changes and usage limits, and brings them all back the next time you open it.

It is not an AI model, an editor plugin or a subscription: Claude Code, Codex and Antigravity do the
work, on your own account.
The app needs no account and has no telemetry.

Native and fast: a Swift shell around a web view, xterm.js, and a tiny C worker per session. No Electron, and on
the Mac no framework: a 2 MB download that opens instantly.

## What you get

- **Claude Code, Codex and Antigravity, together.** They run in the same project with the same marks for working, finished and
  waiting, one-click resume, and names that stay in sync with the agent's own.
- **You see who needs you.** A session waiting for an answer glows amber, and one that finished while you were
  elsewhere glows blue until you look. ⌘J jumps to the next one.
- **Windows view.** Every agent in a project at once, tiled as windows in three sizes. Or drag an edge and lay
  them out yourself: any size, anywhere, and the layout follows the app's window. Files and diffs open as
  windows beside them.
- **Usage limits.** Session and weekly limits for each provider sit in the sidebar. Click one for the details and
  a burn-up chart of the week against an even pace.
- **Sessions come back.** Close Still, reopen it, and everything that was running is back: agents resume their
  conversations and carry on with what they were doing, shells and dev servers start again, each with its scrollback.
- **The rest of the desk.** Split panes and tabs, a file tree with previews you can edit in place, Git built in (stage, commit, branches, push and pull, history and diffs), shells, and dev servers
  that run next to your agents.
- **Yours to set up.** Light, dark and fifteen color themes that color the terminals too, or a theme per session.
  ⌘K searches everything, and every shortcut can be changed.
- **In your language.** English, Spanish, French, Chinese and Russian: the system's, or the one you choose in Settings.

<br>

<p align="center">
  <img src="docs/screenshots/harbor.png" alt="Still in the Harbor theme: Claude and Codex reviewing the same file side by side, with Codex's usage limits and week chart open">
</p>

<p align="center">
  <img src="docs/screenshots/paper.png" alt="Still in the Paper theme: a Claude session on the left, the file it is discussing and a running dev server on the right">
</p>

## Install

```sh
curl -fsSL https://github.com/andrei-m-code/still/raw/main/scripts/install.sh | sh    # macOS and Linux
```

```powershell
irm https://github.com/andrei-m-code/still/raw/main/scripts/install.ps1 | iex         # Windows 11
```

The Mac app is the original. The Windows and Linux apps are newer: tell us what breaks. macOS 13 or later;
Windows 11; Ubuntu 24.04, Debian 13, Fedora 40 or anything as new, with WebKitGTK 6.0, which the installer adds.

| | macOS | Windows | Linux |
| --- | --- | --- | --- |
| The app | `/Applications/Still.app` | `%LOCALAPPDATA%\Programs\Still` and a Start menu entry | `~/.local/lib/still`, `~/.local/bin/still` and a menu entry |
| Your projects and history | `~/Library/Application Support/Still` | `%LOCALAPPDATA%\Still` | `~/.config/Still` |

To remove Still, delete those. Your projects' folders and your agents' own conversations are left alone.

Or the Mac app by hand:

1. Download `Still-0.0.5.dmg` from [Releases](https://github.com/andrei-m-code/still/releases/latest), open it,
   and drag Still to Applications.
2. Still isn't notarized yet, so macOS stops the first launch. Open **System Settings › Privacy & Security** and
   click **Open Anyway** next to the message about Still. Or, in Terminal:

   ```sh
   xattr -dr com.apple.quarantine /Applications/Still.app
   ```

Claude sessions need [Claude Code](https://code.claude.com/docs/en/overview) installed and signed in, Codex
sessions the Codex CLI (the one inside the Codex desktop app is found too), and Antigravity sessions
[its CLI](https://antigravity.google/docs), `agy`. Shells and processes work without any of them.

## Shortcuts

| | |
| --- | --- |
| ⌘K | Search everything |
| ⌘O | Open a folder as a project |
| ⇧⌘T / ⌘T | New Claude session / new shell |
| ⇧⌘X | New Codex session |
| ⇧⌘A | New Antigravity session |
| ⌘D / ⇧⌘D | New shell to the right / below |
| ⌥⌘G | Show the project's sessions as windows |
| ⌘J | Next session that needs you |
| ⌘1 ⌘2 ⌘3 | Sessions, Files, Changes |
| ⌘B | Toggle the sidebar |
| ⌘W / ⇧⌘H | Hide the pane / bring it back |
| ⌘Z | Undo a layout change |

## Build

Requires macOS 13 or later, the Xcode command line tools (`swiftc`, `clang`) and Node 18 or later.

```sh
make            # build/Still.app
make run        # build and open it
make install    # copy to /Applications
make check      # type-check the UI
make release    # a universal app, zipped and in a disk image, in build/release
sh scripts/package.sh   # then: the Windows and Linux apps of the same commit, as GitHub built them
```

With full Xcode, `make ACTOOL=$(xcrun --find actool)` builds the layered Icon Composer icon instead of the flat one.

## How it works

| Path | What |
| --- | --- |
| `native/worker.c` | `still-worker`, one per run. Daemonizes, owns the PTY, serves a Unix socket, journals output and records the exit. Also forwards Claude's hooks and status line to the app. |
| `native/*.swift` | The AppKit shell: window, web view, menus, native dialogs, process spawning, files and Git. |
| `ui/src/*.ts` | The interface: plain TypeScript with xterm.js, bundled by esbuild. |
| `desktop/`, `shared/` | The Windows and Linux app: the same interface in a [Wails](https://wails.io) window, with Go doing what the Swift code does. See [desktop/README.md](desktop/README.md). |
| `web/` | The same interface for a browser, as Still Cloud serves it. |
| `mobile/` | The phone apps, for iOS and Android, built from source for now. See [mobile/README.md](mobile/README.md). |
| `scripts/` | The app icon, the README screenshots, the installers, and a small debug client. |

Claude sessions start with their own session id and a `--settings` file for Still's hooks and status line. Still
writes nothing to your Claude configuration, and your own status line keeps running.

Codex sessions start with a few `-c` settings for the run: a terminal title that carries Codex's state, thread id
and thread name, and terminal notifications for what it asks. Still reads those, and writes nothing to your Codex
configuration.

Antigravity sessions start with a `--settings` value for the run, which sets the status line, and with its state
reports to the terminal turned on. Still writes nothing to your Antigravity settings, and your own status line keeps
running.

Data lives in `~/Library/Application Support/Still/`: `workspace.json` holds projects, sessions and layout, and
`runs/` holds each run's socket, output journal and exit status. Output is stored unencrypted, readable only by you.

## Development

`STILL_DATA_DIR=<dir>` runs Still against a separate data folder, and `STILL_HIDDEN=1` runs it with no window,
Dock icon or dialogs. `STILL_DEBUG=1` exposes the app's internals to `build/still-dbg`, which runs scripts in the
page and takes snapshots. `make screenshots` uses all three to take the screenshots above from demo projects; see
[docs/screenshots.md](docs/screenshots.md).

## License

[MIT](LICENSE)
