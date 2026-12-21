# Still

macOS app for running Claude Code and Codex sessions, shells and processes that outlive the UI. Spec: the original product spec (Still.md) the user provided; this repo is the macOS build of it.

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
- Agent sessions often run inside Still itself. Restart the user's copy from a detached process, so the quit and the reopen don't depend on the session that asked: `nohup sh -c '<quit>; <wait for the pid to exit>; open -n /Applications/Still.app' >/dev/null 2>&1 &`. Use `open -n`: while a hidden test copy runs (another agent's, say), a plain `open` only wakes that copy, since both share a bundle id, and the user's Still stays closed.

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
- Model and effort: Settings holds defaults per agent (`claudeModel`, `claudeEffort`, `codexModel`, `codexEffort`) and a session can have its own (`model`, `effort`, from the Model submenu and the Effort slider of its context menu, `sessionLaunch`; the `menu` rpc takes a `slider` item). They go out as `--model` and `--effort` (Codex: `-c model_reasoning_effort=…`), unless Extra arguments name them. A running session switches by restarting into its conversation once it's idle (`setLaunch`), never by typing `/model`: Claude's `/model` saves the choice as the user's default. Claude's list is its aliases; Codex's, with each model's effort levels, comes from `~/.codex/models_cache.json` (`codex.models` rpc). With nothing chosen, the menus and Settings name the default that applies: Still's, else the agent's own from `~/.claude/settings.json` or `~/.codex/config.toml` (`agent.defaults` rpc, read only). Claude's effort default comes per model from its `modelSettings`, else from what its status line reported (`effort.level`, which the worker forwards with `model`) the last time that model ran with no effort given: kept in `ws.efforts`. Its top-level `effortLevel` isn't what a session reports, so it isn't used.
- A muted session (`muted`, Mute in its context menu) never calls for you: `attention()` leaves it out, so it adds nothing to the Dock badge, ⌘J skips it, and it gets no glow, no finished dot and no notification. Its row still says what it waits for, dimmed.
- A session can have a color theme of its own (`theme`, from the Theme submenu of its context menu): `themeFor` picks it, the terminal view carries that theme's CSS variables, and a Claude session starts in the matching light or dark variant.
- The windows view (`grid` on a canvas) shows a project's agent sessions as windows, and the files and diffs opened there (`gridViews`) as windows beside them. Dragging a window's edge starts the custom layout (`gridCustom`): each window as `[columns, rows, column, row]` on a grid that stretches with the board (48 by 32, or 60 by 40 or 36 by 24 with the Snapping setting, `snap`), drawn as the board's dots (`n` keeps the columns it was saved on, so an older layout is rescaled), keyed by session id or view key, with `z` for what lies on top.
- A file view edits in place (`FileView.edit`, ⌘E): a plain text area, saved with the `fs.write` rpc, which refuses when the file changed on disk since it was read. Images, binaries, cut-off files, output logs and files with hidden secrets stay read-only.
- Claude also works on its own while idle: a recap when a session regains terminal focus after a while, and compaction about 54 minutes after its last turn. Its title shows the spinner then, so the spark turns, but the finished dot needs a real turn (`turn` in the runtime: a prompt, Enter, a tool, or a background task ending).
- The `--settings` JSON also sets `statusLine` to `still-worker statusline [user command]`: it forwards the status line JSON (its `rate_limits` feed the sidebar's usage limits) and then runs the user's own status line, found in the project's or user's settings, on the same input.
- Codex sessions (`kind: 'codex'`) are agents like Claude's (`isAgent`), followed through the terminal alone, with no hooks: hooks passed with `-c` make Codex ask to trust them, and nothing may be written to its config.
  - They start as `codex [resume <thread id>] -c tui.terminal_title=["run-state","thread-id","thread-title"]` plus OSC 9 notifications (`tui.notification_method="osc9"`, condition `always`).
  - The title reads `<state> | <thread id, cut to 29 characters>... | <thread name>`. The state is Ready, Starting, Working or Action Required; a focused Codex keeps saying Working while it asks, so the notification (`Approval requested: …`, `Question requested…`) is what raises attention. The name is the whole id until the first prompt, which is where the id comes from; later a cut id is matched to a rollout file (`codex.session` rpc).
  - The thread id is kept in `claudeId`. A name chosen in Still goes to Codex with `/rename` at its first Ready, and Codex's own thread title becomes the name of an unnamed session.
  - Its limits come from the last `rate_limits` in the newest rollout under `~/.codex/sessions` (`codex.usage` rpc), read when a turn ends.
  - Test Codex in a folder it already trusts (see `[projects]` in `~/.codex/config.toml`), or it stops at its trust prompt.
- Usage limits also come from `cachedUsageUtilization` in `~/.claude.json` (the `claude.usage` rpc), read at startup, on focus and every minute, so they show before any session reports. The newest measurement wins, but a lower figure for the same window is dropped: an idle session's status line repeats an old one. `extra_usage` there, when enabled, shows as an Extra row once something is spent. Each reading of the current week also goes into `usageLog` (all models, and the model with its own limit), which the usage popup draws as a burn-up chart; it starts over when the week resets.

## Conventions

- Commit messages: short imperative subject, no prefixes.
- CSS class names are global. Check for clashes before adding generic names (`.row`, `.split` and `.tr` are taken).
