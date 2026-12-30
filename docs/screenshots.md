# Screenshots

The README screenshots come from demo projects and demo Claude and Codex sessions, never from your own. One command
takes them again:

```sh
make screenshots
```

It writes the README's pictures to `docs/screenshots` as WebP in about two minutes: `hero` (the tiles view), a
close-up for each feature (`needs-you`, `conversation`, `subagents`, `git`, `limits`, `anywhere`) and `themes`. You
need Claude Code and Codex installed and signed in, and `cwebp` (`brew install webp`). The demo sessions run Claude
on Haiku and Codex at medium effort, and change nothing outside the demo projects.

The phones in `anywhere` come from the page a server gives a phone, so they need a built `still-cloud-connector` and
Chrome or Edge. Without it that one picture stays as it is:

```sh
STILL_SERVER=<path to still-cloud-connector> make screenshots
```

The usage limits in the pictures are made up, not your account's, and what Codex says of the real ones in its
terminal is taken off the screen first (`noLimits`). Look at the pictures before committing them all the same. Codex asks once whether to trust each demo
folder, and the script says yes: that leaves three entries for `/private/tmp/still-shots/demo/…` in
`~/.codex/config.toml`, which is why the folder is the same on every run.

## What it does

`scripts/screenshots.sh` runs everything in `/tmp/still-shots` and removes it afterwards:

1. `scripts/demo-projects.sh` writes three small Git repositories, committed as "Demo": `acme-web` (a
   React shop), `orbit-api` (Go) and `pixel-notes` (Swift).
2. It starts a hidden copy of `build/Still.app` with its own data folder and debug channel, so it never shows
   on screen and never touches your Still or its sessions.
3. `scripts/screenshots.js` drives the page through `build/still-dbg`, one step at a time:
   - `setup`: adds the projects, picks Haiku and asking before commands for Claude, medium effort for Codex, and the
     Midnight theme.
   - `ask`: starts the Claude and Codex sessions, trusts each new folder, asks each a question, and waits for the
     answers.
   - `server`: starts `python3 -m http.server` as the dev server process and sends it a few requests.
   - `work`: has one Claude apply its fix, one ask for permission, and a new one send off two subagents.
   - `hero`: opens the tiles view in a custom layout, with the diff in a tile.
   - `one`: shows one session or the diff, or two side by side, for the close-ups. `usage` opens Codex's limits.
   - `theme`: shows one conversation in a theme.
4. It snapshots the page after each. `scripts/phone.mjs` takes the phone's page in a browser with no window.
5. `scripts/frame.swift` draws the pictures from the snapshots: a macOS window, panels or phones on a dark card with
   a glow in the icon's colors.
6. On exit, even after an error, it stops the sessions, stops the copy, and deletes the demo sessions'
   transcripts from `~/.claude/projects`.

## Changing it

- **Other questions, names or layouts:** edit `PLAN`, `work()`, `hero()` or `one()` in `scripts/screenshots.js`. The
  usage numbers are in `demoUsage()`.
- **Other themes:** the list is in `scripts/screenshots.sh` and in `themes` in `scripts/frame.swift`, with ids from
  `ui/src/themes.ts` and the color of each one's sidebar material, which a snapshot leaves transparent.
- **What a close-up shows:** `panels` and `closeUp` in `scripts/frame.swift` take a place in the snapshot and a scale.
  `KEEP=1` keeps the snapshots, and drawing them again takes a second.
- **Demo code:** edit `scripts/demo-projects.sh`.
- `KEEP=1 make screenshots` keeps the temporary folder, with the raw snapshots and the app log.

## Exploring by hand

To look around before changing the script, start a hidden copy yourself and talk to it with `still-dbg`.
Use the folder's real path (`/tmp` is a link to `/private/tmp`): a project opened by another path than Git's
top-level folder asks a question, and a hidden copy answers every question as cancelled.

```sh
make build/still-dbg
W=$(mkdir -p /tmp/still-demo && cd /tmp/still-demo && pwd -P)
sh scripts/demo-projects.sh "$W/demo"
STILL_HIDDEN=1 STILL_DEBUG=1 STILL_DEBUG_CHANNEL=shots STILL_DATA_DIR="$W/data" \
  build/Still.app/Contents/MacOS/Still &
export DBG_CHANNEL=shots
build/still-dbg eval "$(cat scripts/screenshots.js)
return await shots.setup(['$W/demo/acme-web', '$W/demo/orbit-api', '$W/demo/pixel-notes'])"
build/still-dbg eval "$(cat scripts/screenshots.js)
return await shots.ask()"
build/still-dbg snap "$W/shot.png"
```

`eval` runs its script as the body of an async function and prints what it returns. `window.__s` has `actions`,
`store`, `terms`, `runCommand` and `setTheme`. When you're done, stop the demo sessions (`return await shots.cleanup()` after the
script, as above: `kill -9` alone leaves them running), stop the copy with `kill -9 <pid>` and delete
the demo transcripts in `~/.claude/projects/-private-tmp-still-demo-demo-*`.
