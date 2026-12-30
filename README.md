<p align="center">
  <img src="docs/icon.png" width="128" height="128" alt="Still app icon">
</p>

<h1 align="center">Still</h1>

<p align="center">
  <b>One native workspace for Claude Code, Codex, and Antigravity.</b><br>
  Run coding agents, shells, and dev servers side by side—organized by workspace, with files, Git, and usage limits built in.
</p>

<p align="center">
  <a href="#install"><b>Install</b></a>
  &nbsp;·&nbsp; <a href="#features">Features</a>
  &nbsp;·&nbsp; <a href="#shortcuts">Shortcuts</a>
  &nbsp;·&nbsp; <a href="#architecture">How it works</a>
  &nbsp;·&nbsp; <a href="https://stilldesk.dev">Still Cloud</a>
</p>

<p align="center">
  <sub>macOS, Windows &amp; Linux &nbsp;·&nbsp; ~2 MB native Mac download &nbsp;·&nbsp; No Electron &nbsp;·&nbsp; Free &amp; MIT licensed</sub>
</p>

<br>

<p align="center">
  <img src="docs/screenshots/midnight.png" alt="Still in the Midnight theme: three Claude and three Codex sessions and a file as windows in a custom layout, two in color themes of their own. One glows amber because it is waiting for an answer, one glows blue because it has finished.">
</p>

## Why Still

Coding agents live in terminals, and terminal tabs weren't built for running six of them at once. Close a tab and the session disappears; step away and you can't tell which agent is waiting on a permission prompt, which one finished, or how close you are to your weekly limit.

Still gives your agents a calm, native desk. It organizes Claude Code, Codex, Antigravity, shells, and dev servers by workspace—alongside your files, diffs, and Git history—and restores every running session the next time you open the app.

- **Not another subscription or wrapper.** Your own Claude Code, Codex, and Antigravity CLIs do the work on your own accounts. Still writes nothing to your agent configs, requires no sign-in, and collects zero telemetry.
- **Fast and tiny.** Built with Swift + AppKit, xterm.js, and a small C PTY worker per session—no Electron and no UI framework. On macOS it's a ~2 MB download that launches instantly.

---

## Features

### Built for multi-agent workflows
- **Claude Code, Codex, and Antigravity side by side.** Run any mix of agents in the same workspace with unified working, finished, and needs-input indicators, live subagent and background-task tracking, synced session titles, and per-session model and reasoning effort controls (`⇧⌘L`).
- **Conversation view or live terminal (`⇧⌘C`).** Read any agent as a clean, scrollable conversation—with collapsible tool steps, image/file attachments, and an "Up next" prompt queue—or flip straight to its raw terminal whenever you want.
- **Instant triage.** Sessions waiting for an answer or permission glow amber; sessions that finished while you were away glow blue until you look. Press `⌘J` to jump to the next agent that needs you, or mute noisy sessions from their menu.
- **Say it instead of typing it.** Hold the microphone in the message box, speak, and let go to send; or click to start and click again to send. Your Mac writes it down by itself (macOS 26 or newer), so the sound never leaves it.
- **Everything comes back.** Quit Still and reopen it later: agents resume their conversations (even picking up interrupted turns), and shells and dev servers restart with their previous scrollback intact.

### Designed for parallel focus
- **Split panes and free-form Windows view (`⌥⌘G`).** Arrange sessions, files, and diffs in tabs and splits, or switch to Windows view to monitor every session in a workspace at once—either auto-tiled or dragged into a custom grid that scales with your window.
- **Files and Git built right in.** Browse your workspace tree, preview and edit files in place (`⌘E`), inspect inline or side-by-side diffs, stage/unstage/discard changes, commit (`⌘↩`), switch branches, fetch, pull, and push—while safely skipping untrusted repository hooks on read.
- **Live usage limits and burn-up charts.** Session and weekly utilization for Claude, Codex, and Antigravity sit quietly in the sidebar. Click any provider for detailed breakdowns, available limit resets, and a weekly burn-up chart plotted against an even pace.
- **Keep Awake, themes, and languages.** Hold off system sleep while agents are working (with optional display and closed-lid control on macOS), pick from Auto, Light, Dark, and 15 color themes (including per-session themes), remap every keyboard shortcut, export/import workspaces, and run Still in English, Spanish, French, Simplified Chinese, or Russian.

