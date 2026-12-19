# Still

A quiet macOS workspace for Claude Code sessions, shells and long-running processes. Sessions keep running when you close a pane or quit the app, and come back exactly where they were.

- **Sessions survive.** Every run lives in its own small worker process, which owns the terminal and keeps a journal of its output. Quit Still, reopen it, and each session reattaches with its scrollback.
- **Claude-aware.** Still starts Claude with its own session id and per-session hooks, so the sidebar shows when Claude is working, done, or waiting for you. A session expands to show the background shells and subagents Claude started: a shell's output, or a subagent's conversation, opens in a live tab. Notifications only appear when Still is in the background. Resume and Start New are one click after a session ends. The bottom of the sidebar shows how much of your session and weekly limits you've used, when they reset and how far through the week you are, from Claude Code's own usage data and its status line (your own status line still runs). Click it for every limit, including per-model ones, and this week's use by product; turn it off in Settings.
- **Canvas.** Split panes, tab groups, drag and drop, zoom, and layout undo.
- **Windows view.** A project with two or more Claude sessions can show them all at once as windows tiled on a dotted board (the windows button next to the project, or ⌥⌘G). Small, Medium and Large (⌥⌘- and ⌥⌘=) set the window size, and the tiling follows the window's width. Drag a title bar to move a window; the others slide out of its way. Picking a session in the sidebar brings its window forward, and double-clicking a title opens it in the panes again.
- **Files and Changes.** A file tree that follows the focused session, read-only previews with highlighting, and Git diffs (unified or side by side).
- **Projects are folders.** Open one with ⌘O or drop it onto the window, and drag projects to reorder them. Files dropped onto a terminal type their paths.
- **Themes.** Auto, Light and Dark, plus soft color themes: Paper, Mist and Sage, Harbor and Ink with a dark sidebar beside a light work area, and dark Midnight, Graphite, Forest and Plum. They color the terminals too, and Claude sessions start in a matching Claude theme.
- **Keyboard first.** One search (⌘K) finds sessions, projects, files in the current project, settings, usage and commands. A command palette and quick open too. Every shortcut can be changed in Settings.

## Build

Requires macOS 13 or later, the Xcode command line tools (`swiftc`, `clang`) and Node 18 or later.

```sh
make            # build/Still.app (about 2 MB)
make run        # build and open it
make install    # copy to /Applications
make check      # type-check the UI
```

With full Xcode, `make ACTOOL=$(xcrun --find actool)` builds the layered Icon Composer icon instead of the flat one (about 1.5 MB larger).

## Layout

| Path | What |
| --- | --- |
| `native/worker.c` | `still-worker`: one per run. Daemonizes, owns the PTY, serves a Unix socket, journals output, records exit. Also the Claude hook forwarder. |
| `native/*.swift` | The AppKit shell: window, WKWebView, menus, native dialogs, process spawning, file system and Git access. |
| `ui/src/*.ts` | The interface: vanilla TypeScript with xterm.js, bundled by esbuild. |
| `scripts/icon.swift` | Draws the app icon. |

Data lives in `~/Library/Application Support/Still/`: `workspace.json` holds projects, sessions and layout, and `runs/` holds each run's socket, journal and exit status. History is stored unencrypted, with owner-only permissions.

## Debugging

`STILL_DATA_DIR=<dir>` runs Still against a separate data folder, and `STILL_HIDDEN=1` runs it without any visible window, Dock icon or dialogs. `STILL_DEBUG=1 build/Still.app/Contents/MacOS/Still` exposes app internals as `window.__s` in the page, and accepts snapshot and eval requests from a local tool over a distributed notification (`app.still.debug`). Neither is active in normal launches.
