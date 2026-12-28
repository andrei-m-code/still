# Screenshots

The README screenshots come from demo projects and demo Claude and Codex sessions, never from your own. One command
takes them again:

```sh
make screenshots
```

It writes three images to `docs/screenshots` in about five minutes: `midnight.png` (the windows view in a custom
layout, with a waiting and a finished window glowing and two windows in themes of their own), `paper.png` (split panes) and `harbor.png` (Claude and Codex side by side,
with Codex's usage open). You need Claude Code and Codex installed and signed in. The nine demo sessions ask
read-only questions, Claude on Haiku and Codex at low effort, so they cost little and change nothing.

The usage limits in the pictures are made up, not your account's. Codex asks once whether to trust each demo
folder, and the script says yes: that leaves three entries for `/private/tmp/still-shots/demo/…` in
`~/.codex/config.toml`, which is why the folder is the same on every run.

## What it does

`scripts/screenshots.sh` runs everything in `/tmp/still-shots` and removes it afterwards:

1. `scripts/demo-projects.sh` writes three small Git repositories, committed as "Demo": `acme-web` (a
   React shop), `orbit-api` (Go) and `pixel-notes` (Swift).
2. It starts a hidden copy of `build/Still.app` with its own data folder and debug channel, so it never shows
   on screen and never touches your Still or its sessions.
3. `scripts/screenshots.js` drives the page through `build/still-dbg`, one step at a time:
   - `setup`: adds the projects, picks Haiku and asking before commands for Claude, low effort for Codex, and the Paper theme.
   - `ask`: starts five Claude and four Codex sessions, trusts each new folder, asks each a question, and waits
     for the answers.
   - `server`: starts `python3 -m http.server` as the dev server process and sends it a few requests.
   - `paper`: lays out Claude on the left, `Checkout.tsx` and the server on the right.
   - `harbor`: switches to Harbor, puts orbit-api's Claude and Codex side by side, and opens Codex's usage.
   - `midnight`: switches to Midnight, resumes the acme-web sessions so the agents draw in the dark theme, and
     opens the windows view in a custom layout, with two windows in their own themes and a file in a window. It asks one Claude to run a command, so that window waits and glows, and
     marks one Codex as finished and not looked at.
4. It snapshots the page after `paper`, `harbor` and `midnight`.
5. `scripts/frame.swift` puts each snapshot in a macOS window: sidebar material, rounded corners, traffic
   lights and a soft shadow on a gradient card. The images come out 1800 px wide.
6. On exit, even after an error, it stops the sessions, stops the copy, and deletes the demo sessions'
   transcripts from `~/.claude/projects`.

## Changing it

- **Other questions, names or layouts:** edit `PLAN`, `paper()`, `harbor()` or `midnight()` in
  `scripts/screenshots.js`. The usage numbers are in `demoUsage()`.
  A canvas is `{ t: 'split', dir, sizes, kids }` with groups `{ t: 'g', id, tabs, active }`, and a tab is
  `{ t: 's', sid }` for a session or `{ t: 'f', root, path }` for a file.
- **Another theme:** `S.setTheme('<id>')` with an id from `ui/src/themes.ts`. Claude keeps the theme it started
  in, so set the theme before `ask`, or resume the sessions afterwards as `midnight()` does.
- **The frame:** the last two arguments of `frame.swift` are the gradient's top and bottom colors. The third is
  the sidebar material, which the snapshot leaves transparent.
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
