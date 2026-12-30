# Development

How Still is put together, how it starts each agent, and how to build it.

## Architecture

| Path | Role |
| --- | --- |
| `native/worker.c` | `still-session` (one per run): double-forks, owns the PTY, serves a uid-checked Unix socket, journals output, and forwards agent hooks & status lines. |
| `native/*.swift` | macOS AppKit shell: native window, sidebar vibrancy, WKWebView bridge, menus, dialogs, Git, filesystem, and Keep Awake. |
| `ui/src/*.ts` | Zero-framework TypeScript UI + xterm.js, bundled with esbuild. |
| `desktop/`, `shared/` | Windows & Linux desktop app ([Wails](https://wails.io) + Go) sharing the same UI and core packages. See [desktop/README.md](../desktop/README.md). |
| `web/` | Browser client serving the same UI for Still Cloud. |
| `mobile/` | Native-shelled iOS and Android apps reusing `ui/src` session logic. See [mobile/README.md](../mobile/README.md). |
| `scripts/` | Installers, app icon builder, screenshot pipeline, and `still-dbg` debug client. |

### Zero-touch agent integration
- **Claude Code:** Launched with `--session-id` and a transient `--settings` payload for Still's hooks and status line. Your own Claude config is untouched and your existing status line keeps running.
- **Codex:** Launched with per-run `-c` flags for terminal titles and OSC 9 notifications. Nothing is written to `~/.codex/config.toml`.
- **Antigravity:** Launched with per-run `--settings` and OSC 7501 state reports enabled. Your own Antigravity settings and status line stay intact.

Workspace state (`workspace.json`) and run journals (`runs/`) live locally in your OS data directory, readable only by your user.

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
- `STILL_DEBUG=1` enables the Web Inspector and `build/still-dbg` (`eval` / `snap`). `make screenshots` uses all three against demo repos—see [docs/screenshots.md](screenshots.md).
