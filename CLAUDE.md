# Still

macOS app for running Claude Code sessions, shells and processes that outlive the UI. Spec: the original product spec (Still.md) the user provided; this repo is the macOS build of it.

## Non-negotiables (from the user)

- **Super lightweight, clean and fast.** No Electron, no UI framework, no runtime dependencies beyond xterm.js. Keep the bundle around 2 MB. Prefer deleting code to adding it.
- **Mac-beautiful, minimalistic, yet very functional.** Native menus, alerts and context menus (via the `menu` / `alert` / `prompt` rpc), sidebar vibrancy, system font, quiet colors, few borders. New UI should look like it belongs in macOS.
- **macOS first.** Other platforms later, if ever.
- Every keyboard shortcut is remappable in Settings. Defaults follow macOS conventions.

## Build and check

- `make` builds `build/Still.app`. `make check` type-checks the UI. `make run` builds and relaunches.
- The Swift files compile together; SourceKit "cannot find X in scope" warnings on single files are noise.
- Verify UI changes in the running app, not just with tsc. Launch a test instance with `STILL_HIDDEN=1 STILL_DEBUG=1 STILL_DATA_DIR=<scratch dir> build/Still.app/Contents/MacOS/Still`. `STILL_DATA_DIR` keeps test data apart from the user's, and `STILL_HIDDEN` keeps it off the user's screen: no Dock icon, an invisible window, no notifications, and dialogs and menus answer as if cancelled. Never test with a visible instance; the user works on this Mac. Stop it with `kill -9 <pid>` (its sessions keep running). Both copies share a bundle id, so never quit "Still" by name or bundle id. The page exposes `window.__s` (`actions`, `store`, `terms`, `runCommand`), and the app answers `app.still.debug` distributed notifications (`cmd`: `snap` | `eval` | `key`, `out`: result path) with WKWebView snapshots or script results. `STILL_DEBUG_CHANNEL=<name>` makes it listen on `app.still.debug.<name>` instead, so a test copy never answers alongside another debug copy. Snapshots don't show the native sidebar material.
- `build/still-dbg` (`make build/still-dbg`) is the debug client: `eval '<js>'` and `snap <png>`, with `DBG_CHANNEL=<name>` for a copy on its own channel.
- `make screenshots` retakes the README screenshots from demo projects in a hidden copy, and `make release` builds the universal zip and disk image. See `docs/screenshots.md`. Screenshots never come from the user's own projects.
- Don't run `make` while another agent or task is building: the bundle is deleted and rebuilt in place.
- Clean up after testing: stop test sessions, remove test projects, and delete transcripts of test Claude sessions.

## Architecture

- `native/worker.c`: `still-worker spawn <dir> <id> <cwd> <cols> <rows> -- argv…` double-forks, owns the PTY, listens on `<runs>/<id>.sock` (uid-checked), journals to `<id>.log`, and writes `<id>.exit` as `code sig ended_ms`. `still-worker hook` is the Claude hook: it reads the hook JSON on stdin and forwards a compact event to `$STILL_SOCK`.
  - Records: `type:u8 len:u32le ts:u64le payload`, with types `o` output, `r` resize, `x` exit.
  - Frames: `type:u8 len:u32le payload`.
    - Client→worker: `H` attach, `i` input, `r` resize, `k` signal, `n` nudge, `e` event.
    - Worker→client: `I` info, `R` replay, `o`, `e`, `x`.
  - Workers must start with an empty signal mask. The app spawns them from GCD threads, so `Runs.swift` sets one explicitly, and so does the worker.
- `native/App.swift`: window, webview, menus, the rpc switch (`rpc` handler with reply) and fire-and-forget messages (`still` handler). `Runs.swift` spawns and attaches workers. `System.swift` covers the environment, file system, Git and ports.
- `ui/src`: `store.ts` holds state and persistence. `actions.ts` covers session lifecycle and Claude events. `layout.ts` is the split tree. `canvas.ts` renders panes and tabs. `term.ts` handles xterm and replay. `views.ts` has the file and diff views. The sidebar is split across `sidebar.ts`, `explorer.ts` and `changes.ts`. The rest are `palette.ts`, `settings.ts`, `keymap.ts` and `commands.ts`.
- Claude sessions start with `--session-id <uuid>` and `--settings <hooks json>`. They resume with `--resume <id>`. Nothing is written to the user's Claude config.
- Claude also works on its own while idle: a recap when a session regains terminal focus after a while, and compaction about 54 minutes after its last turn. Its title shows the spinner then, so the spark turns, but the finished dot needs a real turn (`turn` in the runtime: a prompt, Enter, a tool, or a background task ending).
- The `--settings` JSON also sets `statusLine` to `still-worker statusline [user command]`: it forwards the status line JSON (its `rate_limits` feed the sidebar's usage limits) and then runs the user's own status line, found in the project's or user's settings, on the same input.
- Usage limits also come from `cachedUsageUtilization` in `~/.claude.json` (the `claude.usage` rpc), read at startup, on focus and every minute, so they show before any session reports. The newest measurement wins. Each reading of the current week also goes into `usageLog` (all models, and the model with its own limit), which the usage popup draws as a burn-up chart; it starts over when the week resets.

## Conventions

- Commit messages: short imperative subject, no prefixes.
- CSS class names are global. Check for clashes before adding generic names (`.row`, `.split` and `.tr` are taken).
