<p align="center">
  <img src="docs/icon.png" width="128" height="128" alt="Still app icon">
</p>

<h1 align="center">Still</h1>

<p align="center">
  A quiet macOS workspace for Claude Code sessions, shells and dev servers.<br>
  They keep running when you close a pane or quit the app, and come back exactly where they were.
</p>

<p align="center">
  <a href="https://github.com/andrei-m-code/still/releases/latest"><b>Download for macOS</b></a>
  &nbsp;·&nbsp; macOS 13 or later &nbsp;·&nbsp; Apple silicon and Intel &nbsp;·&nbsp; about 2 MB
</p>

<br>

<p align="center">
  <img src="docs/screenshots/midnight.png" alt="Still in the Midnight theme: four Claude sessions tiled as windows on a dotted board">
</p>

## Why Still

Claude Code is happiest in a terminal, and terminals are fragile: close the tab and the session is gone, and with
a few of them going at once it's hard to tell which one is waiting for you. Still gives every session a small
worker process of its own, so nothing ends because a window closed, and puts all of them, with their files and
Git changes, in one native window.

No Electron and no framework: a Swift shell around a web view, xterm.js, and a tiny C worker per session.

## Features

- **Sessions survive.** Each run lives in its own worker, which owns the terminal and keeps a journal of its
  output. Quit Still, reopen it, and every session reattaches with its scrollback.
- **Made for Claude Code.** The sidebar shows when Claude is working (its spark spins), done (a small dot), or
  waiting for you. A session opens up to show the background shells and subagents Claude started, each in a live
  tab. Resume or start fresh in one click. Renaming in Claude renames the session, and the other way round.
- **Codex too.** Codex sessions run next to Claude's in the same project, with the same working, done and waiting
  marks, resume, two-way renaming and usage limits.
- **Usage at a glance.** Your session and weekly limits sit at the bottom of the sidebar, with when they reset and
  how far through the week you are. Click for every limit, including per-model ones, and a burn-up chart of the
  week against an even pace.
- **Windows view.** Show all of a project's Claude and Codex sessions at once, tiled as windows on a dotted board, in three
  sizes. Drag a window to reorder; the others slide out of its way.
- **Panes and tabs.** Split panes, tab groups, drag and drop, and layout undo.
- **Files and Changes.** A file tree that follows the focused session, previews with highlighting and images, and
  Git diffs, unified or side by side.
- **Projects are folders.** Open one with ⌘O or drop it on the window. Dev servers and other long-running
  commands run as processes next to your sessions.
- **Themes.** Auto, Light and Dark, and soft color themes: Paper, Mist and Sage; Harbor and Ink with a dark
  sidebar beside a light work area; and dark Midnight, Graphite, Forest and Plum. They color the terminals too, and
  Claude starts in a matching theme.
- **Keyboard first.** ⌘K searches sessions, projects, files, settings and commands. Every shortcut can be changed
  in Settings.

<br>

<p align="center">
  <img src="docs/screenshots/paper.png" alt="Still in the Paper theme: a Claude session on the left, the file it is discussing and a running dev server on the right">
</p>

## Install

1. Download `Still-0.0.1.dmg` from [Releases](https://github.com/andrei-m-code/still/releases/latest), open it,
   and drag Still to Applications.
2. Still isn't notarized yet, so macOS stops the first launch. Open **System Settings › Privacy & Security** and
   click **Open Anyway** next to the message about Still. Or, in Terminal:

   ```sh
   xattr -dr com.apple.quarantine /Applications/Still.app
   ```

Claude sessions need [Claude Code](https://code.claude.com/docs/en/overview) installed and signed in, and Codex
sessions the Codex CLI (the one inside the Codex desktop app is found too). Shells and processes work without either.

## Shortcuts

| | |
| --- | --- |
| ⌘K | Search everything |
| ⌘O | Open a folder as a project |
| ⇧⌘T / ⌘T | New Claude session / new shell |
| ⇧⌘X | New Codex session |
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
```

With full Xcode, `make ACTOOL=$(xcrun --find actool)` builds the layered Icon Composer icon instead of the flat one.

## How it works

| Path | What |
| --- | --- |
| `native/worker.c` | `still-worker`, one per run. Daemonizes, owns the PTY, serves a Unix socket, journals output and records the exit. Also forwards Claude's hooks and status line to the app. |
| `native/*.swift` | The AppKit shell: window, web view, menus, native dialogs, process spawning, files and Git. |
| `ui/src/*.ts` | The interface: plain TypeScript with xterm.js, bundled by esbuild. |
| `scripts/` | The app icon, the README screenshots, and a small debug client. |

Claude sessions start with their own session id and a `--settings` file for Still's hooks and status line. Still
writes nothing to your Claude configuration, and your own status line keeps running.

Codex sessions start with a few `-c` settings for the run: a terminal title that carries Codex's state, thread id
and thread name, and terminal notifications for what it asks. Still reads those, and writes nothing to your Codex
configuration.

Data lives in `~/Library/Application Support/Still/`: `workspace.json` holds projects, sessions and layout, and
`runs/` holds each run's socket, output journal and exit status. Output is stored unencrypted, readable only by you.

## Development

`STILL_DATA_DIR=<dir>` runs Still against a separate data folder, and `STILL_HIDDEN=1` runs it with no window,
Dock icon or dialogs. `STILL_DEBUG=1` exposes the app's internals to `build/still-dbg`, which runs scripts in the
page and takes snapshots. `make screenshots` uses all three to take the screenshots above from demo projects; see
[docs/screenshots.md](docs/screenshots.md).

## License

[MIT](LICENSE)
