# Screenshots

The README screenshots come from demo projects and demo Claude sessions, never from your own. One command
takes them again:

```sh
make screenshots
```

It writes `docs/screenshots/paper.png` (split panes, Paper) and `docs/screenshots/midnight.png` (the windows
view, Midnight) in about three minutes. You need Claude Code installed and signed in. The six demo sessions
run on Haiku with read-only questions, so they cost little and change nothing.

## What it does

`scripts/screenshots.sh` runs everything in a temporary folder under `/tmp` and removes it afterwards:

1. `scripts/demo-projects.sh` writes three small Git repositories, committed as "Demo": `acme-web` (a
   React shop), `orbit-api` (Go) and `pixel-notes` (Swift).
2. It starts a hidden copy of `build/Still.app` with its own data folder and debug channel, so it never shows
   on screen and never touches your Still or its sessions.
3. `scripts/screenshots.js` drives the page through `build/still-dbg`, one step at a time:
   - `setup`: adds the projects, picks Haiku and the Paper theme.
   - `ask`: starts six Claude sessions, trusts each new folder, asks each a question, and waits for the answers.
   - `server`: starts `python3 -m http.server` as the dev server process and sends it a few requests.
   - `paper`: lays out Claude on the left, `Checkout.tsx` and the server on the right.
   - `midnight`: switches to Midnight, resumes the acme-web sessions so Claude draws in its dark theme, and
     opens the windows view at Medium.
4. It snapshots the page after `paper` and after `midnight`.
5. `scripts/frame.swift` puts each snapshot in a macOS window: sidebar material, rounded corners, traffic
   lights and a soft shadow on a gradient card. The images come out 1800 px wide.
6. On exit, even after an error, it stops the sessions, stops the copy, and deletes the demo sessions'
   transcripts from `~/.claude/projects`.

## Changing it

- **Other questions, names or layouts:** edit `PLAN`, `paper()` or `midnight()` in `scripts/screenshots.js`.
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
`store`, `terms`, `runCommand` and `setTheme`. When you're done, stop the copy with `kill -9 <pid>` and delete
the demo transcripts in `~/.claude/projects/-private-tmp-still-demo-demo-*`.