### Optional: Any device & multiplayer ([Still Cloud](https://stilldesk.dev))
- **Stay 100% local, or connect when you need it.** Link your computers through optional [Still Cloud](https://stilldesk.dev) to access your live sessions from another computer, any web browser, or the iOS and Android apps.
- **Work together in the same sessions.** Invite teammates into shared workspaces with live presence avatars, typing indicators, shared message queues, and per-project pause controls.

<br>

<p align="center">
  <img src="docs/screenshots/harbor.png" alt="Still in the Harbor theme: Claude and Codex reviewing the same file side by side, with Codex's usage limits and week chart open">
</p>

<p align="center">
  <img src="docs/screenshots/paper.png" alt="Still in the Paper theme: a Claude session on the left, the file it is discussing and a running dev server on the right">
</p>

---

## Install

**macOS & Linux**
```sh
curl -fsSL https://github.com/andrei-m-code/still/raw/main/scripts/install.sh | sh
```

**Windows 11**
```powershell
irm https://github.com/andrei-m-code/still/raw/main/scripts/install.ps1 | iex
```

**Requirements:** macOS 13+, Windows 11, or a modern Linux distro (Ubuntu 24.04, Debian 13, Fedora 40, etc. with WebKitGTK 6.0, installed automatically by the script). The Mac app is the primary build; Windows and Linux are newer—bug reports welcome.

**Agent CLIs:** Claude sessions use [Claude Code](https://code.claude.com/docs/en/overview), Codex sessions use the Codex CLI (also auto-detected inside the Codex desktop app), and Antigravity sessions use [`agy`](https://antigravity.google/docs). One that isn't installed yet, on this computer or another of yours, is a click away: its first session offers to install it. Shells and dev servers work with no agent installed.

<details>
<summary><b>Manual macOS install (.dmg) &amp; Gatekeeper note</b></summary>

1. Download the `.dmg` from [Releases](https://github.com/andrei-m-code/still/releases/latest) and drag **Still** to Applications.
2. Still isn't notarized yet, so macOS blocks the first launch. Open **System Settings › Privacy & Security** and click **Open Anyway**, or run:
   ```sh
   xattr -dr com.apple.quarantine /Applications/Still.app
   ```

</details>

<details>
<summary><b>Install locations &amp; uninstall</b></summary>

| | macOS | Windows | Linux |
| --- | --- | --- | --- |
| **App** | `/Applications/Still.app` | `%LOCALAPPDATA%\Programs\Still` & Start menu | `~/.local/lib/still`, `~/.local/bin/still` & desktop entry |
| **Data** | `~/Library/Application Support/Still` | `%LOCALAPPDATA%\Still` | `~/.config/Still` |

To uninstall, delete those paths. Your workspaces and agent conversation histories are never touched.

</details>

---

## Shortcuts

Every shortcut is remappable in **Settings › Shortcuts** and has a Windows/Linux equivalent (`Ctrl+Shift+…` so `Ctrl+letter` stays with your terminal).

| Shortcut | Action | | Shortcut | Action |
| --- | --- | --- | --- | --- |
| `⌘K` | Find session | | `⇧⌘C` | Toggle conversation / terminal |
| `⌘P` | Quick open file | | `⇧⌘L` | Choose model & effort |
| `⇧⌘P` | Command palette | | `⌘E` | Edit file in place |
| `⌘J` | Next session needing you | | `⌥⌘G` | Toggle Windows view |
| `⌘O` | Open workspace | | `⌘D` / `⇧⌘D` | Split shell right / below |
| `⇧⌘T` / `⌘T` | New Claude / new shell | | `⌘1` `⌘2` `⌘3` | Sessions, Files, Changes |
| `⇧⌘X` / `⇧⌘A` | New Codex / new Antigravity | | `⌘B` | Toggle sidebar |
| `⌘W` / `⇧⌘H` | Hide pane / reopen pane | | `⌘Z` | Undo layout |

---

## Architecture

| Path | Role |
| --- | --- |
| `native/worker.c` | `still-session` (one per run): double-forks, owns the PTY, serves a uid-checked Unix socket, journals output, and forwards agent hooks & status lines. |
| `native/*.swift` | macOS AppKit shell: native window, sidebar vibrancy, WKWebView bridge, menus, dialogs, Git, filesystem, and Keep Awake. |
| `ui/src/*.ts` | Zero-framework TypeScript UI + xterm.js, bundled with esbuild. |
| `desktop/`, `shared/` | Windows & Linux desktop app ([Wails](https://wails.io) + Go) sharing the same UI and core packages. See [desktop/README.md](desktop/README.md). |
| `web/` | Browser client serving the same UI for Still Cloud. |
| `mobile/` | Native-shelled iOS and Android apps reusing `ui/src` session logic. See [mobile/README.md](mobile/README.md). |
| `scripts/` | Installers, app icon builder, screenshot pipeline, and `still-dbg` debug client. |

### Zero-touch agent integration
- **Claude Code:** Launched with `--session-id` and a transient `--settings` payload for Still's hooks and status line. Your own Claude config is untouched and your existing status line keeps running.
- **Codex:** Launched with per-run `-c` flags for terminal titles and OSC 9 notifications. Nothing is written to `~/.codex/config.toml`.
- **Antigravity:** Launched with per-run `--settings` and OSC 7501 state reports enabled. Your own Antigravity settings and status line stay intact.

Workspace state (`workspace.json`) and run journals (`runs/`) live locally in your OS data directory, readable only by your user.

---

## Build & Development

Building the macOS app requires **macOS 13+**, Xcode Command Line Tools (`swiftc`, `clang`), and **Node 18+**.

```sh
make            # Build build/Still.app
make run        # Build and launch
make install    # Install to /Applications
make check      # Type-check UI, mobile, web, and translations
make go-test    # Run Go tests (shared/ and desktop/)
make release    # Build universal .zip and .dmg in build/release
```

With full Xcode installed, `make ACTOOL=$(xcrun --find actool)` compiles the layered Icon Composer icon.

For isolated UI testing without affecting your running Still instance:
- `STILL_DATA_DIR=<dir>` isolates workspace data.
- `STILL_HIDDEN=1` runs headless (no window, Dock icon, or alerts).
- `STILL_DEBUG=1` enables the Web Inspector and `build/still-dbg` (`eval` / `snap`). `make screenshots` uses all three against demo repos—see [docs/screenshots.md](docs/screenshots.md).

## License

[MIT](LICENSE)
